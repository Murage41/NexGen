import type { Knex } from 'knex';
import {
  employeeDebtSummary,
  settlementError,
  money,
} from './employeeDebt';
import { listCompensationPlans } from './compensation';
import { getKenyaDate } from '../utils/timezone';
import { getPayrollRun } from './payroll';
import {
  getVarianceStatement,
  recordVarianceRepayment,
  reverseVarianceRepayment,
} from './employeeVariances';

// The staff-debt records from before variances started (migration 047): kept
// as history and shown under Earlier records. What an employee owes now comes
// from their variances.

export async function employeeDebtHistory(
  employeeId: number,
  db: Knex | Knex.Transaction,
) {
  const summary = await employeeDebtSummary(employeeId, db);
  const debtIds = summary.debts.map((d) => d.id);
  const history: any[] = [];
  if (debtIds.length) {
    for (const [table, label, sourceColumn] of [
      ['payroll_debt_allocations', 'Payroll recovery', 'deduction_id'],
      ['shift_staff_debt_allocations', 'Shift wage recovery', 'shift_id'],
      ['staff_debt_receipt_allocations', 'Direct repayment', 'payment_id'],
    ]) {
      const rows = await db(table)
        .whereIn('staff_debt_id', debtIds)
        .orderBy('id');
      history.push(
        ...rows.map((r) => ({
          ...r,
          type: label,
          source_id: r[sourceColumn],
          origin_shift_id: summary.debts.find((d) => d.id === r.staff_debt_id)
            ?.shift_id,
        })),
      );
    }
  }
  // Closed-shift corrections that added to or reduced a shortage, and money
  // owed back to the employee (services/shiftCorrections.ts).
  const adjustments = await db('staff_debt_adjustments as a')
    .leftJoin('shift_accountability_adjustments as c', 'a.accountability_adjustment_id', 'c.id')
    .where((q) => {
      q.where('a.employee_id', employeeId);
      if (debtIds.length) q.orWhereIn('a.staff_debt_id', debtIds);
    })
    .select(
      'a.*',
      'c.reason as correction_reason',
      'c.posting_date as correction_posting_date',
      'c.approved_by_name as correction_approved_by',
    )
    .orderBy('a.id');
  const corrections = adjustments.filter((a) => ['increase', 'decrease'].includes(a.adjustment_type));
  const refunds = adjustments.filter((a) => a.adjustment_type === 'employee_credit_review');
  for (const debt of summary.debts) {
    const recovered = money(
      history
        .filter((r) => r.staff_debt_id === debt.id && !r.reversed_at)
        .reduce((s, r) => s + Number(r.amount), 0),
    );
    const corrected = money(
      corrections
        .filter((a) => a.staff_debt_id === debt.id && a.adjustment_type === 'decrease' && a.status === 'posted')
        .reduce((s, a) => s + Number(a.amount), 0),
    );
    debt.allocated_repayments = recovered;
    debt.corrected = corrected;
    debt.created_by_correction_id = corrections.find(
      (a) => a.staff_debt_id === debt.id && a.adjustment_type === 'increase',
    )?.accountability_adjustment_id ?? null;
    // Legacy balances include corrections and repayments that predate allocation tracking.
    debt.historical_adjustment = money(
      Number(debt.balance) - (Number(debt.carried_forward) - recovered - corrected),
    );
  }
  // Repayments recorded before variances started; later ones are variance
  // entries of their own.
  const receipts = await db('credit_payments as p')
    .join('credit_accounts as a', 'p.account_id', 'a.id')
    .where({
      'a.employee_id': employeeId,
      'a.type': 'employee',
      'p.payment_type': 'staff_debt',
    })
    .whereNotExists(function () {
      this.select(1)
        .from('employee_variance_entries as v')
        .whereRaw('v.payment_id = p.id')
        .where('v.entry_type', 'repayment');
    })
    .select('p.*')
    .orderBy('p.id', 'desc');
  const reviews = debtIds.length
    ? await db('staff_debt_reviews')
        .whereIn('staff_debt_id', debtIds)
        .orderBy('id')
    : [];
  const owedToEmployee = money(
    refunds.filter((r) => r.status === 'review_required').reduce((s, r) => s + Number(r.amount), 0),
  );
  return { ...summary, history, receipts, reviews, corrections, refunds, owed_to_employee: owedToEmployee };
}

