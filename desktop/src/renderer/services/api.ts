import axios from 'axios';
import { notify, doneMessageFor, errorText } from '../../../../shared/ui/Notify';
import { installRequestGuard } from '../../../../shared/ui/requestGuard';

const baseURL = import.meta.env.VITE_API_URL ||
  localStorage.getItem('nexgen_api_url') ||
  'http://localhost:3001/api';
export const apiBaseURL = baseURL;
const desktopKey = import.meta.env.VITE_DESKTOP_KEY ||
  (!import.meta.env.PROD ? 'nexgen-desktop-2026' : '');

const api = axios.create({
  baseURL,
  timeout: 30000,
  headers: desktopKey ? { 'x-desktop-key': desktopKey } : undefined,
});

// One press = one record, on every form (shared/ui/requestGuard.ts).
installRequestGuard(api, axios.getAdapter(api.defaults.adapter));

// Messages (shared/ui/Notify): "done" after saves that matter; an error when
// NexGen cannot be reached or the server fails. Form errors stay on the form.
api.interceptors.response.use(
  (response) => {
    const done = doneMessageFor(response.config.method, response.config.url);
    if (done) notify('success', done);
    return response;
  },
  (error) => {
    if (!error?.response || error.response.status >= 500) notify('error', errorText(error));
    return Promise.reject(error);
  },
);

