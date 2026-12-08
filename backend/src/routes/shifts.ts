import { Router } from 'express';
import db from '../database';
import { csvCell } from '../utils/csv';
import { postShiftVariance, getVarianceStatement } from '../services/employeeVariances';
import { approvalBindings, resolveApprover } from '../services/approval';
import { authorizeCreditExtension, recordCreditOverride } from '../services/creditLimits';
import { validate } from '../middleware/validate';
import {
  createShiftExpenseSchema,
  createShiftCreditSchema,
  closeShiftSchema,
  openShiftSchema,
  shiftReviewSchema,
  shiftCancellationSchema,
  updateCollectionsSchema,
  updateReadingsSchema,
} from '../schemas';
import { recomputeCache, consumeBatchesFIFO, recomputeDipsForTankFromDate } from '../services/stockCalculator';
import { shiftTankMovement } from '../services/tankStock';
import { compensate } from '../services/meterRollover';
import { recomputeAccountBalance } from '../services/accountBalance';
import {
  listShiftHistory,
  getShiftHistoryNeighbors,
  exportShiftHistory,
  normalizeShiftHistoryQuery,
  ShiftHistoryExportError,
  ShiftHistoryQueryError,
} from '../services/shiftHistory';
import { requireAdmin, requireAuth, requireOwnShiftOrAdmin } from '../middleware/requireAdmin';
import { getKenyaDate } from '../utils/timezone';
import {
  calculateShiftEarnings,
  generateShiftEarnings,
  getCompensationPlan,
  getCompensationPlanById,
} from '../services/compensation';
import {
  applyCustomerCredit,
  applyCustomerCreditForShift,
  paymentHttpStatus,
  recordMoneyAccountPaymentInTransaction,
  reverseMoneyAccountPaymentInTransaction,
} from '../services/receivablePayments';
import { reverseEmployeeDebtReceipt } from '../services/employeePay';
import {
  resolveConsumptionSource,
  validateInvoiceConsumptionAgainstReadings,
  fuelDebtFigures,
} from '../services/invoiceConsumption';
import { isEverIssuedInvoiceSql } from '../services/issuedInvoiceSource';
import { cancelOpenShift, previewShiftCancellation } from '../services/shiftCancellation';
import { buildShiftTimeline } from '../services/shiftTimeline';
import { getShiftReview, updateShiftReview } from '../services/shiftReview';
import { normalizeIdempotencyKey, runIdempotent } from '../services/idempotency';
import { decorateShiftStaleness, getStaleShiftHours } from '../services/shiftOperations';
import { computeShiftAccountability } from '../services/shiftAccountability';
import { readShiftFinancials } from '../services/shiftFinancials';
import { asRecordedConsumption, asRecordedReceipts, asRecordedRows, snapshotFigures, snapshotFinancialFields } from '../services/shiftSnapshot';
import { shiftCorrections } from '../services/corrections';
import { listBalanceMoves } from '../services/balanceMoves';
import { getRetailPriceAsOf } from '../services/invoiceAccounting';
import { recordShiftHistory, historyActor, loadShiftHistory, groupShiftHistory, staffReceiptKey, visibleShiftHistory, type ShiftChange } from '../services/shiftEdits';

// What the meter face shows for a running total kept past its rollovers.
const meterDisplay = (value: number, capacity: number) => Math.round((value % capacity) * 1000) / 1000;
import {
  listShiftCorrections,
} from '../services/shiftCorrections';

// Scripts import the formula from here; it lives in the service.
export { computeShiftAccountability };

const router = Router();

// A blind close (M6): while a shift is open its attendant does not see what the
// pumps say should be handed in, or the running over/short. They record what
// they have; the administrator closing the shift sees the result.
const BLIND_CLOSE_FIELDS = [
  'expected_sales',
  'expected_shift_total',
  'sales_accounted',
  'sales_variance',
  'total_accounted',
  'variance',
  'expected_closing',
  'expected_receipts',
  'inferred_collections',
] as const;

function requireBalanceContract(shift: any, submitted: unknown) {
  if (shift.reconciliation_basis === 'balances_v1' && submitted !== 'balances_v1') {
    throw Object.assign(new Error('This shift records actual closing balances including its opening float. Reload or update the app before saving.'),
      { httpStatus: 409, code: 'SHIFT_BALANCE_CLIENT_REQUIRED' });
  }
  if (submitted === 'balances_v1' && shift.reconciliation_basis !== 'balances_v1') {
    throw Object.assign(new Error('This older shift uses received totals. Reload the shift before saving.'),
      { httpStatus: 409, code: 'SHIFT_BASIS_MISMATCH' });
  }
}

async function fundsRevision(conn: any, shiftId: number) {
  const row = await conn('correction_lines').where({ shift_id: shiftId })
    .whereIn('record_type', ['opening_funds', 'shift_funds']).max({ revision: 'id' }).first();
  return Number(row?.revision || 0);
}

function collectionView(row: any) {
  if (!row) return row;
  const collection = { ...row };
  delete collection.mpesa_fee;
  delete collection.mpesa_net;
  return collection;
}

function staleShiftWrite(section: 'readings' | 'collections', currentRevision: number) {
  const label = section === 'readings' ? 'Pump readings' : 'Cash and M-Pesa collections';
  return Object.assign(
    new Error(`${label} were changed by another device. Refresh and review before saving.`),
    {
      httpStatus: 409,
      code: section === 'readings' ? 'STALE_SHIFT_READINGS' : 'STALE_SHIFT_COLLECTIONS',
      currentRevision,
    },
  );
}

function toSqliteDateTime(value: string): string {
  return String(value).slice(0, 19).replace('T', ' ');
}

/** Guard: only open shifts are editable. */
async function requireOpenShift(req: any, res: any): Promise<boolean> {
  const shift = await db('shifts').where({ id: req.params.id }).select('status').first();
  if (!shift) {
    res.status(404).json({ success: false, error: 'Shift not found' });
    return false;
  }
  if (shift.status !== 'open') {
    res.status(400).json({ success: false, error: `Cannot modify a ${shift.status} shift.` });
    return false;
  }
  return true;
}