export async function employeePayStatement(employeeId: number, db: Knex) {
  const employee = await db('employees')
    .where({ id: employeeId })
    .select('id', 'name', 'recovery_limit_percent')
    .first();
  if (!employee) throw settlementError('Employee not found.', 404);
  const plans = await listCompensationPlans(employeeId, db);
  const runIds = await db('payroll_lines')
    .where({ employee_id: employeeId })
    .orderBy('id', 'desc')
    .pluck('run_id');
  const runs = [];
  for (const runId of [...new Set(runIds)]) {
    const run = await getPayrollRun(Number(runId), db);
    if (run)
      runs.push({
        id: run.id,
        name: run.name,
        status: run.status,
        pay_schedule: run.pay_schedule,
        period_start: run.period_start,
        period_end: run.period_end,
        lines: run.lines.filter(
          (l: any) => Number(l.employee_id) === employeeId,
        ),
      });
  }
  const accrued = await db('employee_earnings as e')
    .leftJoin('payroll_line_earnings as l', function () {
      this.on('e.id', '=', 'l.earning_id').andOnNull('l.released_at');
    })
    .where({ 'e.employee_id': employeeId })
    .whereNull('e.reversed_at')
    .whereNull('l.id')
    .whereNot({ 'e.source_type': 'legacy_shift' })
    .select('e.*')
    .orderBy('e.earning_date')
    .orderBy('e.id');
  for (const earning of accrued)
    earning.plan = plans.find((p) => p.id === earning.plan_id);
  const accruedGroups = new Map<string, any>();
  for (const earning of accrued) {
    const key = earning.shift_id
      ? `shift:${earning.shift_id}`
      : `period:${earning.plan_id}`;
    const row = accruedGroups.get(key) || {
      key,
      shift_id: earning.shift_id,
      date: earning.earning_date,
      plan: earning.plan,
      components: [],
      gross: 0,
    };
    row.components.push(earning);
    row.gross = money(row.gross + Number(earning.gross_amount));
    accruedGroups.set(key, row);
  }
  // Each shift and its wage deduction in one question per few hundred shifts,
  // not two per shift (a long-serving attendant has hundreds).
  const shiftIds = [...new Set([...accruedGroups.values()].map((row: any) => Number(row.shift_id)).filter(Boolean))];
  const shiftsById = new Map<number, any>();
  const deductionByShift = new Map<number, any>();
  for (let i = 0; i < shiftIds.length; i += 500) {
    const ids = shiftIds.slice(i, i + 500);
    for (const shift of await db('shifts').whereIn('id', ids).select('id', 'direct_wage_cash_amount', 'wage_paid'))
      shiftsById.set(Number(shift.id), shift);
    for (const deduction of await db('wage_deductions').whereIn('shift_id', ids).whereNull('deleted_at').orderBy('id'))
      if (!deductionByShift.has(Number(deduction.shift_id))) deductionByShift.set(Number(deduction.shift_id), deduction);
  }
  for (const row of accruedGroups.values()) {
    const shift = row.shift_id ? shiftsById.get(Number(row.shift_id)) : null;
    const deduction = row.shift_id ? deductionByShift.get(Number(row.shift_id)) : null;
    row.deductions = money(deduction?.deduction_amount || 0);
    row.paid = money(
      shift?.direct_wage_cash_amount ??
        Math.max(0, Number(shift?.wage_paid || 0) - row.deductions),
    );
    row.remaining = money(Math.max(0, row.gross - row.paid - row.deductions));
  }
  // Everything paid to them, latest first: payroll payments (a wage taken from
  // the till becomes one when its shift joins a payroll), and wages taken from
  // the till on shifts not in a payroll yet.
  const payments = await db('payroll_payments as p')
    .join('payroll_lines as l', 'p.payroll_line_id', 'l.id')
    .join('payroll_runs as r', 'l.run_id', 'r.id')
    .join('payroll_periods as period', 'r.period_id', 'period.id')
    .where({ 'p.employee_id': employeeId, 'p.status': 'posted' })
    .select('p.id', 'p.amount', 'p.payment_date', 'p.payment_method', 'p.shift_id', 'p.reference', 'period.name as run_name');
  const paidHistory = [
    ...payments.map((p: any) => ({
      key: `payment:${p.id}`,
      date: String(p.payment_date).slice(0, 10),
      amount: money(p.amount),
      method: p.payment_method,
      shift_id: p.shift_id ?? null,
      from_till: String(p.reference || '').startsWith('SHIFT-WAGE:'),
      run_name: p.run_name,
    })),
    ...[...accruedGroups.values()].filter((row: any) => row.paid > 0).map((row: any) => ({
      key: `till:${row.key}`,
      date: String(row.date).slice(0, 10),
      amount: row.paid,
      method: 'cash',
      shift_id: row.shift_id ?? null,
      from_till: true,
      run_name: null,
    })),
  ].sort((a, b) => b.date.localeCompare(a.date) || b.key.localeCompare(a.key));
  const month = getKenyaDate().slice(0, 7);
  return {
    employee,
    plans,
    runs,
    paid_history: paidHistory,
    in_payroll_unpaid: money(runs.filter((r) => r.status !== 'void')
      .reduce((sum, r) => sum + r.lines.reduce((v: number, l: any) => v + Number(l.balance_due || 0), 0), 0)),
    paid_this_month: money(paidHistory.filter((p) => p.date.startsWith(month)).reduce((sum, p) => sum + p.amount, 0)),
    // One line per shift (or pay period): what the screens show. The plan and
    // its parts are in plans, once, not repeated on every line.
    accrued_shift_details: [...accruedGroups.values()].map(({ plan: _plan, components: _components, ...row }: any) => row),
    variances: await getVarianceStatement(db, employeeId),
    debt: await employeeDebtHistory(employeeId, db),
  };
}

// A repayment of what the employee owes on their variances: into an open
// shift's drawer (shift_id), or received directly.
export async function recordEmployeeDebtReceipt(
  employeeId: number,
  input: any,
  actorId: number | null,
  db: Knex.Transaction,
) {
  return recordVarianceRepayment(db, employeeId, input, actorId);
}

export async function reverseEmployeeDebtReceipt(
  paymentId: number,
  reason: string,
  db: Knex.Transaction,
  actorId: number | null = null,
) {
  const payment = await db('credit_payments')
    .where({ id: paymentId, payment_type: 'staff_debt' })
    .first();
  if (!payment || payment.status !== 'posted')
    throw settlementError('Receipt is missing or already reversed.');
  if (String(reason || '').trim().length < 3)
    throw settlementError('A reversal reason is required.', 400);
  if (payment.shift_id) {
    const shift = await db('shifts').where({ id: payment.shift_id }).first();
    if (!shift || shift.status !== 'open')
      throw settlementError(
        "This receipt is on a closed shift, which cannot be changed. Fix it with Move balance on the employee's Variances.",
      );
  }
  await reverseVarianceRepayment(db, paymentId, { reason: String(reason).trim(), actorId });
}
