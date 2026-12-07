import { Router } from 'express';
import db from '../database';
import { getFIFOCostByFuelType } from '../services/stockCalculator';
import { detectDriftSummary } from '../services/driftDetector';
import { getKenyaDate } from '../utils/timezone';
import { getTotalPayrollCashOutflow } from '../services/payrollAccounting';
import { readShiftFinancials, summarizeShiftFinancials } from '../services/shiftFinancials';
import { sumMoney } from '../services/shiftAccountability';
import { getCurrentReceivableTotals } from '../services/receivableReporting';
import { totalOwedByAttendants } from '../services/employeeVariances';
import { decorateShiftStaleness, listStaleOpenShifts } from '../services/shiftOperations';
import { lowStockTanks, tanksWithStockNow } from '../services/tankStock';
import { getInvoiceCustomerMonitor } from '../services/invoiceCustomerMonitor';
import { hasTable } from '../utils/schemaCache';

const router = Router();

router.get('/', async (req: any, res) => {
  try {
    // Attendants see whether a shift is open, who is on and since when. The
    // station's sales, collections, variance and profit are the owner's (M6):
    // during an open shift, today's sales is the shift's expected total.
    if (req.employee?.role !== 'admin') {
      const [open, stale, tanksNow] = await Promise.all([
        db('shifts')
          .join('employees', 'shifts.employee_id', 'employees.id')
          .where('shifts.status', 'open')
          .select('shifts.id', 'shifts.employee_id', 'shifts.shift_date', 'shifts.start_time', 'shifts.status', 'employees.name as employee_name')
          .first(),
        listStaleOpenShifts(db),
        tanksWithStockNow(db),
      ]);
      return res.json({
        success: true,
        data: {
          current_shift: open ? decorateShiftStaleness(open, stale.stale_shift_hours) : null,
          stale_open_shifts: stale,
          // Tanks below their order level (M7): both roles see the warning.
          low_stock: lowStockTanks(tanksNow),
        },
      });
    }

    const today = getKenyaDate();
    const monthStart = today.slice(0, 7) + '-01';

    // ── Today's shifts ──
    const todayShifts = await db('shifts')
      .where('shift_date', today).whereNot('status', 'cancelled');
    const todayFinancials = [...(await readShiftFinancials(db, todayShifts)).values()];
    const todayFinancialSummary = summarizeShiftFinancials(todayFinancials);
    const shiftIds = todayShifts.map((s: any) => s.id);
    // Closed-only subset: COGS (FIFO batch_consumption) is only ever computed at shift
    // close, so any profit/margin figure must be based on closed-shift sales too, or an
    // open shift's uncosted revenue silently overstates profit all day (production
    // readiness audit, Phase 11, 2026-09-08). Live "sales so far today" display fields
    // below intentionally still include the open shift — only profit math is restricted.
    const closedShiftIds = todayShifts.filter((s: any) => s.status === 'closed').map((s: any) => s.id);

    // Today's sales from pump readings
    let todayLitresPetrol = 0;
    let todayLitresDiesel = 0;
    let todaySales = 0;
    let todaySalesClosed = 0;

    if (shiftIds.length > 0) {
      const readings = await db('pump_readings')
        .join('pumps', 'pump_readings.pump_id', 'pumps.id')
        .whereIn('pump_readings.shift_id', shiftIds)
        .select('pump_readings.litres_sold', 'pump_readings.amount_sold', 'pumps.fuel_type', 'pump_readings.shift_id');

      const closedShiftIdSet = new Set(closedShiftIds);
      for (const r of readings) {
        if (r.fuel_type === 'petrol') todayLitresPetrol += Number(r.litres_sold) || 0;
        else todayLitresDiesel += Number(r.litres_sold) || 0;
        todaySales += Number(r.amount_sold) || 0;
        if (closedShiftIdSet.has(r.shift_id)) todaySalesClosed += Number(r.amount_sold) || 0;
      }
    }

    // The owner sees the same current financial sources as shift detail.
    const todayCash = sumMoney(todayFinancials, (view) => view.current.total_cash);
    const todayMpesa = sumMoney(todayFinancials, (view) => view.current.total_mpesa);
    const todayCreditsOnAccount = sumMoney(todayFinancials, (view) => view.current.total_credits);
    const todayInvoiceRetail = sumMoney(todayFinancials, (view) => view.current.total_invoice_consumption);
    const todayCreditReceiptsCash = sumMoney(todayFinancials, (view) => view.current.credit_receipts_cash);
    const todayCreditReceiptsMpesa = sumMoney(todayFinancials, (view) => view.current.credit_receipts_mpesa);
    const todayCreditReceipts = sumMoney(todayFinancials, (view) => view.current.total_credit_receipts);

    // Today's COGS from FIFO batch consumption
    const todayFifoCosts = await getFIFOCostByFuelType(today, today);
    const todayCogs = (todayFifoCosts['petrol'] || 0) + (todayFifoCosts['diesel'] || 0);

    // Cost per litre from FIFO (for margin calculation)
    const avgCosts: Record<string, number> = {};
    if (todayLitresPetrol > 0) avgCosts['petrol'] = (todayFifoCosts['petrol'] || 0) / todayLitresPetrol;
    if (todayLitresDiesel > 0) avgCosts['diesel'] = (todayFifoCosts['diesel'] || 0) / todayLitresDiesel;

    // Earned payroll expense and actual payments keep their posting dates.
    const todayEarningsRow = await db('employee_earnings')
      .whereNull('reversed_at')
      .whereIn('status', ['approved', 'posted'])
      .where({ earning_date: today })
      .sum('gross_amount as total')
      .first();
    const todayWages = Number(todayEarningsRow?.total || 0);
    const todayWagesPaid = await getTotalPayrollCashOutflow(today, today);

    // Today's expenses (shift + general)
    const todayShiftExpenses = sumMoney(todayFinancials, (view) => view.current.total_expenses);
    const geResult = await db('expenses')
      .where('date', today)
      .whereNull('deleted_at')
      .sum('amount as total')
      .first();
    const todayGeneralExpenses = Number((geResult as any)?.total) || 0;
    const todayExpenses = todayShiftExpenses + todayGeneralExpenses;

    const todayInvoiceRevenueRow = await db('invoice_accounting_events')
      .where({ posting_date: today })
      .sum({ total: 'revenue_adjustment' })
      .first();
    const todayInvoicePriceAdjustments = Number((todayInvoiceRevenueRow as any)?.total || 0);
    const todayNetSales = todaySales + todayInvoicePriceAdjustments;
    // Profit/margin use closed-shift-only sales so they line up with COGS's scope —
    // see closedShiftIds comment above. today_net_sales itself stays the live (all-shift)
    // figure for the "sales so far today" display.
    const todayNetSalesClosed = todaySalesClosed + todayInvoicePriceAdjustments;
    const todayGrossProfit = todayNetSalesClosed - todayCogs;
    const todayNetProfit = todayGrossProfit - todayWages - todayExpenses;
    const todayGrossMargin = todayNetSalesClosed > 0 ? (todayGrossProfit / todayNetSalesClosed) * 100 : 0;

    // Today's variance must match shift detail. Shift-linked debt receipts
    // are included inside entered cash/M-Pesa totals, not added on top.
    const countedTodayFinancials = todayFinancials.filter(view => view.current.reconciliation_basis === 'legacy' || view.collection_count_recorded);
    const todayExpectedTotal = sumMoney(countedTodayFinancials, (view) => view.current.expected_shift_total);
    const todayTotalAccounted = sumMoney(countedTodayFinancials, (view) => view.current.total_accounted);
    const todayVariance = sumMoney(countedTodayFinancials, (view) => view.current.variance);

    // ── Month-to-date figures ──
    const mtdShifts = await db('shifts')
      .where('shift_date', '>=', monthStart)
      .where('shift_date', '<=', today).whereNot('status', 'cancelled');
    const mtdFinancials = [...(await readShiftFinancials(db, mtdShifts)).values()];
    const mtdShiftIds = mtdShifts.map((s: any) => s.id);
    const mtdClosedShiftIds = mtdShifts.filter((s: any) => s.status === 'closed').map((s: any) => s.id);

    let mtdSales = 0;
    let mtdLitres = 0;
    let mtdSalesClosed = 0;
    if (mtdShiftIds.length > 0) {
      const mtdResult = await db('pump_readings')
        .whereIn('shift_id', mtdShiftIds)
        .sum('amount_sold as sales')
        .sum('litres_sold as litres')
        .first();
      mtdSales = Number((mtdResult as any)?.sales) || 0;
      mtdLitres = Number((mtdResult as any)?.litres) || 0;
    }
    if (mtdClosedShiftIds.length > 0) {
      const mtdClosedResult = await db('pump_readings')
        .whereIn('shift_id', mtdClosedShiftIds)
        .sum('amount_sold as sales')
        .first();
      mtdSalesClosed = Number((mtdClosedResult as any)?.sales) || 0;
    }

    // MTD payroll expense follows earned dates; cash paid follows payment dates.
    const mtdEarningsRow = await db('employee_earnings')
      .whereNull('reversed_at')
      .whereIn('status', ['approved', 'posted'])
      .whereBetween('earning_date', [monthStart, today])
      .sum('gross_amount as total')
      .first();
    const mtdWages = Number(mtdEarningsRow?.total || 0);
    const mtdWagesPaid = await getTotalPayrollCashOutflow(monthStart, today);

    // MTD expenses
    const mtdShiftExp = sumMoney(mtdFinancials, (view) => view.current.total_expenses);
    const mtdGenExp = await db('expenses')
      .whereNull('deleted_at')
      .where('date', '>=', monthStart)
      .where('date', '<=', today)
      .sum('amount as total')
      .first();
    const mtdExpenses = mtdShiftExp + (Number((mtdGenExp as any)?.total) || 0);

    // MTD COGS from FIFO batch consumption
    const mtdFifoCosts = await getFIFOCostByFuelType(monthStart, today);
    const mtdCogs = (mtdFifoCosts['petrol'] || 0) + (mtdFifoCosts['diesel'] || 0);
    const mtdInvoiceRevenueRow = await db('invoice_accounting_events')
      .whereBetween('posting_date', [monthStart, today])
      .sum({ total: 'revenue_adjustment' })
      .first();
    const mtdInvoicePriceAdjustments = Number((mtdInvoiceRevenueRow as any)?.total || 0);
    const mtdNetSales = mtdSales + mtdInvoicePriceAdjustments;
    // Closed-only basis for profit — see closedShiftIds comment above (today's section).
    const mtdNetSalesClosed = mtdSalesClosed + mtdInvoicePriceAdjustments;
    const mtdNetProfit = mtdNetSalesClosed - mtdCogs - mtdWages - mtdExpenses;

    // ── Supplier payables (AP) ──
    let totalSupplierPayables = 0;
    const hasSupplierInvoices = await hasTable(db, 'supplier_invoices');
    if (hasSupplierInvoices) {
      const apResult = await db('supplier_invoices')
        .whereNull('deleted_at')
        .whereNot('status', 'paid')
        .sum('balance as total')
        .first();
      totalSupplierPayables = Number((apResult as any)?.total || 0);
    }

    // ── Outstanding credits (receivables) ──
    const receivables = await getCurrentReceivableTotals(db);
    const totalOutstandingCredits = receivables.total_receivables;

    // ── Owed by attendants on their variances (unrecovered losses) ──
    const totalOutstandingStaffDebts = await totalOwedByAttendants(db);

    // ── Phase 1B: EPRA compliance ──
    const epraAlerts: any[] = [];
    for (const fuelType of ['petrol', 'diesel']) {
      const latestPrice = await db('fuel_prices')
        .where('fuel_type', fuelType)
        .where('effective_date', '<=', today)
        .orderBy('effective_date', 'desc')
        .orderBy('id', 'desc')
        .first();
      const latestCeiling = await db('fuel_prices')
        .where('fuel_type', fuelType)
        .whereNotNull('epra_max_price')
        .where(function () {
          this.whereNull('epra_effective_date').orWhere('epra_effective_date', '<=', today);
        })
        .orderBy('effective_date', 'desc')
        .orderBy('id', 'desc')
        .first();
      if (latestPrice && latestCeiling && latestCeiling.epra_max_price) {
        const ppl = Number(latestPrice.price_per_litre);
        const max = Number(latestCeiling.epra_max_price);
        let status: 'ok' | 'near_ceiling' | 'over_ceiling' = 'ok';
        if (ppl > max) status = 'over_ceiling';
        else if (ppl >= max * 0.95) status = 'near_ceiling';
        epraAlerts.push({
          fuel_type: fuelType,
          price_per_litre: ppl,
          epra_max_price: max,
          headroom: Math.round((max - ppl) * 100) / 100,
          status,
        });
      }
    }

    // ── Phase 1C: Stock health (cumulative variance % per tank for current month) ──
    const monthKey = today.slice(0, 7);
    const stockHealth: any[] = [];

    // ── Tank stock levels ──
    const tanks = await db('tanks').select('id', 'label', 'fuel_type', 'current_stock_litres', 'capacity_litres');

    for (const tank of tanks) {
      // Reuse the same arithmetic as the tankDips trends endpoint:
      //   (sum |variance| this month) / (sum litres sold this month)
      const dipResult = await db('tank_dips')
        .where('tank_id', tank.id)
        .whereNull('deleted_at')
        .where('dip_date', '>=', monthStart)
        .where('dip_date', '<=', today)
        .select(db.raw('SUM(ABS(variance_litres)) as total'))
        .first();
      const totalVariance = Number((dipResult as any)?.total || 0);

      const salesResult = await db('pump_readings')
        .join('pumps', 'pump_readings.pump_id', 'pumps.id')
        .join('shifts', 'pump_readings.shift_id', 'shifts.id')
        .where('pumps.tank_id', tank.id)
        .where('shifts.shift_date', '>=', monthStart)
        .where('shifts.shift_date', '<=', today)
        .whereNot('shifts.status', 'cancelled')
        .sum('pump_readings.litres_sold as total')
        .first();
      const totalSales = Number((salesResult as any)?.total || 0);
      const pct = totalSales > 0 ? (totalVariance / totalSales) * 100 : 0;
      stockHealth.push({
        tank_id: tank.id,
        tank_label: tank.label,
        fuel_type: tank.fuel_type,
        cumulative_variance_pct: Number(pct.toFixed(4)),
        status: pct > 0.1 ? 'over_threshold' : 'ok',
      });
    }
    const tankStockSummary = tanks.map((t: any) => ({
      id: t.id,
      label: t.label,
      fuel_type: t.fuel_type,
      current_stock: Number(t.current_stock_litres),
      capacity: Number(t.capacity_litres),
      pct_full: Number(t.capacity_litres) > 0
        ? (Number(t.current_stock_litres) / Number(t.capacity_litres)) * 100
        : 0,
      negative_stock: Number(t.current_stock_litres) < 0,
    }));

    // Margin per litre
    const marginPerLitre: Record<string, number> = {};
    if (todayLitresPetrol > 0 && todaySales > 0) {
      // Get petrol revenue per litre from today's readings
      let petrolRev = 0;
      if (shiftIds.length > 0) {
        const pr = await db('pump_readings')
          .join('pumps', 'pump_readings.pump_id', 'pumps.id')
          .whereIn('pump_readings.shift_id', shiftIds)
          .where('pumps.fuel_type', 'petrol')
          .sum('pump_readings.amount_sold as rev')
          .first();
        petrolRev = Number((pr as any)?.rev) || 0;
      }
      marginPerLitre['petrol'] = todayLitresPetrol > 0
        ? (petrolRev / todayLitresPetrol) - (avgCosts['petrol'] || 0) : 0;
    }
    if (todayLitresDiesel > 0 && todaySales > 0) {
      let dieselRev = 0;
      if (shiftIds.length > 0) {
        const dr = await db('pump_readings')
          .join('pumps', 'pump_readings.pump_id', 'pumps.id')
          .whereIn('pump_readings.shift_id', shiftIds)
          .where('pumps.fuel_type', 'diesel')
          .sum('pump_readings.amount_sold as rev')
          .first();
        dieselRev = Number((dr as any)?.rev) || 0;
      }
      marginPerLitre['diesel'] = todayLitresDiesel > 0
        ? (dieselRev / todayLitresDiesel) - (avgCosts['diesel'] || 0) : 0;
    }

    // ── Current open shift ──
    const currentShift = await db('shifts')
      .join('employees', 'shifts.employee_id', 'employees.id')
      .select('shifts.*', 'employees.name as employee_name')
      .where('shifts.status', 'open')
      .first();
    const staleOpenShifts = await listStaleOpenShifts(db);
    const currentShiftWithAge = currentShift
      ? decorateShiftStaleness(currentShift, staleOpenShifts.stale_shift_hours)
      : null;

    // ── Weekly sales (last 7 days) ──
    // Phase 2/8 fix: use Kenya date arithmetic (was UTC — wrong after 9 PM EAT)
    const weeklySales = [];
    const todayMs = new Date(today + 'T00:00:00+03:00').getTime();
    for (let i = 6; i >= 0; i--) {
      const dateStr = new Date(todayMs - i * 86400000).toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });
      const dayShifts = await db('shifts')
        .where('shift_date', dateStr)
        .whereNot('status', 'cancelled')
        .select('id');
      const dayShiftIds = dayShifts.map((s: any) => s.id);

      let amount = 0;
      if (dayShiftIds.length > 0) {
        const result = await db('pump_readings')
          .whereIn('shift_id', dayShiftIds)
          .sum('amount_sold as total')
          .first();
        amount = Number((result as any)?.total) || 0;
      }
      weeklySales.push({ date: dateStr, amount });
    }

    // Phase 11: embed drift summary so the dashboard can flag Category C
    // cache drift the moment it appears. If this query ever becomes slow,
    // move it behind a ?include=drift flag.
    let driftSummary: { ok: boolean; dip_drift_count: number; account_drift_count: number; stored_balance_drift_count: number; checked_at: string };
    try {
      driftSummary = await detectDriftSummary();
    } catch (e: any) {
      console.error('[dashboard:drift] ERROR', e.message);
      driftSummary = { ok: true, dip_drift_count: 0, account_drift_count: 0, stored_balance_drift_count: 0, checked_at: new Date().toISOString() };
    }

    const fullData = {
      financial_view: 'current',
      // Today
      today_sales: todaySales,
      today_net_sales: todayNetSales,
      today_invoice_price_adjustments: todayInvoicePriceAdjustments,
      today_litres_petrol: todayLitresPetrol,
      today_litres_diesel: todayLitresDiesel,
      today_variance: todayVariance,
      today_expected_total: todayExpectedTotal,
      today_accounted: todayTotalAccounted,
      today_cogs: todayCogs,
      today_gross_profit: todayGrossProfit,
      today_gross_margin: todayGrossMargin,
      today_net_profit: todayNetProfit,
      today_expenses: todayExpenses,
      today_wages: todayWages,
      today_wages_paid: todayWagesPaid,
      today_collections: {
        ...todayFinancialSummary,
        cash: todayFinancialSummary.total_cash,
        mpesa: todayFinancialSummary.total_mpesa,
        credits: todayCreditsOnAccount,
        invoice_retail: todayInvoiceRetail,
        credit_receipts: todayCreditReceipts,
        credit_receipts_cash: todayCreditReceiptsCash,
        credit_receipts_mpesa: todayCreditReceiptsMpesa,
        expected_cash: todayFinancialSummary.has_balance_shifts ? null : todayCash,
        expected_mpesa: todayFinancialSummary.has_balance_shifts ? null : todayMpesa,
        expected_total_received: todayCash + todayMpesa,
      },
      // Month-to-date
      mtd_sales: mtdSales,
      mtd_net_sales: mtdNetSales,
      mtd_invoice_price_adjustments: mtdInvoicePriceAdjustments,
      mtd_litres: mtdLitres,
      mtd_expenses: mtdExpenses,
      mtd_wages: mtdWages,
      mtd_wages_paid: mtdWagesPaid,
      mtd_net_profit: mtdNetProfit,
      // Business health
      total_outstanding_credits: totalOutstandingCredits,
      total_outstanding_money_credits: receivables.money_receivables,
      total_outstanding_invoice_receivables: receivables.invoice_receivables,
      total_outstanding_staff_debts: totalOutstandingStaffDebts,
      tank_stock_summary: tankStockSummary,
      margin_per_litre: marginPerLitre,
      // Supplier payables (AP)
      total_supplier_payables: totalSupplierPayables,
      // Phase 1 quick wins
      epra_alerts: epraAlerts,
      stock_health: stockHealth,
      low_stock: lowStockTanks(await tanksWithStockNow(db)),
      // Existing
      current_shift: currentShiftWithAge,
      stale_open_shifts: staleOpenShifts,
      weekly_sales: weeklySales,
      // Phase 11: reconciliation health
      drift_check: driftSummary,
      // Invoice customers to act on: fuel waiting too long to be invoiced, or
      // invoices past their due date (services/invoiceCustomerMonitor.ts).
      invoice_alerts: ((await getInvoiceCustomerMonitor(db, { recentLimit: 1 })).customers as any[])
        .filter((c) => c.not_invoiced_late || c.overdue_amount > 0)
        .map((c) => ({
          account_id: c.id,
          name: c.name,
          not_invoiced_late: c.not_invoiced_late,
          not_invoiced_since: c.first_unbilled_date,
          not_invoiced_amount: c.unbilled_retail_amount,
          overdue_amount: c.overdue_amount,
          days_past_due: c.days_past_due,
        })),
    };

    res.json({ success: true, data: fullData });
  } catch (err: any) {
    console.error('[dashboard:get] ERROR', err.message, err.stack);
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
