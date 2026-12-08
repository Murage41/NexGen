import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  FileText,
  Filter,
  Pencil,
  ReceiptText,
  RefreshCw,
  Wallet,
  X,
} from 'lucide-react';
import PageHeader from '../components/PageHeader';
import {
  getCreditAccount,
  getCustomerInvoices,
  getInvoiceCustomerConsumption,
  getInvoiceCustomerMonitor,
  getInvoicePayments,
  updateCreditAccount,
  getInvoiceDocument,
  getInvoiceStatement,
  correctionApi,
} from '../services/api';
import { DocumentButton } from '../../../shared/ui/DocumentButton';
import { CorrectionForm } from '../../../shared/ui/Corrections';
import { CreditLimitDetails, CreditLimitSummary, CustomerAccountForm } from '../../../shared/ui/CustomerAccountForm';

type CustomerSummary = {
  id: number;
  name: string;
  phone?: string | null;
  issued_balance: number;
  draft_count: number;
  unbilled_litres: number;
  unbilled_retail_amount: number;
  total_exposure: number;
};

type HistoryFilters = {
  from: string;
  to: string;
  fuel_type: string;
  status: string;
  shift_id: string;
};

const fmt = (value: unknown) =>
  `KES ${Number(value || 0).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const fmtLitres = (value: unknown) =>
  `${Number(value || 0).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} L`;

const statusStyle: Record<string, string> = {
  unbilled: 'bg-blue-50 text-blue-700 border-blue-200',
  reserved: 'bg-amber-50 text-amber-700 border-amber-200',
  invoiced: 'bg-green-50 text-green-700 border-green-200',
  released: 'bg-gray-100 text-gray-600 border-gray-200',
  reversed: 'bg-red-50 text-red-700 border-red-200',
  deleted: 'bg-gray-100 text-gray-500 border-gray-200',
  draft: 'bg-gray-100 text-gray-700 border-gray-200',
  issued: 'bg-blue-50 text-blue-700 border-blue-200',
  partial: 'bg-amber-50 text-amber-700 border-amber-200',
  paid: 'bg-green-50 text-green-700 border-green-200',
  void: 'bg-red-50 text-red-700 border-red-200',
  posted: 'bg-green-50 text-green-700 border-green-200',
};

export default function InvoiceCustomerDetail() {
  const { id } = useParams();
  const accountId = Number(id);
  const [customer, setCustomer] = useState<CustomerSummary | null>(null);
  // Full account record: KRA PIN, limits, live limit status, limit approvals.
  const [account, setAccount] = useState<any>(null);
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState<any>(null);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [payments, setPayments] = useState<any[]>([]);
  const [tab, setTab] = useState<'consumption' | 'invoices' | 'payments'>('consumption');
  // A closed shift's fuel entry being corrected (docs/CORRECTIONS.md).
  const [correcting, setCorrecting] = useState<any | null>(null);
  const [filters, setFilters] = useState<HistoryFilters>({
    from: '',
    to: '',
    fuel_type: '',
    status: 'active',
    shift_id: '',
  });
  const [showFilters, setShowFilters] = useState(false);
  const [loading, setLoading] = useState(true);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [error, setError] = useState('');

  const historyParams = (page: number) => ({
    from: filters.from || undefined,
    to: filters.to || undefined,
    fuel_type: filters.fuel_type || undefined,
    status: filters.status || 'active',
    shift_id: filters.shift_id ? Number(filters.shift_id) : undefined,
    page,
    page_size: 20,
  });

  async function loadHistory(page = 1) {
    try {
      setHistoryLoading(true);
      setError('');
      const response = await getInvoiceCustomerConsumption(accountId, historyParams(page));
      setHistory(response.data.data);
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Failed to load consumption history.');
    } finally {
      setHistoryLoading(false);
    }
  }

  async function loadAccount() {
    const response = await getCreditAccount(accountId);
    setAccount(response.data.data);
  }

  // Same form as the desktop workspace; the billing mode stays invoice.
  async function saveCustomer(payload: Record<string, unknown>) {
    await updateCreditAccount(accountId, payload);
    setEditing(false);
    await loadPage();
  }

  // The first load shows Loading; a refresh after a save keeps the figures on screen.
  async function loadPage() {
    try {
      setError('');
      const [monitorResponse, historyResponse, invoiceResponse, paymentResponse] = await Promise.all([
        getInvoiceCustomerMonitor({ recent_limit: 1 }),
        getInvoiceCustomerConsumption(accountId, historyParams(1)),
        getCustomerInvoices({ account_id: accountId }),
        getInvoicePayments({ account_id: accountId }),
        loadAccount(),
      ]);
      const match = (monitorResponse.data.data?.customers || [])
        .find((row: CustomerSummary) => Number(row.id) === accountId);
      setCustomer(match || {
        id: accountId,
        name: historyResponse.data.data?.account?.name || `Customer #${accountId}`,
        phone: historyResponse.data.data?.account?.phone,
        issued_balance: 0,
        draft_count: 0,
        unbilled_litres: 0,
        unbilled_retail_amount: 0,
        total_exposure: 0,
      });
      setHistory(historyResponse.data.data);
      setInvoices(invoiceResponse.data.data || []);
      setPayments(paymentResponse.data.data || []);
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Failed to load customer records.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (Number.isInteger(accountId) && accountId > 0) {
      loadPage();
    } else {
      setError('Invalid invoice customer.');
      setLoading(false);
    }
  }, [accountId]);

  const openBalance = useMemo(
    () => invoices
      .filter((invoice) => ['issued', 'partial'].includes(invoice.status))
      .reduce((sum, invoice) => sum + Number(invoice.balance || 0), 0),
    [invoices],
  );

  if (loading) {
    return <div className="text-center text-gray-400 mt-20">Loading customer records...</div>;
  }

  return (
    <div className="pb-6">
      {correcting && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-end sm:items-center justify-center">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl w-full max-w-lg max-h-[92vh] overflow-y-auto p-4 space-y-2">
            <div className="flex items-center justify-between">
              <p className="font-bold">Correct fuel entry #{correcting.id}</p>
              <button onClick={() => setCorrecting(null)} className="p-1 text-gray-400"><X size={18} /></button>
            </div>
            <CorrectionForm
              api={correctionApi}
              recordType="fuel_on_account"
              target={{ ...correcting, account_name: customer?.name }}
              onDone={async () => { setCorrecting(null); await loadPage(); }}
              onCancel={() => setCorrecting(null)}
            />
          </div>
        </div>
      )}
      <PageHeader
        title={customer?.name || 'Invoice Customer'}
        back
        right={(
          <div className="flex items-center">
            <button
              onClick={() => setEditing(true)}
              disabled={!account}
              className="p-2 text-gray-500 disabled:opacity-40"
              aria-label="Edit customer"
            >
              <Pencil size={18} />
            </button>
            <button
              onClick={loadPage}
              disabled={loading || historyLoading}
              className="p-2 text-gray-500 disabled:opacity-40"
              aria-label="Refresh customer records"
            >
              <RefreshCw size={18} className={loading || historyLoading ? 'animate-spin' : ''} />
            </button>
          </div>
        )}
      />

      <div className="-mt-3 mb-3 pl-8 space-y-0.5">
        {(account?.phone || customer?.phone || account?.kra_pin) && (
          <p className="text-xs text-gray-400">
            {[account?.phone || customer?.phone, account?.kra_pin && `KRA PIN ${account.kra_pin}`].filter(Boolean).join(' · ')}
          </p>
        )}
        {account && <CreditLimitSummary account={account} />}
      </div>

      {editing && account && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center">
          <div className="bg-white w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-5 max-h-[90vh] overflow-y-auto space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-gray-800">Edit invoice customer</h2>
              <button onClick={() => setEditing(false)} className="p-1 text-gray-400" aria-label="Close"><X size={20} /></button>
            </div>
            <CustomerAccountForm
              key={account.id}
              account={account}
              lockBillingMode="invoice"
              onSubmit={saveCustomer}
              onCancel={() => setEditing(false)}
              inputClassName="w-full border border-gray-300 rounded-lg p-3 text-sm bg-white"
            />
            <div className="text-sm"><CreditLimitDetails account={account} /></div>
          </div>
        </div>
      )}

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg p-3 text-sm mb-3 flex items-start justify-between gap-2">
          <span>{error}</span>
          <button onClick={() => setError('')} aria-label="Dismiss error"><X size={16} /></button>
        </div>
      )}

      <div className="grid grid-cols-3 gap-2 mb-3">
        <div className="bg-white border border-gray-100 rounded-lg p-3 shadow-sm min-w-0">
          <p className="text-[10px] uppercase text-gray-400">Invoiced</p>
          <p className="text-sm font-bold text-red-600 break-words">
            {fmt(invoices.length > 0 ? openBalance : customer?.issued_balance)}
          </p>
        </div>
        <div className="bg-white border border-gray-100 rounded-lg p-3 shadow-sm min-w-0">
          <p className="text-[10px] uppercase text-gray-400">Unbilled</p>
          <p className="text-sm font-bold text-blue-700 break-words">{fmtLitres(customer?.unbilled_litres)}</p>
        </div>
        <div className="bg-white border border-gray-100 rounded-lg p-3 shadow-sm min-w-0">
          <p className="text-[10px] uppercase text-gray-400">Exposure</p>
          <p className="text-sm font-bold text-gray-800 break-words">{fmt(customer?.total_exposure)}</p>
        </div>
      </div>

      <div className="grid grid-cols-3 bg-white border border-gray-200 rounded-lg p-1 mb-3">
        {([
          ['consumption', 'Consumption'],
          ['invoices', `Invoices ${invoices.length}`],
          ['payments', `Payments ${payments.length}`],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`min-h-10 px-1 py-2 text-xs font-semibold rounded-md ${
              tab === key ? 'bg-gray-800 text-white' : 'text-gray-500'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'consumption' && (
        <div className="space-y-3">
          <div className="bg-white border border-gray-200 rounded-lg p-3">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs text-gray-400">Filtered consumption</p>
                <p className="font-bold text-gray-800">
                  {fmtLitres(history?.totals?.active_litres)} across {history?.pagination?.total || 0} entries
                </p>
              </div>
              <button
                onClick={() => setShowFilters(!showFilters)}
                className={`p-2 rounded-md ${showFilters ? 'bg-blue-50 text-blue-700' : 'text-gray-500'}`}
                aria-label="Consumption filters"
              >
                <Filter size={18} />
              </button>
            </div>

            {showFilters && (
              <div className="border-t border-gray-100 mt-3 pt-3 space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-xs text-gray-500">
                    From
                    <input
                      type="date"
                      value={filters.from}
                      onChange={(event) => setFilters({ ...filters, from: event.target.value })}
                      className="mt-1 w-full border border-gray-300 rounded-md p-2 text-sm"
                    />
                  </label>
                  <label className="text-xs text-gray-500">
                    To
                    <input
                      type="date"
                      value={filters.to}
                      onChange={(event) => setFilters({ ...filters, to: event.target.value })}
                      className="mt-1 w-full border border-gray-300 rounded-md p-2 text-sm"
                    />
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-xs text-gray-500">
                    Fuel
                    <select
                      value={filters.fuel_type}
                      onChange={(event) => setFilters({ ...filters, fuel_type: event.target.value })}
                      className="mt-1 w-full border border-gray-300 rounded-md p-2 text-sm bg-white"
                    >
                      <option value="">All fuel</option>
                      <option value="petrol">Petrol</option>
                      <option value="diesel">Diesel</option>
                    </select>
                  </label>
                  <label className="text-xs text-gray-500">
                    Billing state
                    <select
                      value={filters.status}
                      onChange={(event) => setFilters({ ...filters, status: event.target.value })}
                      className="mt-1 w-full border border-gray-300 rounded-md p-2 text-sm bg-white"
                    >
                      <option value="active">All active</option>
                      <option value="unbilled">Unbilled</option>
                      <option value="reserved">In draft</option>
                      <option value="invoiced">Invoiced</option>
                      <option value="reversed">Reversed</option>
                      <option value="deleted">Deleted</option>
                      <option value="all">Full audit</option>
                    </select>
                  </label>
                </div>
                <label className="block text-xs text-gray-500">
                  Shift number
                  <input
                    type="number"
                    min="1"
                    value={filters.shift_id}
                    onChange={(event) => setFilters({ ...filters, shift_id: event.target.value })}
                    placeholder="Any shift"
                    className="mt-1 w-full border border-gray-300 rounded-md p-2 text-sm"
                  />
                </label>
                <button
                  onClick={() => loadHistory(1)}
                  disabled={historyLoading}
                  className="w-full bg-gray-800 text-white rounded-md py-2.5 text-sm font-semibold disabled:opacity-50"
                >
                  Apply Filters
                </button>
              </div>
            )}
          </div>

          {(history?.rows || []).map((row: any) => (
            <div
              key={row.id}
              className={`bg-white border rounded-lg p-3 shadow-sm ${
                ['reversed', 'deleted'].includes(row.billing_status) ? 'border-red-100 bg-red-50/30' : 'border-gray-100'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-gray-800">
                    {row.shift_date} <span className="font-normal text-gray-400">Shift #{row.shift_id}</span>
                  </p>
                  <p className="text-xs text-gray-400">{row.employee_name || 'Unknown attendant'}</p>
                </div>
                <span className={`border rounded px-2 py-0.5 text-[11px] font-medium ${statusStyle[row.billing_status] || statusStyle.deleted}`}>
                  {String(row.billing_status).replace('_', ' ')}
                </span>
              </div>
              <div className="flex items-end justify-between gap-3 mt-3">
                <div className="min-w-0">
                  <p className="capitalize text-xs font-semibold text-gray-600">{row.fuel_type}</p>
                  <p className="text-xs text-gray-400 truncate">
                    {[row.pump_label, row.nozzle_label, row.tank_label].filter(Boolean).join(' / ') || 'Source not recorded'}
                  </p>
                  {row.invoice_number && (
                    <p className="text-xs font-mono text-blue-600 mt-1">{row.invoice_number}</p>
                  )}
                  {row.correction_reason && (
                    <p className="text-xs text-red-600 mt-1">{row.correction_reason}</p>
                  )}
                </div>
                <div className="text-right shrink-0">
                  <p className="font-bold text-gray-800">{fmtLitres(row.litres)}</p>
                  <p className="text-xs text-gray-400">{fmt(row.retail_amount)}</p>
                </div>
              </div>
              {row.issued_source_locked && (
                <p className="mt-3 border-t border-gray-100 pt-2 text-xs text-gray-500">Issued fuel is fixed. Use a credit or debit note on the station PC.</p>
              )}
              {row.shift_status === 'closed' && !row.issued_source_locked && !['reversed', 'deleted'].includes(row.billing_status) && (
                <button onClick={() => setCorrecting(row)} className="mt-3 w-full border-t border-gray-100 pt-2 text-center text-xs font-medium text-blue-700">
                  Correct this entry
                </button>
              )}
            </div>
          ))}

          {(history?.rows || []).length === 0 && (
            <div className="bg-white border border-gray-100 rounded-lg p-6 text-center text-sm text-gray-400">
              No consumption matches these filters.
            </div>
          )}

          {history && (
            <div className="bg-white border border-gray-200 rounded-lg px-3 py-2 flex items-center justify-between">
              <span className="text-xs text-gray-500">
                Page {history.pagination.page} of {history.pagination.total_pages}
              </span>
              <div className="flex gap-2">
                <button
                  onClick={() => loadHistory(history.pagination.page - 1)}
                  disabled={historyLoading || history.pagination.page <= 1}
                  className="p-2 border border-gray-300 rounded-md disabled:opacity-30"
                  aria-label="Previous page"
                >
                  <ChevronLeft size={17} />
                </button>
                <button
                  onClick={() => loadHistory(history.pagination.page + 1)}
                  disabled={historyLoading || history.pagination.page >= history.pagination.total_pages}
                  className="p-2 border border-gray-300 rounded-md disabled:opacity-30"
                  aria-label="Next page"
                >
                  <ChevronRight size={17} />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'invoices' && (
        <div className="space-y-3">
          <div className="flex justify-end">
            <DocumentButton load={() => getInvoiceStatement(accountId)} label="Statement" className="inline-flex items-center gap-1 rounded-lg border border-gray-300 px-3 py-1.5 text-xs text-gray-700" />
          </div>
          {invoices.map((invoice) => (
            <div key={invoice.id} className="bg-white border border-gray-100 rounded-lg p-3 shadow-sm">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <FileText size={17} className="text-blue-600 shrink-0" />
                  <div className="min-w-0">
                    <p className="font-mono text-sm font-semibold truncate">
                      {invoice.invoice_number || `Draft #${invoice.id}`}
                    </p>
                    <p className="text-xs text-gray-400">{invoice.from_date} to {invoice.to_date}</p>
                  </div>
                </div>
                <span className={`border rounded px-2 py-0.5 text-[11px] ${statusStyle[invoice.status] || statusStyle.draft}`}>
                  {invoice.status}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 mt-3 text-xs">
                <div><p className="text-gray-400">Due</p><p className="font-medium">{invoice.due_date || 'Not issued'}</p></div>
                <div className="text-right"><p className="text-gray-400">Total</p><p className="font-medium">{fmt(invoice.total_amount)}</p></div>
                <div className="text-right"><p className="text-gray-400">Balance</p><p className="font-bold text-red-600">{fmt(invoice.balance)}</p></div>
              </div>
              {/* The saved customer copy (M8); drafts have none yet. */}
              {invoice.status !== 'draft' && (
                <div className="mt-2 flex justify-end">
                  <DocumentButton load={() => getInvoiceDocument(invoice.id)} className="inline-flex items-center gap-1 rounded-lg border border-gray-300 px-3 py-1.5 text-xs text-gray-700" />
                </div>
              )}
            </div>
          ))}
          {invoices.length === 0 && (
            <div className="bg-white rounded-lg p-6 text-center text-sm text-gray-400">
              <ReceiptText size={24} className="mx-auto mb-2" /> No invoices for this customer.
            </div>
          )}
        </div>
      )}

      {tab === 'payments' && (
        <div className="space-y-3">
          {payments.map((payment) => (
            <div
              key={payment.id}
              className={`bg-white border rounded-lg p-3 shadow-sm ${
                payment.status === 'reversed' ? 'border-red-100 bg-red-50/30' : 'border-gray-100'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Wallet size={17} className="text-green-600" />
                  <div>
                    <p className="text-sm font-semibold capitalize">{payment.payment_method}</p>
                    <p className="text-xs text-gray-400">{payment.payment_date}</p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="font-bold text-gray-800">{fmt(payment.amount)}</p>
                  <span className={`inline-block border rounded px-2 py-0.5 text-[11px] ${statusStyle[payment.status || 'posted'] || statusStyle.posted}`}>
                    {payment.status || 'posted'}
                  </span>
                </div>
              </div>
              <div className="mt-3 pt-2 border-t border-gray-100 text-xs text-gray-500">
                <p>Received into: {payment.received_into || payment.payment_method}</p>
                <p>Reference: {payment.reference || 'None'}</p>
                <p className="mt-1">
                  Allocated to: {(payment.allocations || [])
                    .map((allocation: any) => allocation.invoice_number || `Invoice #${allocation.invoice_id}`)
                    .join(', ') || 'None'}
                </p>
                {payment.reversal_reason && <p className="text-red-600 mt-1">{payment.reversal_reason}</p>}
              </div>
            </div>
          ))}
          {payments.length === 0 && (
            <div className="bg-white rounded-lg p-6 text-center text-sm text-gray-400">
              <Wallet size={24} className="mx-auto mb-2" /> No invoice payments for this customer.
            </div>
          )}
        </div>
      )}

    </div>
  );
}