export function createOperationKey(prefix: string) {
  const random = globalThis.crypto?.randomUUID?.()
    || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}:${random}`;
}

function operationConfig(key?: string) {
  return key ? { headers: { 'Idempotency-Key': key } } : undefined;
}

// ============ Employees ============
export const getEmployees = () => api.get('/employees');
export const getActiveEmployees = () => api.get('/employees/active');
export const getEmployee = (id: number) => api.get(`/employees/${id}`);
export const createEmployee = (data: any) => api.post('/employees', data);
export const updateEmployee = (id: number, data: any) => api.put(`/employees/${id}`, data);
export const deleteEmployee = (id: number) => api.delete(`/employees/${id}`);
export const getCompensationPlans = (id: number) => api.get(`/employees/${id}/compensation-plans`);
export const createCompensationPlan = (id: number, data: any) =>
  api.post(`/employees/${id}/compensation-plans`, data);

// ============ Payroll ============
export const getPayrollRuns = (params?: any) => api.get('/payroll/runs', { params });
export const getPayrollRun = (id: number) => api.get(`/payroll/runs/${id}`);
export const previewPayrollRun = (params: any) => api.get('/payroll/runs/preview', { params });
export const calculatePayrollRun = (data: any) => api.post('/payroll/runs/calculate', data);
export const addPayrollDeduction = (runId: number, lineId: number, data: any, operationKey?: string) =>
  financialPost(`/payroll/runs/${runId}/lines/${lineId}/deductions`, data, operationKey);
export const deletePayrollDeduction = (runId: number, deductionId: number) =>
  api.delete(`/payroll/runs/${runId}/deductions/${deductionId}`);
export const approvePayrollRun = (id: number) => api.post(`/payroll/runs/${id}/approve`);
export const addPayrollPayment = (lineId: number, data: any, operationKey?: string) =>
  financialPost(`/payroll/lines/${lineId}/payments`, data, operationKey);
export const reversePayrollPayment = (id: number, reason: string) =>
  financialPost(`/payroll/payments/${id}/reverse`, { reason });
export const voidPayrollRun = (id: number, reason: string) =>
  api.post(`/payroll/runs/${id}/void`, { reason });

// ============ Pumps ============
export const getPumps = () => api.get('/pumps');
export const getActivePumps = () => api.get('/pumps/active');
export const createPump = (data: any) => api.post('/pumps', data);
export const updatePump = (id: number, data: any) => api.put(`/pumps/${id}`, data);
export const deletePump = (id: number) => api.delete(`/pumps/${id}`);

// ============ Tanks ============
export const getTanks = () => api.get('/tanks');
export const getTank = (id: number) => api.get(`/tanks/${id}`);
export const createTank = (data: any) => api.post('/tanks', data);
export const updateTank = (id: number, data: any) => api.put(`/tanks/${id}`, data);
export const deleteTank = (id: number) => api.delete(`/tanks/${id}`);
export const getTankStockSummary = (id: number) => api.get(`/tanks/${id}/stock-summary`);
export const getTankAdjustments = (tankId: number) => api.get(`/tanks/${tankId}/adjustments`);
export const createTankAdjustment = (tankId: number, data: any) => api.post(`/tanks/${tankId}/adjustments`, data);

// ============ Shifts ============
export const getShifts = (params?: any) => api.get('/shifts', { params });
export const exportShifts = (params?: any) => api.get('/shifts/export.csv', { params, responseType: 'blob' });
export const getCurrentShift = () => api.get('/shifts/current');
export const getShift = (id: number) => api.get(`/shifts/${id}`);
export const getShiftNeighbors = (id: number, params?: any) => api.get(`/shifts/${id}/neighbors`, { params });
export const openShift = (data: { employee_id: number; compensation_plan_id: number; opening_cash_amount: number; opening_mpesa_amount: number; opening_note?: string; shift_date?: string }) => api.post('/shifts', data);
export const updateReadings = (shiftId: number, readings: any[], confirm_anomaly?: boolean, confirm_large_sale?: boolean, expected_revision?: number) =>
  api.put(`/shifts/${shiftId}/readings`, {
    readings,
    ...(confirm_anomaly ? { confirm_anomaly: true } : {}),
    ...(confirm_large_sale ? { confirm_large_sale: true } : {}),
    ...(expected_revision !== undefined ? { expected_revision } : {}),
  });
export const setOpeningReadings = (shiftId: number, readings: any[]) =>
  api.put(`/shifts/${shiftId}/opening-readings`, { readings });
export const updateCollections = (shiftId: number, data: any) =>
  api.put(`/shifts/${shiftId}/collections`, data);
export const addShiftExpense = (shiftId: number, data: any, operationKey?: string) =>
  api.post(`/shifts/${shiftId}/expenses`, data, operationConfig(operationKey));
export const deleteShiftExpense = (shiftId: number, expenseId: number) =>
  api.delete(`/shifts/${shiftId}/expenses/${expenseId}`);
export const closeShift = (shiftId: number, data: {
  notes?: string;
  deduct_amount?: number | null;
  recovery_decision?: any;
  wage_paid: number;
  reconciliation_basis: 'legacy' | 'balances_v1';
  expected_funds_revision: number;
  reconciliation: { readings_reviewed: true; collections_reviewed: true; entries_reviewed: true };
}) => api.put(`/shifts/${shiftId}/close`, data);
export const previewShiftCancellation = (shiftId: number) =>
  api.get(`/shifts/${shiftId}/cancellation-preview`);
export const cancelShift = (shiftId: number, reason: string) =>
  api.post(`/shifts/${shiftId}/cancel`, { reason });
export const updateShiftReview = (shiftId: number, data: { review_status: 'reviewed' | 'flagged'; notes?: string }) =>
  api.put(`/shifts/${shiftId}/review`, data);
export const addShiftCredit = (shiftId: number, data: any, operationKey?: string) =>
  api.post(`/shifts/${shiftId}/credits`, data, operationConfig(operationKey));
export const deleteShiftCredit = (shiftId: number, creditId: number) =>
  api.delete(`/shifts/${shiftId}/credits/${creditId}`);
export const updateWageDeduction = (shiftId: number, data: any) =>
  api.put(`/shifts/${shiftId}/wage-deduction`, data);
export const deleteWageDeduction = (shiftId: number) =>
  api.delete(`/shifts/${shiftId}/wage-deduction`);
export const getStaffDebts = (employeeId: number) =>
  api.get(`/shifts/staff-debts/${employeeId}`);
export const repayDebt = (shiftId: number, amount: number) =>
  api.put(`/shifts/${shiftId}/repay-debt`, { amount });
export const addShiftCreditReceipt = (shiftId: number, data: { account_id: number; amount: number; payment_method?: string; notes?: string; reference?: string }, operationKey?: string) =>
  api.post(`/shifts/${shiftId}/credit-receipts`, data, operationConfig(operationKey));
// Admin-only, open shift only. The payment is reversed (kept on record), not
// deleted: the customer owes it again and it leaves the drawer total.
export const reverseShiftCreditReceipt = (shiftId: number, paymentId: number) =>
  api.post(`/shifts/${shiftId}/credit-receipts/${paymentId}/reverse`);
export const addInvoiceConsumption = (shiftId: number, data: { account_id: number; pump_id?: number | null; tank_id?: number | null; fuel_type: 'petrol' | 'diesel'; litres: number }, operationKey?: string) =>
  api.post(`/shifts/${shiftId}/invoice-consumption`, data, operationConfig(operationKey));
export const updateInvoiceConsumption = (shiftId: number, entryId: number, data: { litres?: number; pump_id?: number | null; tank_id?: number | null }) =>
  api.put(`/shifts/${shiftId}/invoice-consumption/${entryId}`, data);
export const deleteInvoiceConsumption = (shiftId: number, entryId: number) =>
  api.delete(`/shifts/${shiftId}/invoice-consumption/${entryId}`);
// Closed-shift corrections posted before closed shifts became unchangeable (history).
export const getShiftCorrections = (params?: { from?: string; to?: string }) =>
  api.get('/shifts/corrections', { params });

// ============ Fuel Prices ============
export const getFuelPrices = () => api.get('/fuel-prices');
export const getCurrentPrices = () => api.get('/fuel-prices/current');
export const createFuelPrice = (data: any) => api.post('/fuel-prices', data);
export const deleteFuelPrice = (id: number) => api.delete(`/fuel-prices/${id}`);
export const updateFuelPrice = (fuelType: string, data: any) => api.put(`/fuel-prices/${fuelType}`, data);

// ============ Expenses ============
export const getExpenses = (params?: any) => api.get('/expenses', { params });
export const createExpense = (data: any) => api.post('/expenses', data);
export const updateExpense = (id: number, data: any) => api.put(`/expenses/${id}`, data);
export const deleteExpense = (id: number) => api.delete(`/expenses/${id}`);
export const getExpenseCategories = () => api.get('/expenses/categories');
export const getExpenseSummary = (params?: any) => api.get('/expenses/summary', { params });

// ============ Credit Accounts ============
export const getCreditAccounts = (params?: any) => api.get('/credit-accounts', { params });
export const getCreditAccount = (id: number) => api.get(`/credit-accounts/${id}`);
export const createCreditAccount = (data: any) => api.post('/credit-accounts', data);
export const updateCreditAccount = (id: number, data: any) => api.put(`/credit-accounts/${id}`, data);
export const deleteCreditAccount = (id: number) => api.delete(`/credit-accounts/${id}`);
export const getCreditAccountStatement = (id: number) => api.get(`/credit-accounts/${id}/statement`);
export const addAccountPayment = (accountId: number, data: any) =>
  api.post(`/credit-accounts/${accountId}/payments`, data);

// ============ Customer Invoices (invoice-mode AR) ============
export const getCustomerInvoices = (params?: { account_id?: number; status?: string; from?: string; to?: string }) =>
  api.get('/customer-invoices', { params });
export const getInvoiceCustomerMonitor = (params?: { recent_limit?: number }) =>
  api.get('/customer-invoices/customers/monitor', { params });
export const getInvoiceCustomerConsumption = (
  accountId: number,
  params?: {
    from?: string;
    to?: string;
    fuel_type?: string;
    status?: string;
    shift_id?: number;
    page?: number;
    page_size?: number;
  },
) => api.get(`/customer-invoices/customers/${accountId}/consumption`, { params });
export const getCustomerInvoice = (id: number) => api.get(`/customer-invoices/${id}`);
export const previewCustomerInvoice = (params: { account_id: number; to: string }) =>
  api.get('/customer-invoices/preview/scan', { params });
export const createCustomerInvoiceDraft = (data: {
  account_id: number;
  to_date: string;
  notes?: string;
}) => api.post('/customer-invoices', data);
export const getInvoiceStatement = (accountId: number, from?: string) =>
  api.get(`/customer-invoices/customers/${accountId}/statement`, { params: from ? { from } : {}, responseType: 'blob' });
export const issueCustomerInvoice = (id: number) => api.post(`/customer-invoices/${id}/issue`);
export const refreshCustomerInvoiceDraft = (id: number) => api.post(`/customer-invoices/${id}/refresh`);
export const voidCustomerInvoice = (id: number, data: { reason: string }) => api.post(`/customer-invoices/${id}/void`, data);
export const deleteCustomerInvoiceDraft = (id: number) => api.delete(`/customer-invoices/${id}`);
export const createCustomerInvoiceAdjustment = (id: number, data: any, operationKey?: string) =>
  api.post(`/customer-invoices/${id}/adjustments`, data, operationConfig(operationKey));
export const reverseCustomerInvoiceAdjustment = (noteId: number, data: Record<string, unknown>) =>
  api.post(`/customer-invoices/adjustments/${noteId}/reverse`, data);
// A separate monetary debit-note bill for a customer with no invoice to correct.
export const createStandaloneDebitNote = (data: Record<string, unknown>, operationKey?: string) =>
  api.post('/customer-invoices/debit-notes', data, operationConfig(operationKey));
export const getInvoiceAccountingEvents = (params?: any) =>
  api.get('/customer-invoices/accounting-events', { params });

// ─── Customer Invoice Payments (Phase 3D) ───
export const getInvoicePayments = (params?: { account_id?: number; from?: string; to?: string }) =>
  api.get('/customer-invoices/payments', { params });
export const createInvoicePayment = (data: {
  account_id: number;
  amount: number;
  payment_method?: string;
  received_into?: string;
  payment_date?: string;
  reference?: string;
  notes?: string;
}) => api.post('/customer-invoices/payments', data);
export const reverseInvoicePayment = (paymentId: number, data: { reason: string; reversal_date?: string }) =>
  api.post(`/customer-invoices/payments/${paymentId}/reverse`, data);

// ============ Fuel Deliveries ============
export const getFuelDeliveries = (params?: any) => api.get('/fuel-deliveries', { params });
export const createFuelDelivery = (data: any) => api.post('/fuel-deliveries', data);
export const updateFuelDelivery = (id: number, data: any) => api.put(`/fuel-deliveries/${id}`, data);
export const deleteFuelDelivery = (id: number) => api.delete(`/fuel-deliveries/${id}`);
export const uploadFuelDeliveryInvoiceDocument = (id: number, data: any) =>
  api.post(`/fuel-deliveries/${id}/invoice-document`, data);
export const getFuelDeliveryInvoiceDocument = (id: number) =>
  api.get(`/fuel-deliveries/${id}/invoice-document`, { responseType: 'blob' });

// ============ Tank Dips ============
export const getTankDips = (params?: any) => api.get('/tank-dips', { params });
export const createTankDip = (data: any) => api.post('/tank-dips', data);
export const updateTankDip = (id: number, data: any) => api.put(`/tank-dips/${id}`, data);
export const deleteTankDip = (id: number) => api.delete(`/tank-dips/${id}`);

// ============ Dashboard ============
export const getDashboard = () => api.get('/dashboard');

// ============ Operations ============
export const getOperationalSettings = () => api.get('/operations/settings');
export const updateOperationalSettings = (data: { stale_shift_hours: number }) => api.put('/operations/settings', data);
export const runOperationalIntegrity = () => api.get('/operations/integrity');
export const getStaleShifts = () => api.get('/operations/stale-shifts');
export const backupDatabase = () => api.post('/health/backup');

// ============ Reports ============
export const getDailyReport = (date?: string) => api.get('/reports/daily', { params: { date } });
export const getMonthlyReport = (month?: string) => api.get('/reports/monthly', { params: { month } });
export const getStockReconciliation = (date?: string) => api.get('/reports/stock-reconciliation', { params: { date } });
export const getStockReconciliationByShift = (date?: string) => api.get('/reports/stock-reconciliation-by-shift', { params: { date } });
export const getDebtorAging = () => api.get('/reports/debtor-aging');
export const getCashFlow = (params?: { from?: string; to?: string }) => api.get('/reports/cash-flow', { params });
export const exportMonthlyReport = (month: string) => api.get('/reports/monthly/export.csv', { params: { month }, responseType: 'blob' });
export const exportStockReconciliation = (month: string) => api.get('/reports/stock-reconciliation/export.csv', { params: { month }, responseType: 'blob' });

// ============ Tank Dip Trends ============
export const getTankDipTrends = (months?: number) => api.get('/tank-dips/trends', { params: { months } });

// ============ Suppliers ============
export const getSuppliers = () => api.get('/suppliers');
export const getSupplier = (id: number) => api.get(`/suppliers/${id}`);
export const createSupplier = (data: any) => api.post('/suppliers', data);
export const updateSupplier = (id: number, data: any) => api.put(`/suppliers/${id}`, data);
export const deleteSupplier = (id: number) => api.delete(`/suppliers/${id}`);

// ============ Supplier Invoices ============
export const getSupplierInvoices = (params?: any) => api.get('/supplier-invoices', { params });
export const getSupplierInvoice = (id: number) => api.get(`/supplier-invoices/${id}`);
export const createSupplierInvoice = (data: any) => api.post('/supplier-invoices', data);

// ============ Supplier Payments ============
export const getSupplierPayments = (params?: any) => api.get('/supplier-payments', { params });
export const createSupplierPayment = (data: any) => api.post('/supplier-payments', data);
export const deleteSupplierPayment = (id: number) => api.delete(`/supplier-payments/${id}`);

// ============ Tank Accountability ============
export const getShiftTankSummary = (shiftId: number) => api.get(`/shifts/${shiftId}/tank-summary`);
export const getTankLedger = (tankId: number, params?: any) => api.get(`/tanks/${tankId}/ledger`, { params });

export default api;

// Retain the same operation key across uncertain retries of the same financial form.
const financialKeys = new Map<string, string>();
function financialConfig(path: string, data: any, suppliedKey?: string) {
  const fingerprint = path + JSON.stringify(data);
  if (!financialKeys.has(fingerprint)) financialKeys.set(fingerprint, createOperationKey('payroll'));
  return { headers: { 'Idempotency-Key': suppliedKey || financialKeys.get(fingerprint)! } };
}
function financialPost(path: string, data: any, key?: string) { return api.post(path, data, financialConfig(path, data, key)); }
export const getMyPay = () => api.get('/payroll/me');
export const getEmployeePay = (id: number) => api.get(`/payroll/employees/${id}`);
export const recordDebtReceipt = (id: number, data: any, key: string) => financialPost(`/payroll/employees/${id}/receipts`, data, key);
export const reverseDebtReceipt = (id: number, reason: string) => financialPost(`/payroll/receipts/${id}/reverse`, { reason });
// Employee shortages (Employees, Shortages): statement and payments.
export const getEmployeeVariances = (id: number) => api.get(`/payroll/employees/${id}/variances`);
// Balance moves: fixing a closed-shift mistake between customers, employees and the station.
export const balanceMoveApi = {
  parties: () => api.get('/balance-moves/parties'),
  post: (data: Record<string, unknown>, key: string) => financialPost('/balance-moves', data, key),
};
export const getBalanceMoves = (params?: Record<string, unknown>) => api.get('/balance-moves', { params });
// Corrections: the one way to fix a mistake in a closed record (docs/CORRECTIONS.md).
export const getCorrections = (params?: Record<string, unknown>) => api.get('/corrections', { params });
export const getCorrection = (id: number) => api.get(`/corrections/${id}`);
export const correctionApi = {
  preview: (body: Record<string, unknown>) => api.post('/corrections/preview', body),
  post: (body: Record<string, unknown>) => financialPost('/corrections', body),
  undo: (id: number, body: Record<string, unknown>) => financialPost(`/corrections/${id}/undo`, body),
  reasons: () => api.get('/corrections/reasons'),
  customers: async (billing: 'invoice' | 'money') => ((await api.get('/credit-accounts', { params: { type: 'customer' } })).data.data || [])
    .filter((a: any) => (a.billing_mode || 'money') === billing)
    .map((a: any) => ({ id: Number(a.id), name: String(a.name) })),
  categories: async () => ((await api.get('/expenses/categories')).data.data || []) as string[],
};
export const varianceActions = { repay: recordDebtReceipt, reverseRepayment: reverseDebtReceipt, move: balanceMoveApi };
// Money owed back to an employee after a closed-shift correction.
// Paying a customer back credit they hold on account after a correction.
export const refundCustomerCredit = (id: number, data: Record<string, unknown>) => financialPost(`/credit-accounts/${id}/refunds`, data);

// ============ Approvals ============
// This terminal has no signed-in person, so a decision that needs an approver
// names an administrator and confirms with their PIN (shared/ui/ApproverConfirm).
// A module constant, so the approver list isn't refetched on every render.
export const getApprovers = () => api.get('/auth/approvers');
export const verifyApproverPin = (body: Record<string, unknown>) => api.post('/auth/verify-pin', body);
export const desktopApproval = { listApprovers: getApprovers, verifyPin: verifyApproverPin };

export const createPayrollSupplement = (id: number) => api.post(`/payroll/runs/${id}/supplement`);

// ============ Station profile and documents (M8) ============
export const getStationProfile = () => api.get('/station-profile');
export const updateStationProfile = (data: Record<string, string | null>) => api.put('/station-profile', data);
export const uploadStationLogo = (dataBase64: string) => api.put('/station-profile/logo', { data_base64: dataBase64 });
export const clearStationLogo = () => api.delete('/station-profile/logo');
// Public picture: usable directly in an <img>.
export const stationLogoUrl = (version: string | number = '') => `${baseURL}/station-profile/logo${version ? `?v=${version}` : ''}`;
export const getInvoiceDocument = (id: number) => api.get(`/customer-invoices/${id}/document`, { responseType: 'blob' });
export const getCreditNoteDocument = (noteId: number) => api.get(`/customer-invoices/adjustments/${noteId}/document`, { responseType: 'blob' });
// Adds the M-Pesa or bank code to an older payment recorded without one.
export const addPaymentCode = (data: { kind: string; id: number; reference: string }) => api.post('/payment-codes', data);