// GET all shifts (with pagination)
router.get('/', requireAuth, async (req: any, res) => {
  try {
    const options = normalizeShiftHistoryQuery(req.query as Record<string, unknown>);
    if ((req as any).employee?.role !== 'admin') options.employeeId = Number((req as any).employee?.id);
    const [result, staleShiftHours] = await Promise.all([
      listShiftHistory(db, options),
      getStaleShiftHours(db),
    ]);
    const shifts = result.shifts.map((shift) => decorateShiftStaleness(shift, staleShiftHours));
    res.json({
      success: true,
      data: {
        ...result,
        shifts,
        operational: {
          stale_shift_hours: staleShiftHours,
          stale_open_shifts_on_page: shifts.filter((shift) => shift.is_stale).length,
        },
      },
    });
  } catch (err: any) {
    if (err instanceof ShiftHistoryQueryError) {
      return res.status(400).json({ success: false, error: err.message });
    }
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/export.csv', requireAdmin, async (req, res) => {
  try {
    const options = normalizeShiftHistoryQuery({
      ...(req.query as Record<string, unknown>),
      page: 1,
      limit: 100,
    });
    const { rows } = await exportShiftHistory(db, options);
    const headers = [
      'Shift ID', 'Shift Date', 'Employee', 'Status', 'Started At', 'Ended At',
      'Compensation Plan ID', 'Wage Paid', 'Review Status', 'Review Notes', 'Reviewed At',
      'Original Expected Sales', 'Original Expected Shift Total', 'Original Cash Received / Closing Balance', 'Original M-Pesa Received / Closing Balance',
      'Original Debt Receipts', 'Original Credits Issued', 'Original Invoice Consumption', 'Original Expenses',
      'Original Direct Wage Payment', 'Original Payroll Payments', 'Original Total Accounted', 'Original Variance',
      'Variance Type', 'Variance Reason', 'Approved At', 'Cancellation Reason',
      'Original Close Available', 'Current Expected Sales', 'Current Expected Shift Total',
      'Current Cash Received / Closing Balance', 'Current M-Pesa Received / Closing Balance', 'Current Debt Receipts',
      'Current Credits Issued', 'Current Invoice Consumption', 'Current Expenses',
      'Current Direct Wage Payment', 'Current Payroll Payments', 'Current Total Accounted', 'Current Variance',
      'Reconciliation Basis', 'Original Reconciliation Basis', 'Original Opening Cash', 'Original Opening M-Pesa',
      'Original Opening Total', 'Original Money Added', 'Original Money Removed', 'Original Expected Closing',
      'Original Collections Inferred From Counted Funds', 'Original Expected Receipts',
      'Current Opening Cash', 'Current Opening M-Pesa', 'Current Opening Total', 'Current Money Added',
      'Current Money Removed', 'Current Expected Closing', 'Current Collections Inferred From Counted Funds', 'Current Expected Receipts', 'Closing Count Recorded',
    ];
    const body = rows.map((row: any) => [
      row.id, row.shift_date, row.employee_name, row.status, row.start_time, row.end_time,
      row.compensation_plan_id, row.wage_paid, row.review_status, row.review_notes, row.reviewed_at,
      row.expected_sales, row.expected_shift_total, row.cash_received, row.mpesa_received,
      row.credit_receipts, row.credits_issued, row.invoice_consumption, row.expenses,
      row.direct_wage_payment, row.payroll_payments, row.total_accounted, row.variance,
      row.variance_type, row.variance_reason, row.approved_at, row.cancellation_reason,
      row.original_close_available, row.current_expected_sales, row.current_expected_shift_total,
      row.current_cash_received, row.current_mpesa_received, row.current_credit_receipts,
      row.current_credits_issued, row.current_invoice_consumption, row.current_expenses,
      row.current_direct_wage_payment, row.current_payroll_payments, row.current_total_accounted, row.current_variance,
      row.reconciliation_basis, row.original_reconciliation_basis, row.original_opening_cash_amount, row.original_opening_mpesa_amount,
      row.original_opening_total, row.original_funds_added_total, row.original_funds_removed_total, row.original_expected_closing,
      row.original_inferred_collections, row.original_expected_receipts,
      row.current_opening_cash_amount, row.current_opening_mpesa_amount, row.current_opening_total, row.current_funds_added_total,
      row.current_funds_removed_total, row.current_expected_closing, row.current_inferred_collections, row.current_expected_receipts, row.collection_count_recorded,
    ].map(csvCell).join(','));
    const range = options.from || options.to
      ? `${options.from || 'first'}-to-${options.to || 'latest'}`
      : 'all-dates';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="nexgen-shifts-${range}.csv"`);
    res.send(`\uFEFF${[headers.map(csvCell).join(','), ...body].join('\r\n')}`);
  } catch (err: any) {
    if (err instanceof ShiftHistoryQueryError) {
      return res.status(400).json({ success: false, error: err.message });
    }
    if (err instanceof ShiftHistoryExportError) {
      return res.status(413).json({ success: false, error: err.message });
    }
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET current open shift
router.get('/current', requireAuth, async (req: any, res) => {
  try {
    const [shift, staleShiftHours] = await Promise.all([
      db('shifts')
        .join('employees', 'shifts.employee_id', 'employees.id')
        .select('shifts.*', 'employees.name as employee_name')
        .where('shifts.status', 'open')
        .modify(query => { if (req.employee.role !== 'admin') query.where('shifts.employee_id', req.employee.id); })
        .orderBy('shifts.start_time', 'desc')
        .first(),
      getStaleShiftHours(db),
    ]);
    res.json({
      success: true,
      data: shift ? decorateShiftStaleness(shift, staleShiftHours) : null,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /shifts/corrections?from=&to= - every closed-shift correction, newest
// first, with who approved and who recorded it. Before '/:id' on purpose.
router.get('/corrections', requireAdmin, async (req: any, res) => {
  try {
    const date = /^\d{4}-\d{2}-\d{2}$/;
    const from = date.test(String(req.query.from || '')) ? String(req.query.from) : undefined;
    const to = date.test(String(req.query.to || '')) ? String(req.query.to) : undefined;
    res.json({ success: true, data: await listShiftCorrections(db, { from, to }) });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/:id/neighbors', requireAuth, requireOwnShiftOrAdmin, async (req: any, res) => {
  try {
    const options = normalizeShiftHistoryQuery(req.query as Record<string, unknown>);
    if ((req as any).employee?.role !== 'admin') options.employeeId = Number((req as any).employee?.id);
    const neighbors = await getShiftHistoryNeighbors(db, Number(req.params.id), options);
    if (!neighbors) return res.status(404).json({ success: false, error: 'Shift not found' });
    res.json({ success: true, data: neighbors });
  } catch (err: any) {
    if (err instanceof ShiftHistoryQueryError) {
      return res.status(400).json({ success: false, error: err.message });
    }
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET shift with full details
router.get('/:id', requireAuth, requireOwnShiftOrAdmin, async (req, res) => {
  try {
    // Lists, totals, saved close and correction history must describe the same
    // database snapshot when another device posts a correction during a GET.
    // The existing open-shift pump sync also commits before the response.
    const response = await db.transaction(async (trx) => {
      const shift = await trx('shifts')
        .join('employees', 'shifts.employee_id', 'employees.id')
        .select('shifts.*', 'employees.name as employee_name', 'employees.daily_wage as employee_wage')
        .where('shifts.id', req.params.id)
        .first();

      if (!shift) return { status: 404, body: { success: false, error: 'Shift not found' } };

      const originalView = req.query.view === 'original';
      if (req.query.view && !originalView && req.query.view !== 'current') {
        return { status: 400, body: { success: false, error: 'view must be current or original.' } };
      }
      if (originalView && shift.status !== 'closed') {
        return { status: 409, body: { success: false, error: 'An original close is available only for a closed shift.' } };
      }

      // Sync pump readings with active pumps for open shifts
      if (shift.status === 'open') {
        const activePumps = await trx('pumps').where({ active: true });
        const activePumpIds = activePumps.map((p: any) => p.id);
        const existingReadings = await trx('pump_readings').where({ shift_id: shift.id }).select('pump_id');
        const existingPumpIds = existingReadings.map((r: any) => r.pump_id);

        // Remove readings for deactivated pumps
        for (const pumpId of existingPumpIds) {
          if (!activePumpIds.includes(pumpId)) {
            await trx('pump_readings').where({ shift_id: shift.id, pump_id: pumpId }).delete();
          }
        }

        // Add readings for newly added pumps
        for (const pump of activePumps) {
          if (!existingPumpIds.includes(pump.id)) {
            const lastReading = await trx('pump_readings')
              .join('shifts', 'pump_readings.shift_id', 'shifts.id')
              .where('pump_readings.pump_id', pump.id)
              .where('shifts.status', 'closed')
              .orderBy('shifts.end_time', 'desc')
              .select('pump_readings.closing_litres', 'pump_readings.closing_amount')
              .first();
            const openLitres = lastReading ? lastReading.closing_litres : (pump.initial_litres || 0);
            const openAmount = lastReading ? lastReading.closing_amount : (pump.initial_amount || 0);
            await trx('pump_readings').insert({
              shift_id: shift.id, pump_id: pump.id,
              opening_litres: openLitres, opening_amount: openAmount,
              closing_litres: openLitres, closing_amount: openAmount,
              litres_sold: 0, amount_sold: 0,
            });
          }
        }
      }

      const readings = await trx('pump_readings')
        .join('pumps', 'pump_readings.pump_id', 'pumps.id')
        .select('pump_readings.*', 'pumps.label as pump_label', 'pumps.nozzle_label', 'pumps.fuel_type', 'pumps.meter_capacity_litres', 'pumps.meter_capacity_amount')
        .where('pump_readings.shift_id', shift.id)
        .modify(query => { if (shift.status === 'open') query.where('pumps.active', true); });
      const compensationPlan = shift.compensation_plan_id
        ? await getCompensationPlanById(Number(shift.compensation_plan_id), trx)
        : await getCompensationPlan(
          Number(shift.employee_id),
          shift.shift_date || String(shift.start_time).slice(0, 10),
          trx,
        );
      const earnings = await trx('employee_earnings')
        .where({ shift_id: shift.id })
        .whereNull('reversed_at')
        .orderBy('id');
      const earningPreview = shift.status === 'open' && compensationPlan
        ? calculateShiftEarnings(compensationPlan, readings)
        : [];

      let collections = collectionView(await trx('shift_collections').where({ shift_id: shift.id }).first());
      const closeReconciliation = await trx('shift_close_reconciliations').where({ shift_id: shift.id }).first();
      if (originalView && !closeReconciliation) {
        return { status: 409, body: { success: false, error: 'No original close was saved for this shift.' } };
      }
      const shiftReview = shift.status === 'closed' ? await getShiftReview(trx, Number(shift.id)) : null;
      const reviewEvents = shift.status === 'closed'
        ? await trx('shift_review_events')
          .leftJoin('employees as review_actor', 'shift_review_events.actor_employee_id', 'review_actor.id')
          .where('shift_review_events.shift_id', shift.id)
          .select('shift_review_events.*', 'review_actor.name as actor_name')
          .orderBy('shift_review_events.created_at', 'asc')
          .orderBy('shift_review_events.id', 'asc')
        : [];
      // Current records are the default. The explicit original view reconstructs
      // the saved close, including its legacy/backfilled source rules.
      const asClosed = originalView && Boolean(closeReconciliation);
      const expenses = await trx('shift_expenses')
        .leftJoin('employees as expense_author', 'shift_expenses.created_by_employee_id', 'expense_author.id')
        .select('shift_expenses.*', 'expense_author.name as created_by_name')
        .where({ 'shift_expenses.shift_id': shift.id }).modify((query: any) => {
        if (asClosed) asRecordedRows(query, 'shift_expenses');
        else query.whereNull('shift_expenses.deleted_at');
      });
      // account_id tells a correction which customer the credit is on now.
      const shiftCredits = await trx('shift_credits')
        .leftJoin('credits', 'shift_credits.credit_id', 'credits.id')
        .where('shift_credits.shift_id', shift.id)
        .modify((query: any) => {
          if (asClosed) asRecordedRows(query, 'shift_credits');
          else query.whereNull('shift_credits.deleted_at');
        })
        .select('shift_credits.*', 'credits.account_id as account_id');
      const wageDeduction = await trx('wage_deductions').where({ shift_id: shift.id }).whereNull('deleted_at').first();
      const payrollPayments = await trx('payroll_payments')
        .where({ shift_id: shift.id, status: 'posted' })
        .where((query) => {
          query.whereNull('reference').orWhere('reference', 'not like', 'SHIFT-WAGE:%');
        })
        .orderBy('id');

      // Phase 3B: invoice-mode consumption (litre ledger, retail-priced for shift balance)
      const invoiceConsumption = await trx('invoice_consumption')
        .leftJoin('credit_accounts', 'invoice_consumption.account_id', 'credit_accounts.id')
        .leftJoin('pumps as invoice_pumps', 'invoice_consumption.pump_id', 'invoice_pumps.id')
        .leftJoin('tanks as invoice_tanks', 'invoice_consumption.tank_id', 'invoice_tanks.id')
        .leftJoin('invoice_lines as consumption_line', 'invoice_consumption.invoice_line_id', 'consumption_line.id')
        .leftJoin('customer_invoices as consumption_invoice', 'consumption_line.invoice_id', 'consumption_invoice.id')
        .where('invoice_consumption.shift_id', shift.id)
        .modify((query: any) => {
          // Reconstruct historical rows only for the explicit original view.
          if (asClosed) {
            asRecordedConsumption(query, 'invoice_consumption', Boolean(closeReconciliation.backfilled));
          } else {
            query.whereNull('invoice_consumption.deleted_at')
              .where((q: any) => q.whereNull('invoice_consumption.entry_status').orWhere('invoice_consumption.entry_status', 'active'));
          }
        })
        .select(
          'invoice_consumption.*',
          'credit_accounts.name as account_name',
          'credit_accounts.phone as account_phone',
          'invoice_pumps.label as pump_label',
          'invoice_pumps.nozzle_label as nozzle_label',
          'invoice_tanks.label as tank_label',
          trx.raw(`CASE WHEN ${isEverIssuedInvoiceSql('consumption_invoice')}
            THEN consumption_invoice.id ELSE NULL END as issued_invoice_id`),
          trx.raw(`CASE WHEN ${isEverIssuedInvoiceSql('consumption_invoice')}
            THEN consumption_invoice.invoice_number ELSE NULL END as issued_invoice_number`),
          trx.raw(`CASE WHEN invoice_consumption.invoice_line_id IS NOT NULL
            AND (consumption_invoice.id IS NULL OR ${isEverIssuedInvoiceSql('consumption_invoice')})
            THEN 1 ELSE 0 END as issued_source_locked`),
        )
        .orderBy('invoice_consumption.created_at', 'asc');

      // Credit receipts collected during this shift (old-debt payments received)
      const creditReceipts = await trx('credit_payments')
        .join('credit_accounts', 'credit_payments.account_id', 'credit_accounts.id')
        .where('credit_payments.shift_id', shift.id)
        .modify((query: any) => {
          if (asClosed) asRecordedReceipts(query, 'credit_payments', Boolean(closeReconciliation.backfilled));
          else query.where('credit_payments.status', 'posted').whereNull('credit_payments.deleted_at');
        })
        .select('credit_payments.*', 'credit_accounts.name as account_name', 'credit_accounts.phone as account_phone', 'credit_accounts.type as account_type', 'credit_accounts.employee_id as account_employee_id')
        .orderBy('credit_payments.date', 'asc');

      // What the attendant owes on their variances (Employees -> Variances).
      const variances = await getVarianceStatement(trx, Number(shift.employee_id));
      const outstandingDebts = variances.rows
        .filter((row) => row.owed > 0)
        .map((row) => ({ shift_id: row.shift_id, date: row.date, balance: row.owed }))
        .reverse();
      const total_outstanding_debt = variances.totals.owes;

      const grossEarningPreview = earningPreview.reduce(
        (sum: number, earning: any) => sum + Number(earning.gross_amount || 0),
        0,
      );
      // Earnings are an expense when earned. Only actual direct payments belong
      // in drawer accountability; monthly/weekly earnings accrue without leaving
      // the shift drawer. A daily-paid attendant takes the shift's earnings from
      // the drawer, so an open shift (either basis) starts from that amount; the
      // admin changes it at close only if a different amount was taken.
      const employee_wage = shift.status === 'closed'
        ? (shift.wage_paid ?? shift.employee_wage ?? 0)
        : compensationPlan?.pay_schedule === 'daily'
          ? grossEarningPreview
          : 0;
      const financials = shift.status === 'closed' || shift.reconciliation_basis === 'balances_v1'
        ? (await readShiftFinancials(trx, [shift])).get(Number(shift.id))
        : null;
      const accountability = computeShiftAccountability({
        readings,
        collections,
        shiftCredits,
        invoiceConsumption,
        creditReceipts,
        expenses,
        employee_wage,
        payrollPayments,
        reconciliation_basis: shift.reconciliation_basis,
        opening_cash_amount: financials?.current.opening_cash_amount,
        opening_mpesa_amount: financials?.current.opening_mpesa_amount,
        fundsMovements: financials?.fundsMovements || [],
        actual_wage_paid: employee_wage,
      });
      const closedFinancials = shift.status === 'closed'
        ? financials
        : null;
      const figures = shift.status === 'cancelled' && shift.reconciliation_basis === 'balances_v1'
        ? { ...accountability, ...Object.fromEntries([...BLIND_CLOSE_FIELDS, 'sales_cash', 'sales_mpesa', 'sales_collections'].map(key => [key, null])) }
        : originalView && closeReconciliation
        ? { ...accountability, ...snapshotFigures(closeReconciliation) }
        : closedFinancials?.current || accountability;
      if (closedFinancials && !originalView) collections = closedFinancials.collections;
      const viewer = (req as any).employee;
      const recordCorrections = shift.status === 'closed'
        ? await shiftCorrections(trx, Number(shift.id), closeReconciliation ? Number(closeReconciliation.variance) : null)
        : null;
      if (recordCorrections && closedFinancials) {
        Object.assign(recordCorrections, { current_variance: closedFinancials.current.variance });
      }
      if (recordCorrections && viewer?.role !== 'admin') {
        recordCorrections.lines = recordCorrections.lines.map((line: any) => ({
          number: line.number,
          kind: line.kind,
          status: line.status,
          posting_date: line.posting_date,
          error_kind: line.error_kind,
          record_type: line.record_type,
          shift_open: line.shift_open,
          action: line.action,
          method: line.method,
          category: line.category,
          fuel_type: line.fuel_type,
          litres: line.litres,
          amount: line.amount,
          shift_effect: line.shift_effect,
          charge_to: line.charge_to,
          reason_note: line.reason_note,
        }));
      }
      const visiblePayments = viewer?.role === 'admin' ? payrollPayments : payrollPayments.filter(p => Number(p.employee_id) === Number(viewer?.id));
      const visibleReceipts = viewer?.role === 'admin' ? creditReceipts : creditReceipts.filter((p: any) => p.account_type !== 'employee' || Number(p.account_employee_id) === Number(viewer?.id));
      // The attendant sees what was corrected on their shift and what it did to
      // their shortage; customers' balances stay with administrators.
      const corrections = (shift.status === 'closed'
        ? await listShiftCorrections(trx, { shiftId: Number(shift.id) })
        : []
      ).map((row: any) => (viewer?.role === 'admin' ? row : {
        id: row.id,
        created_at: row.created_at,
        posting_date: row.posting_date,
        entry_type: row.entry_type,
        correction_kind: row.correction_kind,
        reason: row.reason,
        variance_before: row.variance_before,
        variance_after: row.variance_after,
        approved_by_name: row.approved_by_name,
        details: row.details ? { attendant: row.details.attendant } : null,
      }));
      const activityTimeline = buildShiftTimeline({
        shift,
        history: groupShiftHistory(visibleShiftHistory(await loadShiftHistory(trx, Number(shift.id)), viewer)),
        closeReconciliation,
        shiftCredits,
        invoiceConsumption,
        creditReceipts: visibleReceipts,
        expenses,
        payrollPayments: visiblePayments,
        reviewEvents,
        corrections,
      });

      // The pump prices debts are entered at on this shift (litres or amount).
      const priceDate = String(shift.shift_date || getKenyaDate()).slice(0, 10);
      const pumpPrices = {
        petrol: await getRetailPriceAsOf(trx, 'petrol', priceDate),
        diesel: await getRetailPriceAsOf(trx, 'diesel', priceDate),
      };
      return { status: 200, body: {
        success: true,
        data: {
          ...shift,
          pump_prices: pumpPrices,
          readings,
          collections: collections || null,
          close_reconciliation: closeReconciliation || null,
          financial_view: shift.status === 'cancelled' ? 'cancelled' : shift.status === 'closed' ? (originalView ? 'original' : 'current') : 'live',
          original_financials: closedFinancials?.original || null,
          current_financials: closedFinancials?.current || null,
          actual_wage_paid: closedFinancials?.actual_wage_paid ?? null,
          opening_funds: financials?.current.reconciliation_basis === 'balances_v1' ? {
            cash_amount: originalView ? closedFinancials?.original?.opening_cash_amount : financials.current.opening_cash_amount,
            mpesa_amount: originalView ? closedFinancials?.original?.opening_mpesa_amount : financials.current.opening_mpesa_amount,
          } : null,
          collection_count_recorded: financials?.collection_count_recorded ?? Boolean(collections),
          // This is the complete movement history; deleted_at marks a reversal.
          funds_movements: financials?.fundsMovementHistory || [],
          funds_revision: shift.reconciliation_basis === 'balances_v1' ? await fundsRevision(trx, Number(shift.id)) : 0,
          corrections,
          // Corrections (services/corrections.ts) made to this shift since close.
          record_corrections: recordCorrections,
          snapshot_backfilled: Boolean(closeReconciliation?.backfilled),
          // Mistakes on this shift fixed later by moving balances; the shift itself
          // is unchanged. Administrators only (they name customers and amounts).
          balance_moves: viewer?.role === 'admin' && shift.status === 'closed'
            ? await listBalanceMoves(trx, { shiftId: Number(shift.id) })
            : [],
          review: shiftReview || null,
          activity_timeline: activityTimeline,
          expenses,
          shift_credits: shiftCredits,
          invoice_consumption: invoiceConsumption,
          credit_receipts: visibleReceipts,
          wage_deduction: wageDeduction || null,
          payroll_payments: visiblePayments,
          compensation_plan: compensationPlan,
          earnings,
          earning_preview: earningPreview,
          gross_earning_preview: grossEarningPreview,
          default_direct_wage_payment: shift.status === 'open' ? employee_wage : 0,
          total_gross_earnings: earnings.reduce(
            (sum: number, earning: any) => sum + Number(earning.gross_amount || 0),
            0,
          ),
          outstanding_debts: outstandingDebts,
          total_outstanding_debt,
          attendant_variances: variances.totals,
          ...(viewer?.role !== 'admin' && shift.status === 'open'
            ? Object.fromEntries(Object.entries(accountability).filter(([key]) => !(BLIND_CLOSE_FIELDS as readonly string[]).includes(key)))
            : figures),
        },
      } };
    });
    res.status(response.status).json(response.body);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST open a new shift
router.post('/', requireAdmin, validate(openShiftSchema), async (req: any, res) => {
  try {
    const { employee_id, compensation_plan_id, opening_cash_amount, opening_mpesa_amount, opening_note, shift_date } = req.body;
    const today = getKenyaDate();
    // Today by default. A missed shift may take an earlier day, but never a
    // future one or one before the last closed shift: openings continue the
    // last closed meter readings, so dates must stay in that order.
    const resolvedDate = shift_date || today;
    if (resolvedDate > today) {
      return res.status(400).json({ success: false, error: 'A shift cannot be dated in the future.' });
    }

    // Phase 12: wrap the "at most one open shift" check + insert in a single
    // SQLite transaction so a near-simultaneous second POST cannot win the
    // race and produce two open shifts. SQLite serializes transactions, so
    // the second one sees the first's inserted row when it reaches the check.
    const result = await runIdempotent(db, {
      scope: `shift-open:${Number(req.employee?.id) || 'desktop'}`,
      key: normalizeIdempotencyKey(req.get('Idempotency-Key')), payload: req.body,
    }, async (trx) => {
      const openShift = await trx('shifts').where({ status: 'open' }).first();
      if (openShift) {
        const err: any = new Error('There is already an open shift. Close it first.');
        err.httpStatus = 400;
        throw err;
      }

      const lastClosed = await trx('shifts').where({ status: 'closed' }).max({ date: 'shift_date' }).first();
      if (lastClosed?.date && resolvedDate < String(lastClosed.date)) {
        const err: any = new Error(`The shift date cannot be before the last closed shift (${lastClosed.date}).`);
        err.httpStatus = 400;
        throw err;
      }

      const employee = await trx('employees').where({ id: employee_id, active: true }).first();
      if (!employee) {
        const err: any = new Error('Select an active employee before opening the shift.');
        err.httpStatus = 400;
        throw err;
      }
      const compensationPlan = await getCompensationPlan(Number(employee_id), resolvedDate, trx);
      if (!compensationPlan) {
        const err: any = new Error('This employee has no compensation plan for the shift date.');
        err.httpStatus = 400;
        throw err;
      }
      if (Number(compensationPlan.id) !== Number(compensation_plan_id)) {
        const err: any = new Error(
          'The selected compensation plan changed before the shift was opened. Review the employee and try again.',
        );
        err.httpStatus = 409;
        throw err;
      }
      const lockedPayrollPeriod = await trx('payroll_periods')
        .where({ pay_schedule: compensationPlan.pay_schedule })
        .whereNot({ status: 'void' })
        .where('period_start', '<=', resolvedDate)
        .where('period_end', '>=', resolvedDate)
        .first();
      if (lockedPayrollPeriod) {
        const err: any = new Error(
          `${compensationPlan.pay_schedule} payroll for ${resolvedDate} has already been calculated.`,
        );
        err.httpStatus = 409;
        throw err;
      }

      const [id] = await trx('shifts').insert({
        employee_id,
        start_time: new Date().toISOString(),
        shift_date: resolvedDate,
        status: 'open',
        compensation_plan_id: compensationPlan.id,
        reconciliation_basis: 'balances_v1',
        opening_cash_amount,
        opening_mpesa_amount,
        opening_note: opening_note || null,
        opening_recorded_at: new Date().toISOString(),
        opening_recorded_by_employee_id: Number(req.employee?.id) > 0 ? Number(req.employee.id) : null,
      });

      // Auto-populate opening readings from last closed shift (or pump's initial readings)
      const pumps = await trx('pumps').where({ active: true });
      for (const pump of pumps) {
        const lastReading = await trx('pump_readings')
          .join('shifts', 'pump_readings.shift_id', 'shifts.id')
          .where('pump_readings.pump_id', pump.id)
          .where('shifts.status', 'closed')
          .orderBy('shifts.end_time', 'desc')
          .select('pump_readings.closing_litres', 'pump_readings.closing_amount')
          .first();

        const openLitres = lastReading ? lastReading.closing_litres : (pump.initial_litres || 0);
        const openAmount = lastReading ? lastReading.closing_amount : (pump.initial_amount || 0);

        await trx('pump_readings').insert({
          shift_id: id,
          pump_id: pump.id,
          opening_litres: openLitres,
          opening_amount: openAmount,
          closing_litres: openLitres,
          closing_amount: openAmount,
          litres_sold: 0,
          amount_sold: 0,
        });
      }

      const shift = await trx('shifts')
        .join('employees', 'shifts.employee_id', 'employees.id')
        .select('shifts.*', 'employees.name as employee_name')
        .where('shifts.id', id)
        .first();
      return { status: 201, body: { success: true, data: shift } };
    });

    if (result.replayed) res.set('Idempotency-Replayed', 'true');
    res.status(result.status).json(result.body);
  } catch (err: any) {
    if (Number(err.httpStatus) >= 400 && Number(err.httpStatus) < 500) {
      return res.status(Number(err.httpStatus)).json({ success: false, error: err.message });
    }
    console.error('[shifts:create] ERROR', err.message, err.stack);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT set opening readings (admin only, for initial setup)
router.put('/:id/opening-readings', requireAdmin, async (req, res) => {
  try {
    if (!(await requireOpenShift(req, res))) return;
    const { readings } = req.body; // Array of { pump_id, opening_litres, opening_amount }

    // Phase 12: reject opening readings greater than existing closing — same
    // monotonic-meter reasoning as the closing-readings handler.
    const invalid: string[] = [];
    for (const r of readings) {
      const existing = await db('pump_readings')
        .where({ shift_id: req.params.id, pump_id: r.pump_id })
        .first();
      if (existing) {
        if (Number(r.opening_litres) > Number(existing.closing_litres)) {
          invalid.push(
            `Pump ${r.pump_id}: opening litres ${r.opening_litres} is above closing ${existing.closing_litres}.`
          );
        }
        if (Number(r.opening_amount) > Number(existing.closing_amount)) {
          invalid.push(
            `Pump ${r.pump_id}: opening amount ${r.opening_amount} is above closing ${existing.closing_amount}.`
          );
        }
      }
    }
    if (invalid.length > 0) {
      return res.status(400).json({
        success: false,
        error: `Opening readings cannot exceed closing readings: ${invalid.join(' ')}`,
      });
    }

    const openingPumps = new Map<number, any>((await db('pumps').select('id', 'label', 'meter_capacity_litres', 'meter_capacity_amount')).map((p: any) => [Number(p.id), p]));
    const openingChanges: ShiftChange[] = [];
    for (const r of readings) {
      const existing = await db('pump_readings')
        .where({ shift_id: req.params.id, pump_id: r.pump_id })
        .first();
      if (existing) {
        const pumpRow = openingPumps.get(Number(r.pump_id));
        const label = pumpRow?.label || `Pump ${r.pump_id}`;
        const capL = Number(pumpRow?.meter_capacity_litres) || 1000000;
        const capA = Number(pumpRow?.meter_capacity_amount) || 1000000;
        openingChanges.push(
          { key: `${r.pump_id}:litres`, label: `${label} opening litres`, from: meterDisplay(Number(existing.opening_litres), capL), to: meterDisplay(Number(r.opening_litres), capL) },
          { key: `${r.pump_id}:amount`, label: `${label} opening KES`, from: meterDisplay(Number(existing.opening_amount), capA), to: meterDisplay(Number(r.opening_amount), capA) },
        );
        const litres_sold = existing.closing_litres - r.opening_litres;
        const amount_sold = existing.closing_amount - r.opening_amount;
        await db('pump_readings')
          .where({ shift_id: req.params.id, pump_id: r.pump_id })
          .update({
            opening_litres: r.opening_litres,
            opening_amount: r.opening_amount,
            litres_sold: Math.max(0, litres_sold),
            amount_sold: Math.max(0, amount_sold),
          });
      }
    }
    await recordShiftHistory(db, { shiftId: Number(req.params.id), kind: 'opening_readings', employeeId: historyActor(req), changes: openingChanges });
    await db('shifts').where({ id: req.params.id, status: 'open' }).increment('readings_revision', 1);
    const revisionRow = await db('shifts')
      .where({ id: req.params.id })
      .select('readings_revision')
      .first();
    const updatedReadings = await db('pump_readings')
      .join('pumps', 'pump_readings.pump_id', 'pumps.id')
      .select('pump_readings.*', 'pumps.label as pump_label', 'pumps.nozzle_label', 'pumps.fuel_type', 'pumps.meter_capacity_litres', 'pumps.meter_capacity_amount')
      .where('pump_readings.shift_id', req.params.id);
    res.json({
      success: true,
      data: updatedReadings,
      revision: Number(revisionRow?.readings_revision || 0),
    });
  } catch (err: any) {
    console.error('[shifts:opening-readings] ERROR', err.message, err.stack);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT update pump readings for a shift
router.put('/:id/readings', requireAuth, requireOwnShiftOrAdmin, validate(updateReadingsSchema), async (req, res) => {
  try {
    console.log('[shifts:readings PUT]', { shiftId: req.params.id, body: req.body });
    if (!(await requireOpenShift(req, res))) return;
    const { readings, expected_revision } = req.body;
    // Employee-access rollout (Tier 1): only an admin session may confirm past a
    // price-anomaly or implausible-sale warning. An attendant's own request can
    // still send these flags (older clients may), but they're only honored when
    // the caller is actually an admin — otherwise the 409 checks below still fire.
    const isAdminCaller = (req as any).employee?.role === 'admin';
    const confirm_anomaly = isAdminCaller && !!req.body.confirm_anomaly;
    const confirm_large_sale = isAdminCaller && !!req.body.confirm_large_sale;
    const shiftState = await db('shifts')
      .where({ id: req.params.id })
      .select('readings_revision')
      .first();
    const currentRevision = Number(shiftState?.readings_revision || 0);
    if (expected_revision !== undefined && Number(expected_revision) !== currentRevision) {
      const stale = staleShiftWrite('readings', currentRevision);
      return res.status(stale.httpStatus).json({
        success: false,
        error: stale.message,
        code: stale.code,
        current_revision: stale.currentRevision,
      });
    }

    // Current fuel prices keyed by fuel_type, used by Layer 2 (price sanity).
    const today = getKenyaDate();
    const priceRows = await db('fuel_prices')
      .where('effective_date', '<=', today)
      .orderBy('effective_date', 'desc')
      .orderBy('id', 'desc');
    const priceByFuel: Record<string, number> = {};
    for (const p of priceRows) {
      if (!(p.fuel_type in priceByFuel)) priceByFuel[p.fuel_type] = Number(p.price_per_litre);
    }

    // Validate every reading first; only persist after all pass.
    const errors: string[] = [];
    type Anomaly = { pump_id: number; pump_label: string; observed: number; expected: number; deviation_kes: number; deviation_pct: number };
    type RolloverConfirm = { pump_id: number; pump_label: string; field: 'litres' | 'amount'; raw: number; cumulative: number };
    type LargeSale = {
      pump_id: number;
      pump_label: string;
      litres_sold: number;
      amount_sold: number;
      litres_threshold: number;
      amount_threshold: number;
    };
    const anomalies: Anomaly[] = [];
    const rolloverConfirms: RolloverConfirm[] = [];
    const largeSales: LargeSale[] = [];
    // Resolved cumulative closings, keyed by pump_id, used in the persist loop.
    const resolved: Record<number, { closing_litres: number; closing_amount: number }> = {};
    const MAX_PRICE_DEVIATION_KES = 1.5; // absolute KES/L — station's own set price should be near-exact, not a %

    for (const r of readings) {
      const existing = await db('pump_readings as pr')
        .join('pumps as p', 'pr.pump_id', 'p.id')
        .where({ 'pr.shift_id': req.params.id, 'pr.pump_id': r.pump_id })
        .select(
          'pr.opening_litres', 'pr.opening_amount',
          'p.label as pump_label', 'p.fuel_type',
          'p.meter_capacity_litres', 'p.meter_capacity_amount',
        )
        .first();
      if (!existing) continue;

      const oL = Number(existing.opening_litres);
      const oA = Number(existing.opening_amount);
      const capL = Number(existing.meter_capacity_litres) || 1000000;
      const capA = Number(existing.meter_capacity_amount) || 1000000;

      // Resolve cumulative closing_litres: prefer raw input (compensated for
      // rollover) over direct cumulative input.
      let cL: number;
      if (r.raw_closing_litres !== undefined) {
        const out = compensate(oL, Number(r.raw_closing_litres), capL);
        if (!out.ok) {
          errors.push(`Pump ${existing.pump_label}: ${out.reason}`);
          continue;
        }
        if (out.rolledOver && !r.rollover_litres) {
          rolloverConfirms.push({
            pump_id: r.pump_id, pump_label: existing.pump_label, field: 'litres',
            raw: Number(r.raw_closing_litres), cumulative: out.cumulative,
          });
        }
        cL = out.cumulative;
      } else {
        cL = Number(r.closing_litres);
      }

      // Same for amount.
      let cA: number;
      if (r.raw_closing_amount !== undefined) {
        const out = compensate(oA, Number(r.raw_closing_amount), capA);
        if (!out.ok) {
          errors.push(`Pump ${existing.pump_label}: ${out.reason}`);
          continue;
        }
        if (out.rolledOver && !r.rollover_amount) {
          rolloverConfirms.push({
            pump_id: r.pump_id, pump_label: existing.pump_label, field: 'amount',
            raw: Number(r.raw_closing_amount), cumulative: out.cumulative,
          });
        }
        cA = out.cumulative;
      } else {
        cA = Number(r.closing_amount);
      }

      resolved[r.pump_id] = { closing_litres: cL, closing_amount: cA };

      // Phase 12: monotonic check — closing must be >= opening.
      if (cL < oL) {
        errors.push(`Pump ${existing.pump_label}: closing litres ${cL} is below opening ${oL}.`);
      }
      if (cA < oA) {
        errors.push(`Pump ${existing.pump_label}: closing amount ${cA} is below opening ${oA}.`);
      }
      if (cL < oL || cA < oA) continue;

      const lDelta = Math.round((cL - oL) * 100) / 100;
      const aDelta = Math.round((cA - oA) * 100) / 100;

      // Layer 1: cross-field zero check — pumps cannot dispense KES without
      // dispensing litres (or vice versa). One field changing while the other
      // stays at opening is the shift-42 bug class.
      if (lDelta > 0 && aDelta === 0) {
        errors.push(`Pump ${existing.pump_label}: litres changed by ${lDelta.toFixed(2)} but amount did not. Did you forget the closing amount?`);
        continue;
      }
      if (aDelta > 0 && lDelta === 0) {
        errors.push(`Pump ${existing.pump_label}: amount changed by ${aDelta.toFixed(2)} but litres did not. Did you forget the closing litres?`);
        continue;
      }

      // Layer 2: price-per-litre sanity check. Soft — caller can confirm and proceed.
      if (lDelta > 0 && aDelta > 0) {
        const observed = aDelta / lDelta;
        const expected = priceByFuel[existing.fuel_type];
        if (expected && Math.abs(observed - expected) > MAX_PRICE_DEVIATION_KES) {
          anomalies.push({
            pump_id: r.pump_id,
            pump_label: existing.pump_label,
            observed: Math.round(observed * 100) / 100,
            expected: Math.round(expected * 100) / 100,
            deviation_kes: Math.round((observed - expected) * 100) / 100,
            deviation_pct: Math.round(((observed - expected) / expected) * 1000) / 10,
          });
        }
      }

      // Layer 3: implausible-sale guard. A typo can keep the right KES/L
      // price while still creating a huge fake sale.
      const historical = await db('pump_readings as pr')
        .join('shifts as s', 'pr.shift_id', 's.id')
        .where('pr.pump_id', r.pump_id)
        .where('s.status', 'closed')
        .whereNot('pr.shift_id', req.params.id)
        .max({ max_litres: 'pr.litres_sold', max_amount: 'pr.amount_sold' })
        .first();
      const defaultMaxLitres = Number(process.env.MAX_PUMP_LITRES_PER_SHIFT || 10000);
      const expectedPrice = priceByFuel[existing.fuel_type] || 200;
      const defaultMaxAmount = Number(process.env.MAX_PUMP_AMOUNT_PER_SHIFT || (defaultMaxLitres * expectedPrice));
      const litresThreshold = Math.max(defaultMaxLitres, (Number(historical?.max_litres) || 0) * 2);
      const amountThreshold = Math.max(defaultMaxAmount, (Number(historical?.max_amount) || 0) * 2);
      if (lDelta > litresThreshold || aDelta > amountThreshold) {
        largeSales.push({
          pump_id: r.pump_id,
          pump_label: existing.pump_label,
          litres_sold: lDelta,
          amount_sold: aDelta,
          litres_threshold: Math.round(litresThreshold * 100) / 100,
          amount_threshold: Math.round(amountThreshold * 100) / 100,
        });
      }
    }

    if (errors.length > 0) {
      console.log('[shifts:readings PUT] hard errors', errors);
      return res.status(400).json({ success: false, error: errors.join(' ') });
    }

    if (rolloverConfirms.length > 0) {
      console.log('[shifts:readings PUT] rollover confirm required', rolloverConfirms);
      return res.status(409).json({
        success: false,
        code: 'ROLLOVER_REQUIRED',
        error: 'Pump display rollover detected. Confirm to proceed.',
        rollovers: rolloverConfirms,
      });
    }

    if (largeSales.length > 0 && !confirm_large_sale) {
      console.log('[shifts:readings PUT] large sale confirm required', largeSales);
      return res.status(409).json({
        success: false,
        code: 'LARGE_SALE_CONFIRMATION_REQUIRED',
        error: 'One or more pump readings imply an unusually large sale. Re-check the display values or confirm with manager approval.',
        large_sales: largeSales,
      });
    }

    if (anomalies.length > 0 && !confirm_anomaly) {
      console.log('[shifts:readings PUT] price anomalies (require confirm)', anomalies);
      return res.status(409).json({
        success: false,
        code: 'PRICE_ANOMALY',
        error: 'Price-per-litre looks off. Re-check the readings or confirm to proceed.',
        anomalies,
      });
    }

    const result = await db.transaction(async (trx) => {
      const changed = await trx('shifts')
        .where({
          id: req.params.id,
          status: 'open',
          readings_revision: currentRevision,
        })
        .update({ readings_revision: currentRevision + 1 });
      if (changed !== 1) {
        const latest = await trx('shifts')
          .where({ id: req.params.id })
          .select('readings_revision')
          .first();
        throw staleShiftWrite('readings', Number(latest?.readings_revision || currentRevision));
      }

      const pumpInfo = new Map<number, any>((await trx('pumps').select('id', 'label', 'meter_capacity_litres', 'meter_capacity_amount')).map((p: any) => [Number(p.id), p]));
      const readingChanges: ShiftChange[] = [];
      for (const r of readings) {
        const existing = await trx('pump_readings')
          .where({ shift_id: req.params.id, pump_id: r.pump_id })
          .first();

        if (existing) {
          const cL = resolved[r.pump_id].closing_litres;
          const cA = resolved[r.pump_id].closing_amount;
          const pumpRow = pumpInfo.get(Number(r.pump_id));
          const label = pumpRow?.label || `Pump ${r.pump_id}`;
          const capL = Number(pumpRow?.meter_capacity_litres) || 1000000;
          const capA = Number(pumpRow?.meter_capacity_amount) || 1000000;
          readingChanges.push(
            { key: `${r.pump_id}:litres`, label: `${label} litres`, from: meterDisplay(Number(existing.closing_litres), capL), to: meterDisplay(cL, capL) },
            { key: `${r.pump_id}:amount`, label: `${label} KES`, from: meterDisplay(Number(existing.closing_amount), capA), to: meterDisplay(cA, capA) },
          );
          const litres_sold = cL - Number(existing.opening_litres);
          const amount_sold = cA - Number(existing.opening_amount);
          await trx('pump_readings')
            .where({ shift_id: req.params.id, pump_id: r.pump_id })
            .update({
              closing_litres: cL,
              closing_amount: cA,
              litres_sold,
              amount_sold,
            });
        }
      }

      await recordShiftHistory(trx, { shiftId: Number(req.params.id), kind: 'readings', employeeId: historyActor(req), changes: readingChanges });

      const updatedReadings = await trx('pump_readings')
        .join('pumps', 'pump_readings.pump_id', 'pumps.id')
        .select('pump_readings.*', 'pumps.label as pump_label', 'pumps.nozzle_label', 'pumps.fuel_type', 'pumps.meter_capacity_litres', 'pumps.meter_capacity_amount')
        .where('pump_readings.shift_id', req.params.id);
      return { readings: updatedReadings, revision: currentRevision + 1 };
    });

    res.json({ success: true, data: result.readings, revision: result.revision });
  } catch (err: any) {
    res.status(err.httpStatus || 500).json({
      success: false,
      error: err.message,
      code: err.code,
      current_revision: err.currentRevision,
    });
  }
});

// PUT update collections for a shift
router.put('/:id/collections', requireAuth, requireOwnShiftOrAdmin, validate(updateCollectionsSchema), async (req, res) => {
  try {
    if (!(await requireOpenShift(req, res))) return;
    const cashAmount = Number(req.body.cash_amount);
    const mpesaAmount = Number(req.body.mpesa_amount);
    const expectedRevision = req.body.expected_revision;
    const shiftState = await db('shifts')
      .where({ id: req.params.id })
      .select('collections_revision', 'reconciliation_basis')
      .first();
    requireBalanceContract(shiftState, req.body.reconciliation_basis);
    const currentRevision = Number(shiftState?.collections_revision || 0);
    if (expectedRevision !== undefined && Number(expectedRevision) !== currentRevision) {
      const stale = staleShiftWrite('collections', currentRevision);
      return res.status(stale.httpStatus).json({
        success: false,
        error: stale.message,
        code: stale.code,
        current_revision: stale.currentRevision,
      });
    }

    const result = await db.transaction(async (trx) => {
      const basisState = await trx('shifts').where({ id: req.params.id }).first();
      requireBalanceContract(basisState, req.body.reconciliation_basis);
      const changed = await trx('shifts')
        .where({
          id: req.params.id,
          status: 'open',
          collections_revision: currentRevision,
        })
        .update({ collections_revision: currentRevision + 1 });
      if (changed !== 1) {
        const latest = await trx('shifts')
          .where({ id: req.params.id })
          .select('collections_revision')
          .first();
        throw staleShiftWrite('collections', Number(latest?.collections_revision || currentRevision));
      }

      const creditRow = await trx('shift_credits')
        .where({ shift_id: req.params.id })
        .whereNull('deleted_at')
        .sum('amount as total')
        .first();
      const creditsAmount = Number((creditRow as any)?.total || 0);
      const totalCollected = cashAmount + mpesaAmount + creditsAmount;
      const existing = await trx('shift_collections').where({ shift_id: req.params.id }).first();
      const values = {
        cash_amount: cashAmount,
        mpesa_amount: mpesaAmount,
        credits_amount: creditsAmount,
        total_collected: totalCollected,
      };
      if (existing) {
        await trx('shift_collections').where({ shift_id: req.params.id }).update(values);
      } else {
        await trx('shift_collections').insert({ shift_id: req.params.id, ...values });
      }
      await recordShiftHistory(trx, {
        shiftId: Number(req.params.id), kind: 'money', employeeId: historyActor(req),
        changes: [
          { key: 'cash', label: 'Cash', from: existing ? Number(existing.cash_amount) : null, to: cashAmount },
          { key: 'mpesa', label: 'M-Pesa', from: existing ? Number(existing.mpesa_amount) : null, to: mpesaAmount },
        ],
      });

      const collections = await trx('shift_collections').where({ shift_id: req.params.id }).first();
      return { collections, revision: currentRevision + 1 };
    });
    res.json({ success: true, data: collectionView(result.collections), revision: result.revision });
  } catch (err: any) {
    res.status(err.httpStatus || 500).json({
      success: false,
      error: err.message,
      code: err.code,
      current_revision: err.currentRevision,
    });
  }
});

// POST add shift expense
router.post('/:id/expenses', requireAuth, requireOwnShiftOrAdmin, validate(createShiftExpenseSchema), async (req, res) => {
  try {
    if (!(await requireOpenShift(req, res))) return;
    const { category, description, amount } = req.body;
    if (category.trim().toLowerCase() === 'wages') {
      return res.status(400).json({
        success: false,
        error: 'Record employee pay through the shift wage or payroll workflow, not as a shift expense.',
      });
    }
    const key = normalizeIdempotencyKey(req.get('Idempotency-Key'));
    const result = await runIdempotent(
      db,
      { scope: `shift:${req.params.id}:expense`, key, payload: req.body },
      async (trx) => {
        const shift = await trx('shifts').where({ id: req.params.id }).select('status').first();
        if (!shift || shift.status !== 'open') {
          throw Object.assign(new Error('Cannot modify a closed shift.'), { httpStatus: 400 });
        }
        const [expId] = await trx('shift_expenses').insert({
          shift_id: req.params.id, category, description, amount,
          created_at: new Date().toISOString(), created_by_employee_id: historyActor(req),
        });
        const expense = await trx('shift_expenses').where({ id: expId }).first();
        return { status: 201, body: { success: true, data: expense } };
      },
    );
    if (result.replayed) res.set('Idempotency-Replayed', 'true');
    res.status(result.status).json(result.body);
  } catch (err: any) {
    res.status(err.httpStatus || 500).json({ success: false, error: err.message, code: err.code });
  }
});

// DELETE shift expense
router.delete('/:id/expenses/:expenseId', requireAdmin, async (req, res) => {
  try {
    if (!(await requireOpenShift(req, res))) return;
    await db.transaction(async (trx) => {
      const expense = await trx('shift_expenses').where({ id: req.params.expenseId, shift_id: req.params.id }).whereNull('deleted_at').first();
      if (!expense) return;
      await trx('shift_expenses').where({ id: expense.id }).update({ deleted_at: new Date().toISOString() });
      await recordShiftHistory(trx, {
        shiftId: Number(req.params.id), kind: 'removed', employeeId: historyActor(req),
        changes: [{ key: `expense:${expense.id}`, label: `Expense · ${expense.category}`, from: Number(expense.amount), to: null }],
      });
    });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST add shift credit — creates shift_credit + credits line item, increments account balance
router.post('/:id/credits', requireAuth, requireOwnShiftOrAdmin, validate(createShiftCreditSchema), async (req, res) => {
  try {
    if (!(await requireOpenShift(req, res))) return;
    const { account_id: accountId, customer_name, customer_phone, description, fuel_type: fuelType } = req.body;
    const shiftId = req.params.id;

    const key = normalizeIdempotencyKey(req.get('Idempotency-Key'));
    const result = await runIdempotent(
      db,
      { scope: `shift:${shiftId}:credit`, key, payload: req.body },
      async (trx) => {
      const shift = await trx('shifts').where({ id: shiftId }).select('status', 'shift_date').first();
      if (!shift || shift.status !== 'open') {
        throw Object.assign(new Error('Cannot modify a closed shift.'), { httpStatus: 400 });
      }
      // A fuel debt is entered in litres or amount at the shift's pump price;
      // its description says what was taken, then what was typed (vehicle,
      // driver). Other debts are an amount with the typed description.
      const fuel = fuelType === 'petrol' || fuelType === 'diesel'
        ? await fuelDebtFigures(trx, { fuelType, shiftDate: String(shift.shift_date || getKenyaDate()).slice(0, 10), litres: req.body.litres, amount: req.body.amount })
        : null;
      const amount = fuel ? fuel.amount : Number(req.body.amount);
      const typedDescription = typeof description === 'string' ? description.trim() : '';
      const fuelLine = fuel
        ? `${fuelType === 'petrol' ? 'Petrol' : 'Diesel'} ${fuel.litres.toLocaleString('en-KE', { maximumFractionDigits: 3 })} L at ${fuel.price.toFixed(2)}`
        : '';
      const debtDescription = [fuelLine, typedDescription].filter(Boolean).join(' · ') || null;
      // Customers are created in Credits by an administrator, never here: a
      // typed name that matches no customer is refused for everyone. account_id
      // is what current screens send; the name lookup serves cached clients.
      // Phase 6: exclude soft-deleted accounts so we don't resurrect archived ones
      const account = accountId
        ? await trx('credit_accounts')
          .where({ id: accountId, type: 'customer' })
          .whereNull('deleted_at')
          .first()
        : await trx('credit_accounts')
          .whereRaw('LOWER(name) = ?', [String(customer_name).toLowerCase()])
          .where({ type: 'customer' })
          .whereNull('deleted_at')
          .first();
      if (!account) {
        throw Object.assign(
          new Error(`There is no customer account${customer_name ? ` named "${customer_name}"` : ''}. An administrator must add the customer in Credits first.`),
          { code: 'CUSTOMER_NOT_FOUND', httpStatus: 400 },
        );
      }

      // Phase 3B: invoice-mode accounts (e.g. a company billed monthly) must not
      // be debited in KES; they bill by litres at an agreed price later. The
      // mobile shift-close UI should branch on billing_mode and call
      // POST /shifts/:id/invoice-consumption instead.
      if (account.billing_mode === 'invoice') {
        throw Object.assign(
          new Error(
            `"${account.name}" is an invoice-mode customer. Record litres & fuel type via invoice consumption instead of a money credit.`,
          ),
          { code: 'INVOICE_MODE_ACCOUNT', httpStatus: 400 },
        );
      }

      const sessionEmployeeId = Number((req as any).employee?.id) > 0 ? Number((req as any).employee.id) : null;
      const { check, approver } = await authorizeCreditExtension({
        account,
        amount,
        override: req.body.limit_override === true,
        approvalToken: req.body.approval_token,
        binding: approvalBindings.credit_override({ account_id: account.id, shift_id: Number(shiftId), amount }),
        sessionEmployeeId,
      }, trx);

      // 1. Create credits line item (preserved for shift reporting / audit trail)
      const [mainCreditId] = await trx('credits').insert({
        customer_name: account.name,
        customer_phone: customer_phone || null,
        amount,
        balance: amount,
        shift_id: shiftId,
        description: debtDescription,
        status: 'outstanding',
        account_id: account.id,
      });

      // 2. Create shift_credits entry (for shift accountability)
      const [shiftCreditId] = await trx('shift_credits').insert({
        shift_id: shiftId,
        customer_name: account.name,
        customer_phone: customer_phone || null,
        amount,
        description: debtDescription,
        credit_id: mainCreditId,
        fuel_type: fuel ? fuelType : null,
        litres: fuel ? fuel.litres : null,
        unit_price: fuel ? fuel.price : null,
      });

      if (approver) {
        await recordCreditOverride(trx, {
          account,
          shiftId: Number(shiftId),
          creditId: mainCreditId,
          check,
          approver,
          recordedBy: sessionEmployeeId,
        });
      }

      // 3. Recompute the account balance from source rows (Phase 1 stale-cache fix:
      //    replaces the increment/decrement pattern that risks drift over time).
      await recomputeAccountBalance(account.id, trx);

      // 4. Update credits_amount in shift_collections (auto-sum)
      const totalCredits = await trx('shift_credits')
        .where({ shift_id: shiftId })
        .whereNull('deleted_at')
        .sum('amount as total')
        .first();
      const existing = await trx('shift_collections').where({ shift_id: shiftId }).first();
      const creditsTotal = Number((totalCredits as any)?.total || 0);
      if (existing) {
        await trx('shift_collections').where({ shift_id: shiftId }).update({
          credits_amount: creditsTotal,
          total_collected: existing.cash_amount + existing.mpesa_amount + creditsTotal,
        });
      } else {
        await trx('shift_collections').insert({
          shift_id: shiftId,
          cash_amount: 0,
          mpesa_amount: 0,
          credits_amount: creditsTotal,
          total_collected: creditsTotal,
        });
      }

      const shiftCredit = await trx('shift_credits').where({ id: shiftCreditId }).first();
      return { status: 201, body: { success: true, data: shiftCredit } };
      },
    );

    if (result.replayed) res.set('Idempotency-Replayed', 'true');
    res.status(result.status).json(result.body);
  } catch (err: any) {
    // details carries a limit breach's figures for the approval prompt.
    res.status(err.httpStatus || err.http || 500).json({ success: false, error: err.message, code: err.code, details: err.details });
  }
});

// DELETE shift credit — decrements account balance and voids the credits line item
router.delete('/:id/credits/:creditId', requireAdmin, async (req, res) => {
  try {
    if (!(await requireOpenShift(req, res))) return;
    const shiftId = req.params.id;

    await db.transaction(async (trx) => {
      const shiftCredit = await trx('shift_credits')
        .where({ id: req.params.creditId, shift_id: shiftId })
        .whereNull('deleted_at')
        .first();

      if (shiftCredit) {
        const now = new Date().toISOString();

        // A debt with money paid on it is never half-removed (the shift dropping
        // it while the customer still owes it): reverse the payment first, as
        // Cancel shift requires. Payments pay debts through allocations; very
        // old ones named the debt directly.
        if (shiftCredit.credit_id) {
          const allocation = await trx('credit_payment_allocations')
            .where({ credit_id: shiftCredit.credit_id })
            .whereNull('reversed_at')
            .first('id');
          const direct = await trx('credit_payments')
            .where({ credit_id: shiftCredit.credit_id, status: 'posted' })
            .whereNull('deleted_at')
            .first('id');
          if (allocation || direct) {
            throw Object.assign(
              new Error('This credit sale has a payment on it. Reverse the payment first, then remove the sale.'),
              { httpStatus: 409, code: 'SHIFT_CREDIT_HAS_PAYMENT' },
            );
          }
        }

        // Soft-delete the shift credit
        await trx('shift_credits').where({ id: req.params.creditId }).update({ deleted_at: now });
        await recordShiftHistory(trx, {
          shiftId: Number(shiftId), kind: 'removed', employeeId: historyActor(req),
          changes: [{ key: `credit:${shiftCredit.id}`, label: `Credit sale · ${shiftCredit.customer_name || 'customer'}`, from: Number(shiftCredit.amount), to: null }],
        });

        // Soft-delete the main credits line item (no payment is on it: checked above)
        if (shiftCredit.credit_id) {
          const credit = await trx('credits').where({ id: shiftCredit.credit_id }).first();
          if (credit) {
            await trx('credits')
              .where({ id: shiftCredit.credit_id })
              .update({ deleted_at: now, status: 'cancelled' });

            // Phase 1 stale-cache fix: recompute account balance from source rows
            if (credit.account_id) {
              await recomputeAccountBalance(credit.account_id, trx);
            }
          }
        }
      }

      // Update credits_amount total
      const totalCredits = await trx('shift_credits')
        .where({ shift_id: shiftId })
        .whereNull('deleted_at')
        .sum('amount as total')
        .first();
      const existing = await trx('shift_collections').where({ shift_id: shiftId }).first();
      const creditsTotal = Number((totalCredits as any)?.total || 0);
      if (existing) {
        await trx('shift_collections').where({ shift_id: shiftId }).update({
          credits_amount: creditsTotal,
          total_collected: existing.cash_amount + existing.mpesa_amount + creditsTotal,
        });
      }
    });

    res.json({ success: true });
  } catch (err: any) {
    res.status(err.httpStatus || 500).json({ success: false, error: err.message, code: err.code });
  }
});

// ─── Phase 3B: Invoice Consumption (invoice-mode customers) ──────────────────
// Attendants record LITRES per fuel type for invoice-mode customers during a
// shift. Retail price is snapshotted for shift-balance math only; the actual
// agreed price is set later when the invoice is generated. No KES debit hits
// the customer account here — just a litre ledger that later rolls up into a
// customer_invoices row.

// POST /shifts/:id/invoice-consumption
// Body: { account_id, tank_id?, fuel_type: 'petrol' | 'diesel', litres }
router.post('/:id/invoice-consumption', requireAuth, requireOwnShiftOrAdmin, async (req, res) => {
  try {
    if (!(await requireOpenShift(req, res))) return;
    const shiftId = Number(req.params.id);
    // The fill is entered in litres or amount (update #28); the pump it came
    // from is not asked for. An older client may still send pump_id.
    const { account_id, pump_id, tank_id, fuel_type } = req.body;

    if (!account_id || !fuel_type || (req.body.litres === undefined && req.body.amount === undefined)) {
      return res
        .status(400)
        .json({ success: false, error: 'Choose the customer and fuel, and enter the litres or the amount' });
    }
    if (fuel_type !== 'petrol' && fuel_type !== 'diesel') {
      return res.status(400).json({ success: false, error: "fuel_type must be 'petrol' or 'diesel'" });
    }

    const key = normalizeIdempotencyKey(req.get('Idempotency-Key'));
    const result = await runIdempotent(
      db,
      { scope: `shift:${shiftId}:invoice-consumption`, key, payload: req.body },
      async (trx) => {
      const account = await trx('credit_accounts')
        .where({ id: account_id })
        .whereNull('deleted_at')
        .first();
      if (!account) throw Object.assign(new Error('Credit account not found'), { http: 404 });
      if (account.type !== 'customer') {
        throw Object.assign(new Error('Invoice consumption only applies to customer accounts'), { http: 400 });
      }
      if (account.billing_mode !== 'invoice') {
        throw Object.assign(
          new Error(`Account "${account.name}" is money-mode. Use POST /shifts/:id/credits instead.`),
          { http: 400 },
        );
      }

      const shift = await trx('shifts').where({ id: shiftId }).first();
      if (!shift) throw Object.assign(new Error('Shift not found'), { http: 404 });
      if (shift.status !== 'open') {
        throw Object.assign(new Error('Cannot modify a closed shift.'), { http: 400 });
      }

      const figures = await fuelDebtFigures(trx, {
        fuelType: fuel_type,
        shiftDate: String(shift.shift_date || getKenyaDate()).slice(0, 10),
        litres: req.body.litres,
        amount: req.body.amount,
      });
      const retailPrice = figures.price;
      const retailAmount = figures.amount;
      const litresNum = figures.litres;
      const source = await resolveConsumptionSource(trx, {
        fuelType: fuel_type,
        pumpId: pump_id ? Number(pump_id) : null,
        tankId: tank_id ? Number(tank_id) : null,
      });

      const sessionEmployeeId = Number((req as any).employee?.id) > 0 ? Number((req as any).employee.id) : null;
      const { check, approver } = await authorizeCreditExtension({
        account,
        amount: retailAmount,
        override: req.body.limit_override === true,
        approvalToken: req.body.approval_token,
        // Bound to litres as submitted: the retail value is the server's to price.
        binding: approvalBindings.consumption_override({
          account_id: account.id,
          shift_id: shiftId,
          fuel_type,
          litres: litresNum,
        }),
        sessionEmployeeId,
      }, trx);

      const [id] = await trx('invoice_consumption').insert({
        account_id,
        shift_id: shiftId,
        pump_id: source.pump_id,
        tank_id: source.tank_id,
        fuel_type,
        litres: litresNum,
        retail_price_at_time: retailPrice,
        retail_amount: retailAmount,
        created_by_employee_id: sessionEmployeeId,
      });
      if (approver) {
        await recordCreditOverride(trx, {
          account,
          shiftId,
          consumptionId: id,
          check,
          approver,
          recordedBy: sessionEmployeeId,
        });
      }
      const created = await trx('invoice_consumption').where({ id }).first();
      const entry = { ...created, source_required: source.source_required };
      return { status: 201, body: { success: true, data: entry } };
      },
    );

    if (result.replayed) res.set('Idempotency-Replayed', 'true');
    res.status(result.status).json(result.body);
  } catch (err: any) {
    const status = err.http || err.httpStatus || 500;
    // details carries a limit breach's figures for the approval prompt.
    res.status(status).json({ success: false, error: err.message, code: err.code, details: err.details });
  }
});

// PUT /shifts/:id/invoice-consumption/:entryId
// Editable: litres and source. fuel_type/account_id remain frozen.
router.put('/:id/invoice-consumption/:entryId', requireAdmin, async (req, res) => {
  try {
    if (!(await requireOpenShift(req, res))) return;
    const shiftId = Number(req.params.id);
    const entryId = Number(req.params.entryId);

    const updated = await db.transaction(async (trx) => {
      const shift = await trx('shifts').where({ id: shiftId }).first();
      if (!shift) throw Object.assign(new Error('Shift not found'), { http: 404 });
      if (shift.status !== 'open') {
        throw Object.assign(new Error('Cannot modify a closed shift.'), { http: 400 });
      }

      const entry = await trx('invoice_consumption')
        .where({ id: entryId, shift_id: shiftId })
        .whereNull('deleted_at')
        .first();
      if (!entry) throw Object.assign(new Error('Consumption entry not found'), { http: 404 });
      if (entry.invoice_line_id) {
        throw Object.assign(
          new Error('Entry is reserved or invoiced and cannot be edited from the shift.'),
          { http: 400 },
        );
      }

      const update: any = { updated_at: new Date().toISOString() };
      if (req.body.litres !== undefined) {
        const litresNum = Number(req.body.litres);
        if (!Number.isFinite(litresNum) || litresNum <= 0) {
          throw Object.assign(new Error('litres must be a positive number'), { http: 400 });
        }
        update.litres = litresNum;
        update.retail_amount = Math.round(litresNum * Number(entry.retail_price_at_time) * 100) / 100;
        const account = await trx('credit_accounts').where({ id: entry.account_id }).first('name');
        await recordShiftHistory(trx, {
          shiftId, kind: 'changed_entry', employeeId: historyActor(req),
          changes: [{ key: `invoice:${entry.id}`, label: `Invoice fuel litres · ${account?.name || 'customer'}`, from: Number(entry.litres), to: litresNum }],
        });
      }

      if (req.body.pump_id !== undefined || req.body.tank_id !== undefined) {
        const source = await resolveConsumptionSource(trx, {
          fuelType: entry.fuel_type,
          pumpId: req.body.pump_id !== undefined
            ? (req.body.pump_id ? Number(req.body.pump_id) : null)
            : (entry.pump_id ? Number(entry.pump_id) : null),
          tankId: req.body.tank_id !== undefined
            ? (req.body.tank_id ? Number(req.body.tank_id) : null)
            : (entry.tank_id ? Number(entry.tank_id) : null),
        });
        update.pump_id = source.pump_id;
        update.tank_id = source.tank_id;
      }

      await trx('invoice_consumption').where({ id: entryId }).update(update);
      return trx('invoice_consumption').where({ id: entryId }).first();
    });
    res.json({ success: true, data: updated });
  } catch (err: any) {
    res.status(err.http || err.httpStatus || 500).json({ success: false, error: err.message });
  }
});

router.get('/:id/cancellation-preview', requireAdmin, async (req, res) => {
  try {
    const data = await previewShiftCancellation(Number(req.params.id));
    res.json({ success: true, data });
  } catch (err: any) {
    res.status(err.http || 500).json({ success: false, error: err.message, code: err.code });
  }
});

router.post('/:id/cancel', requireAdmin, validate(shiftCancellationSchema), async (req: any, res) => {
  try {
    const data = await cancelOpenShift(Number(req.params.id), {
      reason: req.body.reason,
      actorId: req.employee?.id,
    });
    res.json({ success: true, data });
  } catch (err: any) {
    res.status(err.http || 500).json({ success: false, error: err.message, code: err.code });
  }
});

router.put('/:id/review', requireAdmin, validate(shiftReviewSchema), async (req: any, res) => {
  try {
    const review = await updateShiftReview(db, Number(req.params.id), {
      status: req.body.review_status,
      notes: req.body.notes,
      actor: {
        employeeId: req.employee?.id,
        role: req.employee?.role,
      },
    });
    res.json({ success: true, data: review });
  } catch (err: any) {
    res.status(err.httpStatus || 500).json({
      success: false,
      error: err.message,
      code: err.code,
    });
  }
});

// DELETE /shifts/:id/invoice-consumption/:entryId (soft-delete; blocked once invoiced)
router.delete('/:id/invoice-consumption/:entryId', requireAdmin, async (req, res) => {
  try {
    if (!(await requireOpenShift(req, res))) return;
    const shiftId = Number(req.params.id);
    const entryId = Number(req.params.entryId);

    await db.transaction(async (trx) => {
      const shift = await trx('shifts').where({ id: shiftId }).first();
      if (!shift) throw Object.assign(new Error('Shift not found'), { http: 404 });
      if (shift.status !== 'open') {
        throw Object.assign(new Error('Cannot modify a closed shift.'), { http: 400 });
      }

      const entry = await trx('invoice_consumption')
        .where({ id: entryId, shift_id: shiftId })
        .whereNull('deleted_at')
        .first();
      if (!entry) throw Object.assign(new Error('Consumption entry not found'), { http: 404 });
      if (entry.invoice_line_id) {
        throw Object.assign(
          new Error('Entry is reserved or invoiced and cannot be deleted.'),
          { http: 400 },
        );
      }

      const now = new Date().toISOString();
      await trx('invoice_consumption')
        .where({ id: entryId })
        .update({ deleted_at: now, updated_at: now, entry_status: 'deleted' });
      const account = await trx('credit_accounts').where({ id: entry.account_id }).first('name');
      await recordShiftHistory(trx, {
        shiftId, kind: 'removed', employeeId: historyActor(req),
        changes: [{ key: `invoice:${entry.id}`, label: `Invoice fuel · ${account?.name || 'customer'} · ${Number(entry.litres)} L`, from: Number(entry.retail_amount), to: null }],
      });
    });
    res.json({ success: true });
  } catch (err: any) {
    res.status(err.http || 500).json({ success: false, error: err.message });
  }
});

// A closed shift is never changed (docs/CORRECTIONS.md). Mistakes
// found after close are fixed by moving the amount between the accounts it
// affects (POST /balance-moves). Corrections posted before this stay on record.
router.post(
  [
    '/:id/corrections',
    '/:id/corrections/preview',
    '/:id/invoice-consumption/:entryId/correction-preview',
    '/:id/invoice-consumption/:entryId/correct',
  ],
  requireAdmin,
  (_req, res) => {
    res.status(410).json({
      success: false,
      error: 'A closed shift cannot be changed. Fix the mistake with Move balance (Credit Accounts or the employee\'s Variances).',
    });
  },
);

/**
 * POST /shifts/:id/credit-receipts
 *
 * Record a prior debt payment received DURING an open shift.
 * The cash (or M-Pesa) goes straight into the shift drawer.
 * Credits issued by an open shift are deliberately excluded: same-shift
 * give-and-collect creates false comfort in the drawer reconciliation.
 *
 * Accounting treatment:
 *   - Reduces credit_accounts.balance (receivable decreases)
 *   - Leaves shift_collections as gross cash/M-Pesa received totals
 *   - Records credit_payments row linked to this shift_id
 *   - Does NOT touch revenue / pump_readings
 *   - Is already included inside the shift's cash/M-Pesa handover totals
 *   - Stays separate from fuel revenue so old debt is not treated as new sales
 */
router.post('/:id/credit-receipts', requireAuth, requireOwnShiftOrAdmin, async (req, res) => {
  if (!(await requireOpenShift(req, res))) return;
  try {
    const shiftId = parseInt(req.params.id as string);
    const { account_id, amount, payment_method, notes, reference } = req.body;
    const pay = Math.round(Number(amount) * 100) / 100;

    if (!account_id || !Number.isFinite(pay) || pay <= 0) {
      return res.status(400).json({ success: false, error: 'account_id and a positive amount are required' });
    }

    const method = payment_method || 'cash';
    if (!['cash', 'mpesa'].includes(method)) {
      return res.status(400).json({
        success: false,
        error: 'Shift credit receipts must be cash or M-Pesa because they affect shift collections',
      });
    }

    const today = getKenyaDate();
    const key = normalizeIdempotencyKey(req.get('Idempotency-Key'));
    const result = await runIdempotent(
      db,
      { scope: `shift:${shiftId}:credit-receipt`, key, payload: req.body },
      async (trx) => {
        const paymentResult = await recordMoneyAccountPaymentInTransaction(trx, {
          accountId: Number(account_id),
          amount: pay,
          paymentMethod: method,
          paymentDate: today,
          notes,
          reference,
          shiftId,
        });
        const account = await trx('credit_accounts')
          .where({ id: Number(account_id) })
          .first('name');
        const receipt = { ...paymentResult.payment, account_name: account?.name || null };
        return { status: 201, body: { success: true, data: receipt } };
      },
    );

    if (result.replayed) res.set('Idempotency-Replayed', 'true');
    res.status(result.status).json(result.body);
  } catch (err: any) {
    res.status(paymentHttpStatus(err)).json({ success: false, error: err.message, code: err.code });
  }
});

/**
 * POST /shifts/:id/credit-receipts/:paymentId/reverse
 *
 * Takes back a debt payment recorded on this shift by mistake, while the shift
 * is still open - the payment counterpart of deleting a shift credit, and
 * admin-only like it.
 *
 * Payments are never deleted: the row is marked reversed, with who, when and
 * why, so customer statements and the audit keep an honest history. Reversing
 * restores exactly the credits (or employee debts) the payment settled, so the
 * customer owes what they owed before, and the amount drops out of this
 * shift's expected drawer total (every drawer and report query counts posted
 * payments only). Once a shift closes its drawer is reconciled, so a payment
 * on a closed shift is corrected with POST /:id/corrections instead, which
 * also settles the attendant's shortage - the same rule employee debt
 * receipts follow.
 */
router.post('/:id/credit-receipts/:paymentId/reverse', requireAdmin, async (req: any, res) => {
  if (!(await requireOpenShift(req, res))) return;
  try {
    const shiftId = Number(req.params.id);
    const paymentId = Number(req.params.paymentId);
    const actorId = Number(req.employee?.id) > 0 ? Number(req.employee.id) : null;
    const reason = String(req.body?.reason || '').trim() || `Removed from open shift #${shiftId}`;
    await db.transaction(async (trx) => {
      const payment = await trx('credit_payments')
        .where({ id: paymentId, shift_id: shiftId })
        .whereNull('deleted_at')
        .first();
      if (!payment) {
        throw Object.assign(new Error('That payment is not on this shift.'), { http: 404 });
      }
      // Re-checked inside the transaction: the shift may have closed since.
      const shift = await trx('shifts').where({ id: shiftId }).first('status');
      if (shift?.status !== 'open') {
        throw Object.assign(
          new Error('This shift has closed and cannot be changed. Fix the mistake with Move balance on Credit Accounts.'),
          { http: 409 },
        );
      }
      const payer = payment.account_id ? await trx('credit_accounts').where({ id: payment.account_id }).first('name', 'type', 'employee_id') : null;
      await recordShiftHistory(trx, {
        shiftId, kind: 'removed', employeeId: actorId,
        changes: [{ key: payer?.type === 'employee' ? staffReceiptKey(payer.employee_id, payment.id) : `receipt:${payment.id}`, label: `Debt payment · ${payer?.name || 'customer'}`, from: Number(payment.amount), to: null }],
      });
      if (payment.payment_type === 'staff_debt') {
        await reverseEmployeeDebtReceipt(paymentId, reason, trx, actorId);
      } else {
        await reverseMoneyAccountPaymentInTransaction(trx, { paymentId, reason, actorId });
        // Credit the customer holds on account pays what is owed again.
        if (payment.account_id) await applyCustomerCredit(trx, Number(payment.account_id));
      }
    });
    res.json({ success: true });
  } catch (err: any) {
    res.status(paymentHttpStatus(err)).json({ success: false, error: err.message, code: err.code });
  }
});

// Retired endpoints cannot change posted recovery independently of compensation.
router.put('/:id/wage-deduction', requireAdmin, (_req, res) => res.status(410).json({ success: false, error: 'Pay is never reduced for variances. Record repayments under Employees, Variances.' }));
router.delete('/:id/wage-deduction', requireAdmin, (_req, res) => res.status(409).json({ success: false, error: 'A recorded wage recovery requires an audited reversal, not deletion.' }));

// Shift close no longer recovers debt: variances are repaid separately under
// Employees -> Variances (services/employeeVariances.ts).
router.post('/:id/recovery-preview', requireAdmin, (_req, res) => res.status(410).json({ success: false, error: 'Shift close no longer recovers debt. Record repayments under Employees, Variances.' }));

// PUT close shift — with deduction options and debt carry-forward
// Finalizes financials, stock snapshots, and FIFO costing, so it is admin-only.
router.put('/:id/close', requireAdmin, validate(closeShiftSchema), async (req: any, res: any) => {
  try {
    const {
      notes,
      wage_paid: submittedWage,
      variance_reason: varianceReason,
      reconciliation,
    } = req.body;
    // wage_paid records money actually taken from the drawer.

    const shift = await db('shifts')
      .join('employees', 'shifts.employee_id', 'employees.id')
      .select('shifts.*', 'employees.daily_wage', 'employees.id as emp_id', 'employees.name as emp_name')
      .where('shifts.id', req.params.id)
      .first();

    if (!shift) return res.status(404).json({ success: false, error: 'Shift not found' });

    // Phase 4: guard against double-close (already-closed shift)
    requireBalanceContract(shift, req.body.reconciliation_basis);
    if (shift.status !== 'open') {
      return res.status(400).json({ success: false, error: `Shift is already ${shift.status}.` });
    }

    const normalizedWage = submittedWage === undefined || submittedWage === null
      ? 0
      : Number(submittedWage);
    if (!Number.isFinite(normalizedWage) || normalizedWage < 0) {
      return res.status(400).json({ success: false, error: 'wage_paid must be a non-negative number' });
    }

    const warnings: string[] = [];
    const closeTime = new Date().toISOString();
    const closeTimeSql = toSqliteDateTime(closeTime);

    await db.transaction(async (trx) => {
      const currentShift = await trx('shifts').where({ id: shift.id }).first();
      if (currentShift?.status !== 'open') throw Object.assign(new Error('Shift is no longer open.'), { httpStatus: 409 });
      requireBalanceContract(currentShift, req.body.reconciliation_basis);
      if (currentShift.reconciliation_basis === 'balances_v1'
        && req.body.expected_funds_revision !== await fundsRevision(trx, Number(shift.id))) {
        throw Object.assign(new Error('Opening funds or money movements changed. Reload and review this shift before closing.'),
          { httpStatus: 409, code: 'STALE_SHIFT_FUNDS' });
      }
      // Calculate variance
      const readings = await trx('pump_readings')
        .join('pumps', 'pump_readings.pump_id', 'pumps.id')
        .where('pump_readings.shift_id', shift.id)
        .where('pumps.active', true);

      const collections = await trx('shift_collections').where({ shift_id: shift.id }).first();
      if (currentShift.reconciliation_basis === 'balances_v1' && (!collections || Number(currentShift.collections_revision || 0) === 0)) {
        throw Object.assign(new Error('Record and save the actual cash remaining and M-Pesa balance before closing. Enter zero explicitly if nothing remains.'),
          { httpStatus: 409, code: 'SHIFT_CLOSING_COUNT_REQUIRED' });
      }
      const expenses = await trx('shift_expenses').where({ shift_id: shift.id }).whereNull('deleted_at');
      const shiftCredits = await trx('shift_credits').where({ shift_id: shift.id }).whereNull('deleted_at');
      const creditReceipts = await trx('credit_payments')
        .where({ shift_id: shift.id })
        .where({ status: 'posted' })
        .whereNull('deleted_at');
      const payrollPayments = await trx('payroll_payments')
        .where({ shift_id: shift.id, status: 'posted' });
      // Phase 3B: invoice-mode consumption — retail_amount enters the balance math
      // exactly like a credit. Agreed-price delta is reconciled at invoice time.
      const invoiceConsumption = await trx('invoice_consumption')
        .where({ shift_id: shift.id })
        .whereNull('deleted_at');
      validateInvoiceConsumptionAgainstReadings(readings, [...invoiceConsumption, ...shiftCredits]);

      const employee_wage = normalizedWage;
      const compensationPlan = shift.compensation_plan_id
        ? await getCompensationPlanById(Number(shift.compensation_plan_id), trx)
        : await getCompensationPlan(
          Number(shift.emp_id),
          shift.shift_date || String(shift.start_time).slice(0, 10),
          trx,
        );
      if (!compensationPlan) {
        throw new Error(`No compensation plan is configured for employee ${shift.emp_id}`);
      }
      const grossEarnings = calculateShiftEarnings(compensationPlan, readings)
        .reduce((sum, earning) => sum + Number(earning.gross_amount || 0), 0);
      if (compensationPlan.pay_schedule !== 'daily' && employee_wage > 0) {
        const err: any = new Error(
          `${compensationPlan.pay_schedule} compensation must be paid through its payroll run.`,
        );
        err.httpStatus = 400;
        throw err;
      }
      if (employee_wage > grossEarnings + 0.005) {
        const err: any = new Error(
          `Direct wage payment cannot exceed this shift's gross earnings of KES ${grossEarnings.toFixed(2)}.`,
        );
        err.httpStatus = 400;
        throw err;
      }
      const financials = currentShift.reconciliation_basis === 'balances_v1'
        ? (await readShiftFinancials(trx, [currentShift])).get(Number(shift.id))
        : null;
      const accountability = computeShiftAccountability({
        readings,
        collections,
        shiftCredits,
        invoiceConsumption,
        creditReceipts,
        expenses,
        employee_wage,
        payrollPayments,
        reconciliation_basis: currentShift.reconciliation_basis,
        opening_cash_amount: financials?.current.opening_cash_amount,
        opening_mpesa_amount: financials?.current.opening_mpesa_amount,
        fundsMovements: financials?.fundsMovements || [],
        actual_wage_paid: employee_wage,
      });
      const { variance } = accountability;
      // No written reason is required for a variance: closing a shift is routine
      // entry, and the shift notes carry any explanation. Reasons stay mandatory
      // only where something already posted is reversed, voided or amended.

      // --- Litre accountability: computed book stock + FIFO costing ---
      const allTanks = await trx('tanks').select('id');
      const shiftDate = shift.shift_date || (shift.start_time || '').slice(0, 10);
      const shiftStartTs = toSqliteDateTime(shift.start_time);

      // The same movement an open shift shows live (services/tankStock.ts).
      const movement = await shiftTankMovement(trx, Number(req.params.id), shiftStartTs, closeTimeSql);
      const tankDeductions: Record<number, number> = {};
      for (const t of allTanks) tankDeductions[t.id] = movement[t.id].sales;

      for (const t of allTanks) {
        const { opening, deliveries, sales, closing } = movement[t.id];

        // Warn if stock goes negative (don't block — fuel was physically sold)
        if (closing < 0) {
          const tankInfo = await trx('tanks').where({ id: t.id }).select('label').first();
          warnings.push(`Tank ${tankInfo?.label || t.id} stock would go negative by ${Math.abs(closing).toFixed(1)} litres. Consider recording a delivery or taking a dip.`);
        }

        let cogs = 0;
        if (sales > 0) {
          const fifoResult = await consumeBatchesFIFO(
            t.id,
            sales,
            parseInt(req.params.id),
            closeTime,
            trx,
          );
          cogs = fifoResult.totalCost;

          // Phase 2 fix: warn if FIFO couldn't find batches for some litres
          // (batchId=0 means 0-cost placeholder — missing delivery records)
          const missingBatch = fifoResult.details.find(d => d.batchId === 0);
          if (missingBatch) {
            const tankInfo = await trx('tanks').where({ id: t.id }).select('label').first();
            warnings.push(
              `Tank ${tankInfo?.label || t.id}: ${missingBatch.litres.toFixed(1)} L sold have no matching delivery batch — COGS for those litres is KES 0. Record the missing delivery to correct profit calculations.`
            );
          }
        }

        await trx('shift_tank_snapshots').insert({
          shift_id: parseInt(req.params.id),
          tank_id: t.id,
          opening_stock_litres: opening,
          deliveries_litres: deliveries,
          sales_litres: sales,
          closing_stock_litres: closing,
          cogs,
        });

      }

      // *** Mark shift closed BEFORE recomputeCache so that computeBookStock
      // sees this shift's status = 'closed' and includes its sales in the total ***
      await generateShiftEarnings(
        {
          id: shift.id,
          employee_id: shift.emp_id,
          compensation_plan_id: shift.compensation_plan_id,
          shift_date: shift.shift_date,
          start_time: shift.start_time,
        },
        readings,
        closeTime,
        trx,
      );

      await trx('shift_close_reconciliations').insert({
        shift_id: shift.id,
        ...snapshotFinancialFields(accountability),
        readings_reviewed: reconciliation.readings_reviewed,
        collections_reviewed: reconciliation.collections_reviewed,
        entries_reviewed: reconciliation.entries_reviewed,
        expected_sales: accountability.expected_sales,
        expected_shift_total: accountability.expected_shift_total,
        cash_received: accountability.total_cash,
        mpesa_received: accountability.total_mpesa,
        credit_receipts: accountability.total_credit_receipts,
        credits_issued: accountability.total_credits,
        invoice_consumption: accountability.total_invoice_consumption,
        expenses: accountability.total_expenses,
        direct_wage_payment: accountability.employee_wage,
        payroll_payments: accountability.total_payroll_payments,
        total_accounted: accountability.total_accounted,
        variance,
        variance_type: variance < 0 ? 'deficit' : variance > 0 ? 'surplus' : 'balanced',
        // No longer collected; kept for past shifts and for older cached clients.
        variance_reason: String(varianceReason || '').trim() || null,
        approved_by_employee_id: Number(req.employee?.id) > 0 ? Number(req.employee.id) : null,
        approved_by_role: req.employee?.role || 'admin',
        approved_at: closeTime,
      });

      // The attendant's over/short goes to their variances. Pay is never
      // reduced for it: wage_paid below is whatever was paid in full.
      await postShiftVariance(
        trx,
        { id: Number(shift.id), employee_id: Number(shift.emp_id), shift_date: shift.shift_date || String(shift.start_time).slice(0, 10) },
        variance,
        Number(req.employee?.id) > 0 ? Number(req.employee.id) : null,
      );

      await trx('shift_reviews').insert({
        shift_id: shift.id,
        review_status: 'pending_review',
        created_at: closeTime,
        updated_at: closeTime,
      });

      await trx('shifts').where({ id: req.params.id }).update({
        status: 'closed',
        end_time: closeTime,
        notes: notes || null,
        wage_paid: employee_wage,
        // Always the full amount entered: variances are repaid separately and
        // never reduce pay (services/employeeVariances.ts).
        direct_wage_cash_amount: employee_wage,
      });

      // This shift's credits are payable from now on, so credit a customer
      // holds on account (from a closed-shift correction) pays them first.
      await applyCustomerCreditForShift(trx, Number(shift.id));

      // Now recompute tank cache — the shift is closed so its sales are included
      for (const t of allTanks) {
        const sales = tankDeductions[t.id] || 0;
        if (sales > 0) {
          const newStock = await recomputeCache(t.id, trx);
          await trx('tank_stock_ledger').insert({
            tank_id: t.id,
            event_type: 'shift_sale',
            reference_id: parseInt(req.params.id),
            litres_change: -sales,
            balance_after: newStock,
            notes: `Shift #${req.params.id} sales: ${sales.toFixed(1)} L`,
          });
        }
        // Phase 1 stale-cache fix: any dip on/after this shift_date now has a
        // stale book_stock_at_dip because this shift's sales weren't counted.
        await recomputeDipsForTankFromDate(t.id, shiftDate, trx);
      }
    });

    res.json({ success: true, ...(warnings.length > 0 ? { warnings } : {}) });
  } catch (err: any) {
    console.error('[shifts:close] ERROR', err.message, err.stack);
    res.status(err.httpStatus || 500).json({ success: false, error: err.message, code: err.code });
  }
});

// GET staff debts for an employee
router.get('/staff-debts/:employeeId', requireAuth, async (req: any, res) => {
  if (req.employee.role !== 'admin' && Number(req.params.employeeId) !== Number(req.employee.id)) return res.status(403).json({ success: false, error: 'You can only view your own debt.' });
  try {
    // Shortages still owed, from the attendant's variances.
    const variances = await getVarianceStatement(db, Number(req.params.employeeId));
    const debts = variances.rows
      .filter((row) => row.owed > 0)
      .map((row) => ({ shift_id: row.shift_id, date: row.date, balance: row.owed, status: 'outstanding' }));
    res.json({ success: true, data: { debts, total_outstanding: variances.totals.owes } });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT repay staff debt from wage (used when opening/during a shift to clear past debts)
// Phase 3 fix: wrapped in transaction — writes staff_debts + credit_accounts + wage_deductions
// Phase 5: require admin — adjusts financial records
router.put('/:id/repay-debt', requireAdmin, (_req, res) => res.status(410).json({ success: false, error: 'Record repayments under Employees, Variances.' }));

// GET per-shift tank stock summary
router.get('/:id/tank-summary', requireAuth, requireOwnShiftOrAdmin, async (req: any, res) => {
  try {
    const shift = await db('shifts').where({ id: req.params.id }).first();
    if (!shift) return res.status(404).json({ success: false, error: 'Shift not found' });

    if (shift.status === 'closed') {
      // Return stored snapshots
      const snapshots = await db('shift_tank_snapshots')
        .join('tanks', 'shift_tank_snapshots.tank_id', 'tanks.id')
        .where('shift_tank_snapshots.shift_id', req.params.id)
        .select(
          'shift_tank_snapshots.*',
          'tanks.label as tank_label',
          'tanks.fuel_type',
        );
      // Cost of the fuel sold is for administrators (M6).
      if (req.employee?.role !== 'admin') for (const snapshot of snapshots) delete snapshot.cogs;
      return res.json({ success: true, data: { shift_id: shift.id, status: 'closed', tanks: snapshots } });
    }

    // Open shift: live, worked out exactly as the close will record it. (It
    // once took today's book stock, which already holds today's deliveries,
    // and added those deliveries again.)
    const allTanks = await db('tanks').select('id', 'label', 'fuel_type');
    const movement = await shiftTankMovement(
      db,
      Number(shift.id),
      toSqliteDateTime(shift.start_time),
      toSqliteDateTime(new Date().toISOString()),
    );
    const tanks = allTanks.map((t: any) => ({
      tank_id: t.id,
      tank_label: t.label,
      fuel_type: t.fuel_type,
      opening_stock_litres: movement[t.id].opening,
      deliveries_litres: movement[t.id].deliveries,
      sales_litres: movement[t.id].sales,
      closing_stock_litres: movement[t.id].closing,
    }));

    res.json({ success: true, data: { shift_id: shift.id, status: 'open', tanks } });
  } catch (err: any) {
    res.status(err.http || 500).json({ success: false, error: err.message });
  }
});

export default router;
