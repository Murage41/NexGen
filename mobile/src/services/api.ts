import axios from 'axios';
import { notify, doneMessageFor, errorText } from '../../../shared/ui/Notify';
import { installRequestGuard } from '../../../shared/ui/requestGuard';

// When running under Vite dev server (5173/5174), call the local backend on :3001.
// Otherwise (served from backend directly, or via ngrok) use same origin.
const isViteDev = window.location.port === '5173' || window.location.port === '5174';
const baseURL = isViteDev
  ? import.meta.env.VITE_API_URL || `${window.location.protocol}//${window.location.hostname}:3001/api`
  : `${window.location.origin}/api`;

const api = axios.create({
  baseURL,
  timeout: 30000,
  headers: {
    'ngrok-skip-browser-warning': 'true',
  },
});

// One press = one record, on every form (shared/ui/requestGuard.ts).
installRequestGuard(api, axios.getAdapter(api.defaults.adapter));

export function createOperationKey(prefix: string) {
  const random = globalThis.crypto?.randomUUID?.()
    || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}:${random}`;
}

function operationConfig(key?: string) {
  return key ? { headers: { 'Idempotency-Key': key } } : undefined;
}

// NexGen's API never answers with a web page; one means the link answered instead.
function isLinkPage(response: any): boolean {
  return !!response && String(response.headers?.['content-type'] || '').includes('text/html');
}

// Tells the "Can't reach the station" banner whether the station answered.
function stationAnswered(answered: boolean) {
  window.dispatchEvent(new Event(answered ? 'nexgen:station-reachable' : 'nexgen:station-unreachable'));
}

// Attach session token to every request
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('nexgen_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Messages (shared/ui/Notify): "done" after saves that matter; an error when
// NexGen cannot be reached or the server fails. Form errors stay on the form.
api.interceptors.response.use(
  (response) => {
    if (isLinkPage(response)) {
      // A web page from the link (a tunnel warning or error page), not NexGen's reply.
      stationAnswered(false);
      notify('error', errorText({}));
      return Promise.reject(Object.assign(new Error('No connection to NexGen'), { config: response.config }));
    }
    stationAnswered(true);
    const done = doneMessageFor(response.config.method, response.config.url);
    if (done) notify('success', done);
    return response;
  },
  (error) => {
    const status = error?.response?.status;
    // No answer, or a web page from the link instead of NexGen's reply: the station is out of reach.
    const linkPage = isLinkPage(error?.response);
    stationAnswered(!!error?.response && !linkPage);
    if (!error?.response || status >= 500) notify('error', errorText(error));
    else if (linkPage) notify('error', errorText({}));
    const url = String(error?.config?.url || '');
    if (status === 401 && !url.includes('/auth/login')) {
      localStorage.removeItem('nexgen_token');
      localStorage.removeItem('nexgen_user');
      localStorage.removeItem('nexgen_session_expires_at');
      window.dispatchEvent(new Event('nexgen:session-expired'));
    }
    return Promise.reject(error);
  },
);

// Auth
export const getAuthEmployees = () => api.get('/auth/employees');
// A phone that has signed in to an employee's account keeps a device token for
// that employee (one per employee, so a shared phone works for each of them).
// It never replaces the PIN. It gives this phone its own allowance of wrong
// PINs, separate from the stricter one shared by every unknown device, so a
// stranger guessing an employee's PIN cannot lock them out of their own phone.
// Kept on sign-out on purpose: it identifies the phone, not the session.
const DEVICE_TOKENS_KEY = 'nexgen_device_tokens';

function readDeviceTokens(): Record<string, string> {
  try {
    const stored = JSON.parse(localStorage.getItem(DEVICE_TOKENS_KEY) || '{}');
    return stored && typeof stored === 'object' ? stored : {};
  } catch {
    return {};
  }
}

function rememberDeviceToken(employeeId: number, token: unknown) {
  if (typeof token !== 'string' || !token) return;
  try {
    localStorage.setItem(DEVICE_TOKENS_KEY, JSON.stringify({ ...readDeviceTokens(), [employeeId]: token }));
  } catch {
    // Storage unavailable (private mode): sign-in still works, just untrusted.
  }
}

export const login = async (employee_id: number, pin: string) => {
  const response = await api.post('/auth/login', {
    employee_id,
    pin,
    device_token: readDeviceTokens()[employee_id],
  });
  rememberDeviceToken(employee_id, response.data?.device_token);
  return response;
};

// Dashboard
export const getDashboard = () => api.get('/dashboard');

// Shifts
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
export const updateCollections = (shiftId: number, data: any) => api.put(`/shifts/${shiftId}/collections`, data);
export const addShiftExpense = (shiftId: number, data: any, operationKey?: string) => api.post(`/shifts/${shiftId}/expenses`, data, operationConfig(operationKey));
export const deleteShiftExpense = (shiftId: number, expenseId: number) => api.delete(`/shifts/${shiftId}/expenses/${expenseId}`);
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
export const addShiftCredit = (shiftId: number, data: any, operationKey?: string) => api.post(`/shifts/${shiftId}/credits`, data, operationConfig(operationKey));
export const deleteShiftCredit = (shiftId: number, creditId: number) => api.delete(`/shifts/${shiftId}/credits/${creditId}`);
export const updateWageDeduction = (shiftId: number, data: any) => api.put(`/shifts/${shiftId}/wage-deduction`, data);
export const deleteWageDeduction = (shiftId: number) => api.delete(`/shifts/${shiftId}/wage-deduction`);
export const setOpeningReadings = (shiftId: number, readings: any[]) => api.put(`/shifts/${shiftId}/opening-readings`, { readings });
export const getStaffDebts = (employeeId: number) => api.get(`/shifts/staff-debts/${employeeId}`);
export const repayDebt = (shiftId: number, amount: number) => api.put(`/shifts/${shiftId}/repay-debt`, { amount });
export const addShiftCreditReceipt = (shiftId: number, data: { account_id: number; amount: number; payment_method?: string; notes?: string; reference?: string }, operationKey?: string) =>
  api.post(`/shifts/${shiftId}/credit-receipts`, data, operationConfig(operationKey));
// Admin-only, open shift only. The payment is reversed (kept on record), not
// deleted: the customer owes it again and it leaves the drawer total.
export const reverseShiftCreditReceipt = (shiftId: number, paymentId: number) =>
  api.post(`/shifts/${shiftId}/credit-receipts/${paymentId}/reverse`);
export const addInvoiceConsumption = (shiftId: number, data: { account_id: number; fuel_type: 'petrol' | 'diesel'; litres?: number; amount?: number }, operationKey?: string) =>
  api.post(`/shifts/${shiftId}/invoice-consumption`, data, operationConfig(operationKey));
export const updateInvoiceConsumption = (shiftId: number, entryId: number, data: { litres?: number; pump_id?: number | null; tank_id?: number | null }) =>
  api.put(`/shifts/${shiftId}/invoice-consumption/${entryId}`, data);
export const deleteInvoiceConsumption = (shiftId: number, entryId: number) =>
  api.delete(`/shifts/${shiftId}/invoice-consumption/${entryId}`);

// Employees
export const getEmployees = () => api.get('/employees');
export const getActiveEmployees = () => api.get('/employees/active');
export const createEmployee = (data: any) => api.post('/employees', data);
export const updateEmployee = (id: number, data: any) => api.put(`/employees/${id}`, data);
export const deleteEmployee = (id: number) => api.delete(`/employees/${id}`);
export const getCompensationPlans = (id: number) => api.get(`/employees/${id}/compensation-plans`);
export const createCompensationPlan = (id: number, data: any) =>
  api.post(`/employees/${id}/compensation-plans`, data);

// Payroll
export const getPayrollRuns = (params?: any) => api.get('/payroll/runs', { params });
export const getPayrollRun = (id: number) => api.get(`/payroll/runs/${id}`);
export const previewPayrollRun = (params: any) => api.get('/payroll/runs/preview', { params });
export const calculatePayrollRun = (data: any) => api.post('/payroll/runs/calculate', data);
export const approvePayrollRun = (id: number) => api.post(`/payroll/runs/${id}/approve`);
export const addPayrollPayment = (lineId: number, data: any, operationKey?: string) =>
  financialPost(`/payroll/lines/${lineId}/payments`, data, operationKey);

// Pumps
export const getPumps = () => api.get('/pumps');
export const getActivePumps = () => api.get('/pumps/active');
export const createPump = (data: any) => api.post('/pumps', data);
export const updatePump = (id: number, data: any) => api.put(`/pumps/${id}`, data);
export const deletePump = (id: number) => api.delete(`/pumps/${id}`);

// Tanks
export const getTanks = () => api.get('/tanks');
export const getTank = (id: number) => api.get(`/tanks/${id}`);
export const createTank = (data: any) => api.post('/tanks', data);
export const updateTank = (id: number, data: any) => api.put(`/tanks/${id}`, data);
export const deleteTank = (id: number) => api.delete(`/tanks/${id}`);
export const getTankStockSummary = (id: number) => api.get(`/tanks/${id}/stock-summary`);
export const getTankAdjustments = (tankId: number) => api.get(`/tanks/${tankId}/adjustments`);
export const createTankAdjustment = (tankId: number, data: any) => api.post(`/tanks/${tankId}/adjustments`, data);

// Tank Dips
export const getTankDips = (params?: { tank_id?: number; date?: string }) => api.get('/tank-dips', { params });
export const createTankDip = (data: { tank_id: number; measured_litres: number; dip_date?: string }) =>
  api.post('/tank-dips', data);
export const updateTankDip = (id: number, data: { measured_litres?: number; dip_date?: string }) =>
  api.put(`/tank-dips/${id}`, data);
export const deleteTankDip = (id: number) => api.delete(`/tank-dips/${id}`);

// Fuel Deliveries
export const getFuelDeliveries = (params?: { from?: string; to?: string; tank_id?: number }) =>
  api.get('/fuel-deliveries', { params });
export const createFuelDelivery = (data: any) => api.post('/fuel-deliveries', data);
export const updateFuelDelivery = (id: number, data: any) => api.put(`/fuel-deliveries/${id}`, data);
export const deleteFuelDelivery = (id: number) => api.delete(`/fuel-deliveries/${id}`);
export const uploadFuelDeliveryInvoiceDocument = (id: number, data: any) =>
  api.post(`/fuel-deliveries/${id}/invoice-document`, data);
export const getFuelDeliveryInvoiceDocument = (id: number) =>
  api.get(`/fuel-deliveries/${id}/invoice-document`, { responseType: 'blob' });

// Fuel Prices
export const getFuelPrices = () => api.get('/fuel-prices');
export const getCurrentPrices = () => api.get('/fuel-prices/current');
export const createFuelPrice = (data: any) => api.post('/fuel-prices', data);
export const updateFuelPrice = (fuelType: string, data: any) => api.put(`/fuel-prices/${fuelType}`, data);

// Expenses
export const getExpenses = (params?: any) => api.get('/expenses', { params });
export const createExpense = (data: any) => api.post('/expenses', data);
export const deleteExpense = (id: number) => api.delete(`/expenses/${id}`);
export const getExpenseCategories = () => api.get('/expenses/categories');
export const getExpenseSummary = (params?: any) => api.get('/expenses/summary', { params });

// Credit Accounts
export const getCreditAccounts = (params?: any) => api.get('/credit-accounts', { params });
export const getCreditAccount = (id: number) => api.get(`/credit-accounts/${id}`);
export const deleteCreditAccount = (id: number) => api.delete(`/credit-accounts/${id}`);
export const createCreditAccount = (data: any) => api.post('/credit-accounts', data);
export const updateCreditAccount = (id: number, data: any) => api.put(`/credit-accounts/${id}`, data);

// An attendant whose credit needs an administrator's approval hands the phone to
// an admin, who picks their name and enters their PIN (shared/ui/ApproverConfirm).
// Signed-in admins approve as themselves and never use this. A module constant,
// so the approver list isn't refetched on every render.
export const getApprovers = () => api.get('/auth/approvers');
export const verifyApproverPin = (body: Record<string, unknown>) => api.post('/auth/verify-pin', body);
export const attendantApproval = { listApprovers: getApprovers, verifyPin: verifyApproverPin };
export const addAccountPayment = (accountId: number, data: any) =>
  api.post(`/credit-accounts/${accountId}/payments`, data);

// Invoice Customers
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
export const getCustomerInvoices = (params?: {
  account_id?: number;
  status?: string;
  from?: string;
  to?: string;
}) => api.get('/customer-invoices', { params });
export const getInvoicePayments = (params?: {
  account_id?: number;
  from?: string;
  to?: string;
}) => api.get('/customer-invoices/payments', { params });

// Reports
export const getDailyReport = (date?: string) => api.get('/reports/daily', { params: { date } });
export const getMonthlyReport = (month?: string) => api.get('/reports/monthly', { params: { month } });
export const getStockReconciliation = (date?: string) => api.get('/reports/stock-reconciliation', { params: { date } });
export const getStockReconciliationByShift = (date?: string) => api.get('/reports/stock-reconciliation-by-shift', { params: { date } });
export const getDebtorAging = () => api.get('/reports/debtor-aging');
export const getCashFlow = (params?: { from?: string; to?: string }) => api.get('/reports/cash-flow', { params });
export const exportMonthlyReport = (month: string) => api.get('/reports/monthly/export.csv', { params: { month }, responseType: 'blob' });
export const exportStockReconciliation = (month: string) => api.get('/reports/stock-reconciliation/export.csv', { params: { month }, responseType: 'blob' });

// Operations
export const getStaleShifts = () => api.get('/operations/stale-shifts');

// Suppliers
export const getSuppliers = () => api.get('/suppliers');
export const getSupplier = (id: number) => api.get(`/suppliers/${id}`);
export const createSupplier = (data: any) => api.post('/suppliers', data);
export const updateSupplier = (id: number, data: any) => api.put(`/suppliers/${id}`, data);
export const deleteSupplier = (id: number) => api.delete(`/suppliers/${id}`);
export const createSupplierPayment = (data: any) => api.post('/supplier-payments', data);

// Tank Accountability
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
// Corrections: the one way to fix a mistake in a closed record (docs/CORRECTIONS.md).
// On the phone the signed-in admin approves; no PIN prompt.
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
export const varianceActions = { repay: recordDebtReceipt, reverseRepayment: reverseDebtReceipt, move: balanceMoveApi };
// Money owed back to an employee after a closed-shift correction.
// Paying a customer back credit they hold on account after a correction.
export const refundCustomerCredit = (id: number, data: Record<string, unknown>) => financialPost(`/credit-accounts/${id}/refunds`, data);

export const createPayrollSupplement = (id: number) => api.post(`/payroll/runs/${id}/supplement`);

// ============ Station profile and documents (M8) ============
// Public picture: usable directly in an <img>, including the sign-in page.
export const stationLogoUrl = () => `${baseURL}/station-profile/logo`;
export const getInvoiceDocument = (id: number) => api.get(`/customer-invoices/${id}/document`, { responseType: 'blob' });
export const getInvoiceStatement = (accountId: number) => api.get(`/customer-invoices/customers/${accountId}/statement`, { responseType: 'blob' });
// Adds the M-Pesa or bank code to an older payment recorded without one.
export const addPaymentCode = (data: { kind: string; id: number; reference: string }) => api.post('/payment-codes', data);
