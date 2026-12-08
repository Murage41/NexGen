import { ShiftHistoryList } from '../../../shared/ui/ShiftHistoryList';
import { ShiftFunds, FundsCloseReview } from '../../../shared/ui/ShiftFunds';
import { ShiftCorrectionList, describeShiftBalance } from '../../../shared/ui/ShiftCorrection';
import { BalanceMoveList } from '../../../shared/ui/BalanceMove';
import { CorrectionForm, OriginalCloseFigures, RECORD_LABELS, ShiftCorrectionsBanner, type RecordType } from '../../../shared/ui/Corrections';
import { useState, useEffect, useRef } from 'react';
import { useLatestRequest } from '../../../shared/ui/latestRequest';
import { Link, useParams, useNavigate, useLocation } from 'react-router-dom';
import { getShift, closeShift, getStaffDebts, getShiftTankSummary, addShiftCreditReceipt, getCreditAccounts, updateShiftReview, getShiftNeighbors, createOperationKey, correctionApi } from '../services/api';
import PageHeader from '../components/PageHeader';
import { useAuth } from '../context/AuthContext';
import { AlertTriangle, Lock, Edit3, X, DollarSign, CreditCard, Droplets, Plus, CheckCircle, Flag, ShieldCheck, ChevronLeft, ChevronRight } from 'lucide-react';
import { clearShiftDraft, hasPendingShiftDraft, readShiftDraft, writeShiftDraft } from '../utils/shiftDraft';

function compensationComponentLabel(component: any, schedule: string) {
  if (component.component_type === 'fixed_per_shift') return `KES ${Number(component.amount || 0).toLocaleString('en-KE')} per shift`;
  if (component.component_type === 'fixed_periodic') return `KES ${Number(component.amount || 0).toLocaleString('en-KE')} per ${schedule}`;
  if (component.component_type === 'sales_percentage') return `${Number(component.rate || 0)}% of ${component.fuel_type || 'all fuel'} sales`;
  return `KES ${Number(component.rate || 0).toLocaleString('en-KE')} per ${component.fuel_type || 'all fuel'} litre`;
}

type ShiftTab = 'readings' | 'money' | 'close' | 'history';
const SHIFT_TABS: Array<{ id: ShiftTab; label: string }> = [
  { id: 'readings', label: 'Readings' }, { id: 'money', label: 'Money' }, { id: 'close', label: 'Close' }, { id: 'history', label: 'History' },
];

export default function ShiftDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { isAdmin } = useAuth();
  // A closed shift's fuel entry being corrected, or fuel missing from it (docs/CORRECTIONS.md).
  const [correcting, setCorrecting] = useState<{ recordType: RecordType; target?: any } | null>(null);
  const [shift, setShift] = useState<any>(null);
  // Which part of the shift is showing; null = the default for its status.
  const [tab, setTab] = useState<ShiftTab | null>(null);
  // History is fresh each time it is opened: saves elsewhere on the page add to it.
  useEffect(() => {
    if (tab !== 'history' || !id) return;
    getShift(parseInt(id))
      .then((res) => setShift((prev: any) => (prev ? { ...prev, activity_timeline: res.data.data.activity_timeline } : prev)))
      .catch(() => {});
  }, [tab]);
  const [loading, setLoading] = useState(true);
  const [showCloseModal, setShowCloseModal] = useState(false);
  const [closeReview, setCloseReview] = useState({ readings: false, collections: false, entries: false });
  const [reviewAction, setReviewAction] = useState<'reviewed' | 'flagged' | null>(null);
  const [reviewNotes, setReviewNotes] = useState('');
  const [reviewSaving, setReviewSaving] = useState(false);
  const [neighbors, setNeighbors] = useState<{ previous: any | null; next: any | null }>({ previous: null, next: null });
  const [closeNotes, setCloseNotes] = useState('');
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState('');
  const [closeWarnings, setCloseWarnings] = useState<string[]>([]);
  const [reviewError, setReviewError] = useState('');
  const [receiptError, setReceiptError] = useState('');

  // Debt repay state
  const [debts, setDebts] = useState<any[]>([]);
  const [tankSummary, setTankSummary] = useState<any[]>([]);
  const [wagePaid, setWagePaid] = useState('');
  // Credit receipt state
  const [creditReceipts, setCreditReceipts] = useState<any[]>([]);
  const [creditAccounts, setCreditAccounts] = useState<any[]>([]);
  const [showReceiptModal, setShowReceiptModal] = useState(false);
  const [receiptForm, setReceiptForm] = useState({ account_id: '', amount: '', payment_method: 'cash', notes: '' });
  const [collectingReceipt, setCollectingReceipt] = useState(false);
  const receiptOperation = useRef<{ fingerprint: string; key: string } | null>(null);

  useEffect(() => { loadShift(); loadCreditAccounts(); }, [id]);

  useEffect(() => {
    const params = Object.fromEntries(new URLSearchParams(location.search));
    getShiftNeighbors(parseInt(id!), params)
      .then((response) => setNeighbors(response.data.data || { previous: null, next: null }))
      .catch(() => setNeighbors({ previous: null, next: null }));
  }, [id, location.search]);

  async function loadCreditAccounts() {
    try {
      const res = await getCreditAccounts({ billing_mode: 'money' });
      const rows = res.data.data || res.data || [];
      setCreditAccounts(rows.filter((a: any) =>
        a.type === 'customer' && Number(a.outstanding_balance ?? a.balance ?? 0) > 0
      ));
    } catch { setCreditAccounts([]); }
  }

  // Only the shift on screen now may fill it: going to the next shift twice
  // never shows the earlier answer under the later shift (shared/ui/latestRequest).
  const latestShift = useLatestRequest();
  async function loadShift() {
    const current = latestShift();
    try {
      const res = await getShift(parseInt(id!));
      if (!current()) return;
      const d = res.data.data;
      setShift(d);
      setCreditReceipts(d.credit_receipts || []);
      const draft = d.status === 'open' ? readShiftDraft(id!) : null;
      setWagePaid(draft?.wage_paid ?? String(d.default_direct_wage_payment || 0));
      // Use outstanding_debts from shift response, or fetch separately
      if (d.outstanding_debts) {
        setDebts(d.outstanding_debts);
      } else if (d.employee_id) {
        try {
          const debtRes = await getStaffDebts(d.employee_id);
          setDebts(debtRes.data.data?.debts || []);
        } catch { setDebts([]); }
      }
      // Load tank stock summary
      try {
        const tankRes = await getShiftTankSummary(parseInt(id!));
        setTankSummary(tankRes.data.data?.tanks || []);
      } catch { setTankSummary([]); }
    } catch (err) { console.error(err); }
    finally { setLoading(false); }
  }

  async function handleClose() {
    setCloseError('');
    if (!closeReviewComplete) {
      setCloseError('Complete the reconciliation review and record a variance reason when required.');
      return;
    }
    if (hasPendingShiftDraft(id!)) {
      setCloseError('Readings or collections are still waiting to sync. Return to Record Shift and use Sync Now before closing.');
      return;
    }
    setClosing(true);
    try {
      const res = await closeShift(parseInt(id!), {
        notes: closeNotes || undefined,
        wage_paid: parseFloat(wagePaid) || 0,
        reconciliation_basis: shift.reconciliation_basis || 'legacy',
        expected_funds_revision: Number(shift.funds_revision || 0),
        reconciliation: {
          readings_reviewed: true,
          collections_reviewed: true,
          entries_reviewed: true,
        },
      });
      clearShiftDraft(id!);
      setShowCloseModal(false);
      if (res.data?.warnings?.length) {
        setCloseWarnings(res.data.warnings);
      }
      await loadShift();
    } catch (err: any) {
      setCloseError(err.response?.data?.error || 'Failed to close shift');
    } finally { setClosing(false); }
  }

  function openCloseReview() {
    setCloseReview({ readings: false, collections: false, entries: false });
    setCloseError('');
    setCloseWarnings([]);
    setShowCloseModal(true);
  }

  async function saveShiftReview(status: 'reviewed' | 'flagged', reviewNote?: string) {
    setReviewSaving(true);
    setReviewError('');
    try {
      await updateShiftReview(parseInt(id!), {
        review_status: status,
        notes: reviewNote?.trim() || undefined,
      });
      setReviewAction(null);
      setReviewNotes('');
      await loadShift();
    } catch (err: any) {
      setReviewError(err.response?.data?.error || 'Unable to update the shift review.');
    } finally {
      setReviewSaving(false);
    }
  }

  function openReviewAction(status: 'reviewed' | 'flagged') {
    setReviewNotes('');
    setReviewError('');
    setReviewAction(status);
  }

  async function handleCollectReceipt() {
    const amount = parseFloat(receiptForm.amount);
    if (!receiptForm.account_id || !amount || amount <= 0) return;
    setCollectingReceipt(true);
    setReceiptError('');
    try {
      const payload = {
        account_id: parseInt(receiptForm.account_id),
        amount,
        payment_method: receiptForm.payment_method,
        notes: receiptForm.notes || undefined,
      };
      const fingerprint = JSON.stringify(payload);
      if (!receiptOperation.current || receiptOperation.current.fingerprint !== fingerprint) {
        receiptOperation.current = { fingerprint, key: createOperationKey('credit-receipt') };
      }
      await addShiftCreditReceipt(parseInt(id!), payload, receiptOperation.current.key);
      receiptOperation.current = null;
      setShowReceiptModal(false);
      setReceiptForm({ account_id: '', amount: '', payment_method: 'cash', notes: '' });
      await loadShift();
    } catch (err: any) {
      if (err?.code === 'ECONNABORTED') {
        await loadShift();
      }
      setReceiptError(err?.code === 'ECONNABORTED'
        ? 'Payment request timed out. The shift has been refreshed; check the debt payments list before trying again.'
        : err.response?.data?.error || 'Failed to record payment');
    } finally {
      setCollectingReceipt(false);
    }
  }

  if (loading) return <div className="text-center text-gray-400 mt-20">Loading...</div>;
  if (!shift) return <div className="text-center text-red-500 mt-20">Shift not found</div>;

  const fmt = (n: number) => `KES ${n.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const isOpen = shift.status === 'open';
  const canCorrect = isAdmin && shift.status === 'closed';
  // A closed shift's record: Correct, or the correction that reversed it.
  const correctButton = (recordType: RecordType, row: any) => {
    if (!canCorrect) return null;
    if (row.deleted_at || (recordType === 'debt_receipt' && row.status !== 'posted')) {
      const by = (shift.record_corrections?.lines || []).find((l: any) => l.record_type === recordType && l.action === 'reverse' && Number(l.target_id) === Number(row.id));
      return <span className="ml-2 text-xs text-amber-700">{by?.number || 'Corrected'}</span>;
    }
    return <button onClick={() => setCorrecting({ recordType, target: row })} className="ml-2 text-xs rounded border border-gray-300 px-2 py-0.5 text-gray-700">Correct</button>;
  };
  const addMissing = (recordType: RecordType) => canCorrect && (
    <button onClick={() => setCorrecting({ recordType })} className="text-xs rounded-lg border border-gray-300 px-2 py-1 text-gray-700">Add missing</button>
  );
  // A blind close: the attendant does not see the running over/short (the
  // server does not send it either).
  const blind = isOpen && !isAdmin;
  // Corrections posted before closed shifts became unchangeable (history only).
  const corrections: any[] = shift.corrections || [];
  const isCancelled = shift.status === 'cancelled';
  const activeTab: ShiftTab = tab ?? (isOpen ? 'readings' : 'close');
  const expected = shift.expected_sales || 0;
  const balanceBased = shift.reconciliation_basis === 'balances_v1';
  const hasClosingCount = !balanceBased || Boolean(shift.collection_count_recorded);
  // Readings count as recorded once any pump shows a sale (they open at the opening figures).
  const readingsEntered = (shift.readings || []).some((r: any) => Number(r.litres_sold || 0) > 0 || Number(r.amount_sold || 0) > 0);
  const openingTotal = balanceBased ? Number(shift.opening_total ?? (Number(shift.opening_funds?.cash_amount || 0) + Number(shift.opening_funds?.mpesa_amount || 0))) : 0;
  const fundsAdded = balanceBased ? Number(shift.funds_added_total || 0) : 0;
  const fundsRemoved = balanceBased ? Number(shift.funds_removed_total || 0) : 0;
  const totalCash = shift.total_cash || 0;
  const totalMpesa = shift.total_mpesa || 0;
  const totalCredits = shift.total_credits || 0;
  const totalInvoiceConsumption = shift.total_invoice_consumption || 0;
  const totalExpenses = shift.total_expenses || 0;
  const totalPayrollPayments = Number(shift.total_payroll_payments || 0);
  const employeeWage = Number(shift.employee_wage || 0);
  const enteredWagePaid = Math.max(0, Number(wagePaid) || 0);
  const compensationPlan = shift.compensation_plan;
  const grossShiftEarnings = Number(isOpen ? shift.gross_earning_preview : shift.total_gross_earnings) || 0;
  const earningBreakdown = (isOpen ? shift.earning_preview : shift.earnings) || [];
  const directDrawerPayment = isOpen ? enteredWagePaid : Number(shift.actual_wage_paid ?? shift.wage_paid ?? shift.employee_wage ?? 0);

  const totalDebt = debts.reduce((s: number, d: any) => s + (d.balance || 0), 0);
  const totalCreditReceipts = Number(
    shift.total_credit_receipts ?? creditReceipts.reduce((s: number, r: any) => s + Number(r.amount || 0), 0),
  );
  const creditReceiptsCash = Number(
    shift.credit_receipts_cash ?? creditReceipts
      .filter((r: any) => (r.payment_method || 'cash') !== 'mpesa')
      .reduce((s: number, r: any) => s + Number(r.amount || 0), 0),
  );
  const creditReceiptsMpesa = Number(
    shift.credit_receipts_mpesa ?? creditReceipts
      .filter((r: any) => r.payment_method === 'mpesa')
      .reduce((s: number, r: any) => s + Number(r.amount || 0), 0),
  );
  const salesCash = Number(shift.sales_cash ?? (totalCash - creditReceiptsCash));
  const salesMpesa = Number(shift.sales_mpesa ?? (totalMpesa - creditReceiptsMpesa));
  const drawerCash = Number(shift.drawer_cash ?? totalCash);
  const drawerMpesa = Number(shift.drawer_mpesa ?? totalMpesa);
  const drawerTotal = Number(shift.drawer_total ?? (drawerCash + drawerMpesa));
  const expectedShiftTotal = Number(shift.expected_shift_total ?? (expected + totalCreditReceipts + openingTotal + fundsAdded));
  const totalAccounted = Number(
    shift.total_accounted
      ?? (drawerTotal + totalCredits + totalInvoiceConsumption + totalExpenses + employeeWage + totalPayrollPayments),
  );
  const closeTotalAccounted = drawerTotal
    + totalCredits
    + totalInvoiceConsumption
    + totalExpenses
    + directDrawerPayment
    + totalPayrollPayments
    + fundsRemoved;
  const businessPayouts = totalExpenses + directDrawerPayment + totalPayrollPayments;
  const inferredCollections = drawerTotal + businessPayouts + fundsRemoved - openingTotal - fundsAdded;
  const expectedReceipts = expected - totalCredits - totalInvoiceConsumption + totalCreditReceipts;
  const expectedClosing = openingTotal + expectedReceipts + fundsAdded - businessPayouts - fundsRemoved;
  const closeVariance = Math.round((closeTotalAccounted - expectedShiftTotal) * 100) / 100;
  // An open shift shows the result with the wage entered on the close form,
  // as the close form and the desktop do.
  const variance = isOpen ? closeVariance : Number(shift.variance ?? (totalAccounted - expectedShiftTotal));
  const closeReviewComplete = closeReview.readings
    && closeReview.collections
    && closeReview.entries;

  return (
    <div className="pb-6">
      <PageHeader title={`Shift #${shift.id}`} back onBack={() => navigate(`/shifts${location.search}`)} />
      {closeWarnings.length > 0 && (
        <div className="mb-3 border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 rounded-lg">
          <p className="font-semibold mb-1">Shift closed with warnings:</p>
          <ul className="list-disc pl-5 space-y-0.5">
            {closeWarnings.map((warning, i) => <li key={i}>{warning}</li>)}
          </ul>
        </div>
      )}
      {/* Summary, with the previous and next shift as small arrows */}
      <div className="flex items-center justify-between mb-3 gap-2">
        <button type="button" onClick={() => neighbors.previous && navigate(`/shifts/${neighbors.previous.id}${location.search}`)} disabled={!neighbors.previous}
          className="rounded-full border border-gray-300 p-1.5 text-gray-600 disabled:opacity-30" aria-label="Previous shift">
          <ChevronLeft size={18} />
        </button>
        <div className="flex-1">
          <p className="font-semibold text-gray-800">{shift.employee_name}</p>
          <p className="text-xs text-gray-400">
            {shift.shift_date || new Date(shift.start_time).toLocaleDateString('en-KE')}
            {' · '}{new Date(shift.start_time).toLocaleTimeString('en-KE', { hour: '2-digit', minute: '2-digit' })}
          </p>
        </div>
        <span className={`px-2 py-1 rounded-full text-xs font-medium ${isOpen ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'}`}>
          {isOpen ? 'Open' : isCancelled ? 'Cancelled' : 'Closed'}
        </span>
        <button type="button" onClick={() => neighbors.next && navigate(`/shifts/${neighbors.next.id}${location.search}`)} disabled={!neighbors.next}
          className="rounded-full border border-gray-300 p-1.5 text-gray-600 disabled:opacity-30" aria-label="Next shift">
          <ChevronRight size={18} />
        </button>
      </div>

      {/* Steps of an open shift (update #28): what is done, and the next thing to do. */}
      {isOpen && (
        <div className={`mb-3 grid gap-2 ${isAdmin ? 'grid-cols-3' : 'grid-cols-2'}`}>
          <button type="button" onClick={() => navigate(`/shifts/${id}/record?tab=readings`)}
            className={`rounded-xl border-2 p-2.5 text-center ${readingsEntered ? 'border-green-500 bg-green-50' : 'border-teal-600 bg-white'}`}>
            <span className={`block text-base font-bold ${readingsEntered ? 'text-green-600' : 'text-teal-700'}`}>{readingsEntered ? '✓' : '1'}</span>
            <span className="block text-sm font-semibold text-gray-800">Readings</span>
            <span className="block text-[11px] text-gray-500">{readingsEntered ? fmt(expected) : 'Record'}</span>
          </button>
          <button type="button" onClick={() => navigate(`/shifts/${id}/record?tab=collections`)}
            className={`rounded-xl border-2 p-2.5 text-center ${hasClosingCount ? 'border-green-500 bg-green-50' : readingsEntered ? 'border-teal-600 bg-white' : 'border-gray-200 bg-white'}`}>
            <span className={`block text-base font-bold ${hasClosingCount ? 'text-green-600' : 'text-teal-700'}`}>{hasClosingCount ? '✓' : '2'}</span>
            <span className="block text-sm font-semibold text-gray-800">Count</span>
            <span className="block text-[11px] text-gray-500">{hasClosingCount ? fmt(drawerTotal) : 'Cash and M-Pesa'}</span>
          </button>
          {isAdmin && (
            <button type="button" onClick={openCloseReview} disabled={!hasClosingCount}
              className={`rounded-xl border-2 p-2.5 text-center ${hasClosingCount ? 'border-teal-600 bg-teal-600 text-white' : 'border-dashed border-gray-300 bg-white text-gray-400'}`}>
              <Lock size={16} className="mx-auto" />
              <span className="block text-sm font-semibold">Close</span>
              <span className="block text-[11px]">{hasClosingCount ? 'Review and lock' : 'After the count'}</span>
            </button>
          )}
        </div>
      )}

      <nav className="flex gap-1 mb-3 rounded-xl bg-gray-200 p-1" aria-label="Shift sections">
        {SHIFT_TABS.filter((t) => t.id !== 'close' || !isCancelled).map((t) => (
          <button key={t.id} type="button" onClick={() => setTab(t.id)}
            className={`flex-1 rounded-lg py-2 text-sm font-semibold ${activeTab === t.id ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-600'}`}>
            {t.id === 'close' && !isOpen ? 'Result' : t.label}
          </button>
        ))}
      </nav>
      {isCancelled && (
        <div className="bg-red-50 border border-red-200 rounded-md p-3 mb-4">
          <p className="text-sm font-semibold text-red-800">Cancelled shift</p>
          <p className="text-sm text-red-700 mt-1">{shift.cancellation_reason || 'No cancellation reason recorded.'}</p>
        </div>
      )}

      {activeTab === 'history' && (<>
      {!isOpen && !isCancelled && shift.review && (
        <section className="bg-white border border-gray-200 p-4 mb-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-semibold text-gray-800 flex items-center gap-1.5"><ShieldCheck size={16} className="text-blue-600" /> Administrative Review</p>
            </div>
            <span className={`shrink-0 px-2 py-1 text-[11px] font-semibold ${shift.review.review_status === 'flagged' ? 'bg-red-50 text-red-700' : shift.review.review_status === 'reviewed' ? 'bg-green-50 text-green-700' : 'bg-amber-50 text-amber-700'}`}>
              {shift.review.review_status === 'flagged' ? 'Flagged' : shift.review.review_status === 'reviewed' ? 'Reviewed' : 'Pending review'}
            </span>
          </div>
          {shift.review.reviewed_at && (
            <p className="text-xs text-gray-400 mt-3">
              {new Date(shift.review.reviewed_at).toLocaleString('en-KE')} · {shift.review.reviewed_by_name || shift.review.reviewed_by_role || 'admin'}
            </p>
          )}
          {shift.review.notes && <p className="mt-2 text-sm text-gray-700 border-l-2 border-gray-300 pl-3">{shift.review.notes}</p>}
          {isAdmin && (
            <div className="grid grid-cols-1 gap-2 mt-3">
              {shift.review.review_status === 'pending_review' && (
                <button type="button" onClick={() => saveShiftReview('reviewed')} disabled={reviewSaving} className="w-full flex items-center justify-center gap-1.5 py-2.5 bg-green-600 text-white text-sm font-medium rounded-lg disabled:opacity-50">
                  <CheckCircle size={16} /> Mark Reviewed
                </button>
              )}
              {shift.review.review_status === 'flagged' && (
                <button type="button" onClick={() => openReviewAction('reviewed')} className="w-full flex items-center justify-center gap-1.5 py-2.5 bg-green-600 text-white text-sm font-medium rounded-lg">
                  <CheckCircle size={16} /> Resolve & Mark Reviewed
                </button>
              )}
              {shift.review.review_status !== 'flagged' && (
                <button type="button" onClick={() => openReviewAction('flagged')} className="w-full flex items-center justify-center gap-1.5 py-2.5 border border-red-300 text-red-700 text-sm font-medium rounded-lg">
                  <Flag size={16} /> Flag for Follow-up
                </button>
              )}
            </div>
          )}
        </section>
      )}

      {!isOpen && !isCancelled && shift.close_reconciliation && (
        <div className="bg-white border border-gray-200 p-4 mb-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-semibold text-gray-800 flex items-center gap-1"><CheckCircle size={15} className="text-green-600" /> Original close</p>
              <p className="text-xs text-gray-400 mt-1">{new Date(shift.close_reconciliation.approved_at).toLocaleString('en-KE')}</p>
            </div>
            <span className={`capitalize text-xs font-semibold ${Number(shift.close_reconciliation.variance) < 0 ? 'text-red-600' : Number(shift.close_reconciliation.variance) > 0 ? 'text-amber-700' : 'text-green-700'}`}>
              {shift.close_reconciliation.variance_type} · {fmt(Number(shift.close_reconciliation.variance))}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2 mt-3 text-[11px] text-gray-500">
            <span>Readings reviewed</span>
            <span>Collections reviewed</span>
            <span>Entries reviewed</span>
          </div>
          <OriginalCloseFigures figures={shift.original_financials} formatMoney={fmt} />
          {corrections.length > 0 && (
            <p className="mt-3 border-t pt-2 text-sm text-gray-700">
              After {corrections.length} earlier correction{corrections.length === 1 ? '' : 's'}: <span className="font-semibold">{describeShiftBalance(corrections[0].variance_after)}</span>.
            </p>
          )}
          {shift.close_reconciliation.variance_reason && (
            <p className="mt-3 border-t pt-2 text-sm text-gray-700">{shift.close_reconciliation.variance_reason}</p>
          )}
          {shift.record_corrections?.lines?.length > 0 && (
            <div className="mt-3">
              <ShiftCorrectionsBanner corrections={shift.record_corrections} asClosed={Number(shift.close_reconciliation.variance)} />
            </div>
          )}
        </div>
      )}

      <ShiftHistoryList events={shift.activity_timeline || []} compact />

      </>)}
      {activeTab === 'close' && (<>
      {!isOpen && shift.notes && (
        <div className="mb-3 rounded-xl bg-white p-3 text-sm shadow-sm"><p className="text-xs font-semibold text-gray-500">Notes</p><p className="text-gray-800 whitespace-pre-wrap">{shift.notes}</p></div>
      )}
      {/* Outstanding Debt Banner (admin only) */}
      {isAdmin && isOpen && totalDebt > 0 && (
        <div className="bg-orange-50 border border-orange-200 rounded-xl p-3 mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CreditCard size={16} className="text-orange-600" />
            <div>
              <p className="text-sm font-semibold text-orange-800">Owes on variances</p>
            </div>
          </div>
          <div className="text-right">
            <p className="font-bold text-orange-700">{fmt(totalDebt)}</p>
            <Link to={`/employees/${shift.employee_id}/variances`} className="text-xs text-orange-700 underline">Variances</Link>
          </div>
        </div>
      )}

      </>)}
      {activeTab === 'close' && (<>
      {/* Accountability Card */}
      {!isCancelled && <div className={`rounded-xl p-4 mb-4 ${blind || !hasClosingCount ? 'bg-white shadow-sm' : variance >= 0 ? 'bg-green-50 border border-green-200' : 'bg-red-50 border border-red-200'}`}>
        <p className="text-[10px] text-gray-500 uppercase font-semibold mb-2">{blind ? 'Recorded so far' : isOpen ? 'Accountability' : 'Current figures, including later corrections'}</p>

        {!blind && (
          <>
            <div className="flex justify-between text-sm mb-1">
              <span className="text-gray-500">Expected (Pump Sales)</span>
              <span className="font-bold">{fmt(expected)}</span>
            </div>
            <div className="flex justify-between text-sm mb-1">
              <span className="text-gray-500">{balanceBased ? 'Expected closing funds' : 'Expected Shift Total'}</span>
              <span className="font-bold">{fmt(balanceBased ? expectedClosing : expectedShiftTotal)}</span>
            </div>
          </>
        )}

        <div className={`${blind ? '' : 'border-t border-gray-200 pt-1 mt-1 '}space-y-0.5 text-sm`}>
          <div className="flex justify-between">
            <span className="text-gray-400">{balanceBased ? 'Cash remaining' : 'Cash Received'}</span>
            <span>{hasClosingCount ? fmt(totalCash) : '—'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-400">{balanceBased ? 'M-Pesa balance at close' : 'M-Pesa Received'}</span>
            <span>{hasClosingCount ? fmt(totalMpesa) : '—'}</span>
          </div>
          {!balanceBased && totalCreditReceipts > 0 && (
            <div className="rounded-lg border border-green-100 bg-white/70 p-2 text-xs space-y-1">
              <div className="flex justify-between text-green-700">
                <span>Debt receipts in shift</span>
                <span>{fmt(totalCreditReceipts)}</span>
              </div>
              <div className="flex justify-between text-gray-600">
                <span>Included in received total</span>
                <span>{fmt(drawerTotal)}</span>
              </div>
              <div className="flex justify-between text-gray-500">
                <span>Sales cash after debt</span>
                <span>{fmt(salesCash)}</span>
              </div>
              <div className="flex justify-between text-gray-500">
                <span>Sales M-Pesa after debt</span>
                <span>{fmt(salesMpesa)}</span>
              </div>
            </div>
          )}
          <div className="flex justify-between">
            <span className="text-gray-400">Credits</span>
            <span>{fmt(totalCredits)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-400">Expenses</span>
            <span>{fmt(totalExpenses)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-400">Wage paid from shift</span>
            <span>{fmt(directDrawerPayment)}</span>
          </div>
          {totalPayrollPayments > 0 && (
            <div className="flex justify-between">
              <span className="text-gray-400">Payroll from drawer</span>
              <span>{fmt(totalPayrollPayments)}</span>
            </div>
          )}
        </div>

        {blind || !hasClosingCount ? (
          <p className="border-t border-gray-200 pt-2 mt-2 text-xs text-gray-500">
            {!hasClosingCount ? 'Enter the cash and M-Pesa count to close this shift.' : 'The shift’s result is worked out when an administrator closes it.'}
          </p>
        ) : (
          <>
            <div className="border-t border-gray-200 pt-1 mt-1 flex justify-between text-sm">
              <span className="font-semibold text-gray-700">{balanceBased ? 'Counted closing funds' : 'Shift Accounted'}</span>
              <span className="font-bold">{fmt(balanceBased ? drawerTotal : totalAccounted)}</span>
            </div>

            <div className="border-t border-gray-300 pt-2 mt-2 flex justify-between items-center">
              <span className="text-xs text-gray-500 uppercase font-semibold">Variance</span>
              <span className={`text-lg font-bold ${variance >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                {variance >= 0 ? '+' : ''}{fmt(variance)}
              </span>
            </div>
            {variance < 0 && (
              <div className="flex items-center gap-1 justify-end mt-0.5">
                <AlertTriangle size={12} className="text-red-500" />
                <span className="text-xs text-red-500">Shortage</span>
              </div>
            )}
          </>
        )}
      </div>}

      </>)}
      {activeTab === 'close' && (<>
      {/* Wage & Deduction */}
      <div className="bg-white rounded-xl p-4 shadow-sm mb-3">
        <div className="flex items-start justify-between gap-3 mb-2">
          <div>
            <p className="font-semibold text-gray-700">Compensation</p>
            <p className="text-xs text-gray-400">{compensationPlan?.name || 'Plan unavailable'} · v{compensationPlan?.version || '?'}</p>
          </div>
          <span className="capitalize text-xs font-medium text-blue-700">{compensationPlan?.pay_schedule || 'unknown'}</span>
        </div>
        <div className="text-sm space-y-1.5">
          {(compensationPlan?.components || []).map((component: any) => (
            <div key={component.id || component.component_type} className="flex justify-between text-xs text-gray-500 gap-3">
              <span className="capitalize">{String(component.component_type).replace(/_/g, ' ')}</span>
              <span className="text-right">{compensationComponentLabel(component, compensationPlan.pay_schedule)}</span>
            </div>
          ))}
          <div className="flex justify-between">
            <span className="text-gray-600">Earned by this shift</span>
            <span className="font-semibold">{fmt(grossShiftEarnings)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500">{isOpen ? 'Cash wage taken from drawer' : shift.direct_wage_cash_amount == null ? 'Wage recorded at close' : 'Paid from shift drawer'}</span>
            <span className="font-medium">{fmt(directDrawerPayment)}</span>
          </div>
          {earningBreakdown.map((earning: any) => (
            <div key={earning.id || `${earning.component_id}-${earning.description}`} className="flex justify-between text-xs text-gray-500 gap-3">
              <span>{earning.description}</span>
              <span>{fmt(Number(earning.gross_amount || 0))}</span>
            </div>
          ))}
          {shift.wage_deduction && (
            <>
              <div className="flex justify-between text-red-600">
                <span className="text-xs">{shift.wage_deduction.reason}</span>
                <span className="font-medium">-{fmt(shift.wage_deduction.deduction_amount)}</span>
              </div>
              <div className="flex justify-between border-t pt-1 font-bold">
                <span className="text-gray-700">Earnings after deductions</span>
                <span>{fmt(shift.wage_deduction.final_wage)}</span>
              </div>
            </>
          )}
        </div>
      </div>

      </>)}
      {activeTab === 'readings' && (<>
      {/* Readings */}
      <div className="bg-white rounded-xl p-4 shadow-sm mb-3">
        <p className="font-semibold text-gray-700 mb-2">Pump Readings</p>
        {shift.readings?.map((r: any) => (
          <div key={r.id} className="flex items-center justify-between py-2 border-b border-gray-100 last:border-0">
            <div>
              <p className="text-sm font-medium">{r.pump_label} {r.nozzle_label}</p>
              <p className="text-xs text-gray-400">{r.fuel_type} · {parseFloat(r.litres_sold).toFixed(1)} L</p>
            </div>
            <p className="font-semibold text-sm">{fmt(parseFloat(r.amount_sold) || 0)}</p>
          </div>
        ))}
        {(!shift.readings || shift.readings.length === 0) && <p className="text-sm text-gray-400">No readings</p>}
      </div>

      {/* Tank Stock Movement */}
      {tankSummary.length > 0 && (
        <div className="bg-white rounded-xl p-4 shadow-sm mb-3">
          <p className="font-semibold text-gray-700 mb-2 flex items-center gap-1"><Droplets size={14} /> Tank Stock</p>
          <div className="space-y-2">
            {tankSummary.map((t: any) => (
              <div key={t.tank_id} className="bg-gray-50 rounded-lg p-3">
                <div className="flex items-center justify-between mb-1">
                  <span className="font-medium text-sm">{t.tank_label}</span>
                  <span className={`px-1.5 py-0.5 rounded text-xs ${t.fuel_type === 'petrol' ? 'bg-blue-100 text-blue-700' : 'bg-amber-100 text-amber-700'}`}>{t.fuel_type}</span>
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                  <div className="flex justify-between"><span className="text-gray-400">Opening</span><span>{Number(t.opening_stock_litres || 0).toFixed(1)} L</span></div>
                  <div className="flex justify-between"><span className="text-gray-400">Sales</span><span className="text-red-600">-{Number(t.sales_litres || 0).toFixed(1)} L</span></div>
                  <div className="flex justify-between"><span className="text-gray-400">Deliveries</span><span className="text-green-600">{Number(t.deliveries_litres || 0) > 0 ? `+${Number(t.deliveries_litres).toFixed(1)}` : '0.0'} L</span></div>
                  <div className="flex justify-between"><span className="text-gray-400">Closing</span><span className="font-semibold">{Number(t.closing_stock_litres || 0).toFixed(1)} L</span></div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      </>)}
      {activeTab === 'money' && (<>
      {/* Collections */}
      <div className="bg-white rounded-xl p-4 shadow-sm mb-3">
        <div className="flex items-center justify-between mb-2">
          <p className="font-semibold text-gray-700">{balanceBased ? 'Closing balances' : 'Sales Collections'}</p>
          {canCorrect && shift.collections && (
            <button onClick={() => setCorrecting({ recordType: 'collection', target: shift.collections })} className="text-xs rounded-lg border border-gray-300 px-2 py-1 text-gray-700">{balanceBased ? 'Correct closing balances' : 'Correct cash and M-Pesa totals'}</button>
          )}
        </div>
        {shift.collections ? (
          <div className="space-y-1 text-sm">
            <div className="flex justify-between"><span className="text-gray-500">{balanceBased ? 'Cash remaining' : 'Cash Received'}</span><span>{fmt(shift.collections.cash_amount)}</span></div>
            <div className="flex justify-between"><span className="text-gray-500">{balanceBased ? 'M-Pesa balance at close' : 'M-Pesa Received'}</span><span>{fmt(shift.collections.mpesa_amount)}</span></div>
            {!balanceBased && totalCreditReceipts > 0 && (
              <>
                <div className="flex justify-between text-xs text-green-700">
                  <span>Debt receipts in shift</span><span>{fmt(totalCreditReceipts)}</span>
                </div>
                <div className="flex justify-between text-xs font-medium text-gray-700">
                  <span>Included in received total</span><span>{fmt(drawerTotal)}</span>
                </div>
                <div className="flex justify-between text-xs text-gray-500">
                  <span>Sales cash after debt</span><span>{fmt(salesCash)}</span>
                </div>
                <div className="flex justify-between text-xs text-gray-500">
                  <span>Sales M-Pesa after debt</span><span>{fmt(salesMpesa)}</span>
                </div>
              </>
            )}
          </div>
        ) : <p className="text-sm text-gray-400">Not recorded yet</p>}
      </div>

      {/* Credits */}
      {(shift.shift_credits?.length > 0 || canCorrect) && (
        <div className="bg-white rounded-xl p-4 shadow-sm mb-3">
          <div className="flex items-center justify-between mb-2">
            <p className="font-semibold text-gray-700">Credits Given</p>
            {addMissing('credit_sale')}
          </div>
          {shift.shift_credits.map((c: any) => (
            <div key={c.id} className="flex justify-between items-center py-1 text-sm">
              <div>
                <span className="text-gray-600 font-medium">{c.customer_name}</span>
                {c.description && <span className="text-gray-400 ml-1 text-xs">({c.description})</span>}
              </div>
              <span className="flex items-center">
                {fmt(c.amount)}
                {correctButton('credit_sale', c)}
              </span>
            </div>
          ))}
          <div className="flex justify-between border-t pt-1 mt-1 text-sm font-bold">
            <span>Total Credits</span>
            <span>{fmt(totalCredits)}</span>
          </div>
        </div>
      )}

      {/* Phase 3B: Invoice consumption (litre ledger for invoice-mode customers) */}
      {(shift.invoice_consumption?.length > 0 || canCorrect) && (
        <div className="bg-white rounded-xl p-4 shadow-sm mb-3 border-l-4 border-purple-400">
          <div className="flex items-center justify-between mb-2">
            <p className="font-semibold text-gray-700">Invoice Consumption (litres)</p>
            {canCorrect && (
              <button onClick={() => setCorrecting({ recordType: 'fuel_on_account' })} className="text-xs rounded-lg border border-gray-300 px-2 py-1 text-gray-700">Add missing</button>
            )}
          </div>
          {shift.invoice_consumption.map((c: any) => (
            <div key={c.id} className="flex justify-between items-center py-1 text-sm">
              <div>
                <span className="text-gray-600 font-medium">{c.account_name}</span>
                <span className="text-gray-400 ml-1 text-xs">
                  ({Number(c.litres).toLocaleString()} L {c.fuel_type} @ {fmt(Number(c.retail_price_at_time))})
                </span>
              </div>
              <span className="flex items-center gap-2">
                {fmt(Number(c.retail_amount))}
                {canCorrect && (c.deleted_at
                  ? <span className="text-xs text-amber-700">{c.correction_reason ? c.correction_reason.split(':')[0] : 'Corrected'}</span>
                  : c.issued_source_locked
                    ? <span className="text-xs text-gray-500">Issued consumption is fixed. Use an invoice note on the station PC.</span>
                    : <button onClick={() => setCorrecting({ recordType: 'fuel_on_account', target: c })} className="text-xs rounded border border-gray-300 px-2 py-0.5 text-gray-700">Correct</button>)}
              </span>
            </div>
          ))}
          <div className="flex justify-between border-t pt-1 mt-1 text-sm font-bold">
            <span>Total (at retail)</span>
            <span>{fmt(totalInvoiceConsumption)}</span>
          </div>
        </div>
      )}

      {/* Expenses */}
      {(shift.expenses?.length > 0 || canCorrect) && (
        <div className="bg-white rounded-xl p-4 shadow-sm mb-3">
          <div className="flex items-center justify-between mb-2">
            <p className="font-semibold text-gray-700">Shift Expenses</p>
            {addMissing('drawer_expense')}
          </div>
          {shift.expenses.map((e: any) => (
            <div key={e.id} className="flex justify-between py-1 text-sm">
              <div>
                <span className="text-gray-600">{e.category}</span>
                {e.description && <span className="text-gray-400 ml-1 text-xs">({e.description})</span>}
              </div>
              <span className="flex items-center">{fmt(e.amount)}{correctButton('drawer_expense', e)}</span>
            </div>
          ))}
          <div className="flex justify-between border-t pt-1 mt-1 text-sm font-bold">
            <span>Total Expenses</span>
            <span>{fmt(totalExpenses)}</span>
          </div>
        </div>
      )}

      {/* Debt Collections */}
      <div className="bg-white rounded-xl p-4 shadow-sm mb-3">
        <div className="flex items-center justify-between mb-2">
          <p className="font-semibold text-gray-700">Debt Collections</p>
          {addMissing('debt_receipt')}
          {isOpen && (
            <button onClick={() => { setReceiptError(''); setShowReceiptModal(true); }}
              className="flex items-center gap-1 bg-green-600 text-white px-3 py-1.5 rounded-lg text-xs font-medium">
              <Plus size={13} /> Collect
            </button>
          )}
        </div>
        {creditReceipts.length > 0 ? (
          <div className="space-y-2">
            {creditReceipts.map((r: any) => (
              <div key={r.id} className="flex items-center justify-between py-1.5 border-b border-gray-100 last:border-0">
                <div>
                  <p className="text-sm font-medium text-gray-700">{r.account_name}</p>
                  <span className={`px-1.5 py-0.5 rounded text-xs font-medium ${r.payment_method === 'mpesa' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'}`}>
                    {r.payment_method}
                  </span>
                </div>
                <p className="font-semibold text-sm flex items-center">
                  {fmt(Number(r.amount))}
                  {correctButton('debt_receipt', r)}
                </p>
              </div>
            ))}
            <div className="flex justify-between pt-1 text-sm font-bold border-t">
              <span>Total</span>
              <span className="text-green-700">{fmt(totalCreditReceipts)}</span>
            </div>
          </div>
        ) : (
          <p className="text-sm text-gray-400">No debt collections this shift</p>
        )}
      </div>

      <ShiftFunds shift={shift} formatMoney={fmt} canManage={isAdmin && !isCancelled} onCorrect={(recordType, target) => setCorrecting({ recordType, target })}
        reconciliation={balanceBased && !blind && !isCancelled ? { expectedClosing, inferredCollections: hasClosingCount ? inferredCollections : undefined, expectedReceipts, payouts: businessPayouts } : undefined} />

      </>)}
      {activeTab === 'close' && (<>
      {/* Shifts the attendant still owes on (admin only) */}
      {isAdmin && debts.length > 0 && (
        <div className="bg-white rounded-xl p-4 shadow-sm mb-3">
          <p className="font-semibold text-gray-700 mb-2">Still owed on variances</p>
          {debts.map((d: any) => (
            <div key={d.shift_id} className="flex justify-between py-1.5 border-b border-gray-100 last:border-0 text-sm">
              <p className="text-gray-600">Shift #{d.shift_id}{d.date ? ` · ${d.date}` : ''}</p>
              <p className="font-semibold text-red-600">{fmt(d.balance)}</p>
            </div>
          ))}
        </div>
      )}

      </>)}
      {activeTab === 'history' && (<>
      {/* Corrections posted after close */}
      {corrections.length > 0 && (
        <div className="bg-white rounded-xl p-4 shadow-sm mb-3 border-l-4 border-blue-400">
          <p className="font-semibold text-gray-700">Corrections after close</p>
          <ShiftCorrectionList corrections={corrections} />
        </div>
      )}

      </>)}
      {correcting && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-end sm:items-center justify-center">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl w-full max-w-lg max-h-[92vh] overflow-y-auto p-4 space-y-2">
            <div className="flex items-center justify-between">
              <p className="font-bold">{correcting.recordType === 'collection' ? balanceBased ? 'Correct closing balances' : 'Correct cash and M-Pesa totals' : correcting.recordType === 'shift_funds' ? correcting.target ? 'Reverse money movement' : 'Money added / removed' : `${correcting.target ? 'Correct' : 'Add missing'}: ${RECORD_LABELS[correcting.recordType]}`}</p>
              <button onClick={() => setCorrecting(null)} className="p-1 text-gray-400"><X size={18} /></button>
            </div>
            <CorrectionForm
              api={correctionApi}
              recordType={correcting.recordType}
              target={correcting.target ? { ...correcting.target, shift_date: shift.shift_date } : null}
              shift={{ id: Number(shift.id), shift_date: shift.shift_date, reconciliation_basis: shift.reconciliation_basis }}
              onDone={async () => { setCorrecting(null); await loadShift(); }}
              onCancel={() => setCorrecting(null)}
            />
          </div>
        </div>
      )}

      {activeTab === 'history' && (<>
      {(shift.balance_moves || []).length > 0 && (
        <div className="bg-white rounded-xl p-4 shadow-sm mb-3 border-l-4 border-gray-400">
          <p className="font-semibold text-gray-700">Mistakes fixed later</p>
          <BalanceMoveList moves={shift.balance_moves} />
        </div>
      )}

      </>)}

      {reviewAction && (
        <div className="mobile-modal-overlay flex items-end justify-center">
          <div className="mobile-bottom-sheet max-w-lg max-h-[90vh] overflow-y-auto rounded-t-2xl p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-bold text-gray-800 flex items-center gap-2">
                {reviewAction === 'flagged' ? <Flag size={19} className="text-red-600" /> : <CheckCircle size={19} className="text-green-600" />}
                {reviewAction === 'flagged' ? 'Flag Shift' : 'Resolve Flag'}
              </h3>
              <button type="button" onClick={() => setReviewAction(null)} className="p-1 text-gray-400"><X size={20} /></button>
            </div>
            <p className="text-sm text-gray-500 mb-4">
              {reviewAction === 'flagged'
                ? 'Record the discrepancy or follow-up required. The financial close remains unchanged.'
                : 'Record how the flagged issue was resolved.'}
            </p>
            <label className="text-sm font-medium text-gray-700 block mb-4">
              {reviewAction === 'flagged' ? 'Flag reason' : 'Resolution note'}
              <textarea value={reviewNotes} onChange={(event) => setReviewNotes(event.target.value)} rows={4} className="mt-1 w-full border border-gray-300 rounded-lg p-3" />
            </label>
            {reviewError && <p className="text-sm text-red-600 mb-3">{reviewError}</p>}
            <button type="button" onClick={() => saveShiftReview(reviewAction, reviewNotes)} disabled={reviewSaving || reviewNotes.trim().length < 3} className={`w-full py-3 text-white font-semibold rounded-xl disabled:opacity-50 ${reviewAction === 'flagged' ? 'bg-red-600' : 'bg-green-600'}`}>
              {reviewSaving ? 'Saving...' : reviewAction === 'flagged' ? 'Flag Shift' : 'Mark Reviewed'}
            </button>
          </div>
        </div>
      )}

      {/* Close Shift Modal */}
      {showCloseModal && (
        <div className="mobile-modal-overlay flex items-end justify-center">
          <div className="mobile-bottom-sheet max-w-lg max-h-[90vh] overflow-y-auto rounded-t-2xl p-5">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-gray-800">Close Shift #{shift.id}</h3>
              <button onClick={() => setShowCloseModal(false)} className="p-1 text-gray-400">
                <X size={20} />
              </button>
            </div>

            <div className="mb-4 border border-blue-200 bg-blue-50 p-3 text-sm">
              <div className="flex justify-between gap-3">
                <div>
                  <p className="font-semibold text-gray-800">{compensationPlan?.name || 'Compensation plan unavailable'}</p>
                  <p className="text-xs text-gray-500">Effective {compensationPlan?.effective_from} · Plan v{compensationPlan?.version}</p>
                </div>
                <span className="capitalize text-xs font-medium text-blue-700">{compensationPlan?.pay_schedule}</span>
              </div>
              <div className="mt-2 flex justify-between border-t border-blue-100 pt-2">
                <span className="text-gray-600">Earned by this shift</span>
                <span className="font-semibold">{fmt(grossShiftEarnings)}</span>
              </div>
            </div>

            {/* Wages paid input */}
            {shift.compensation_plan?.pay_schedule === 'daily' ? (
              <div className="mb-4">
                <label className="text-sm font-medium text-gray-700 mb-1 block">Direct Wage Paid From This Shift (KES)</label>
                <input type="number" step="0.01" min="0" value={wagePaid}
                  onChange={e => { setWagePaid(e.target.value); writeShiftDraft(id!, { wage_paid: e.target.value }); }}
                  className="w-full border border-gray-300 rounded-lg p-3 text-base" />
              </div>
            ) : (
              <div className="mb-4 border-y border-gray-200 py-3 flex items-center justify-between">
                <span className="text-sm text-gray-600 capitalize">{shift.compensation_plan?.pay_schedule} payroll accrual</span>
                <span className="font-semibold text-gray-800">{fmt(Number(shift.gross_earning_preview || 0))}</span>
              </div>
            )}

            {balanceBased && <FundsCloseReview opening={openingTotal} added={fundsAdded} removed={fundsRemoved} payouts={businessPayouts} expectedClosing={expectedClosing} countedClosing={drawerTotal} formatMoney={fmt} />}
            {/* Summary in modal */}
            {!balanceBased && <div className="bg-gray-50 rounded-lg p-3 mb-4 text-sm space-y-1">
              <div className="flex justify-between">
                <span className="text-gray-500">Expected Sales</span>
                <span className="font-semibold">{fmt(expected)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">{balanceBased ? 'Expected closing funds' : 'Expected Shift Total'}</span>
                <span className="font-semibold">{fmt(balanceBased ? expectedClosing : expectedShiftTotal)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">{balanceBased ? 'Counted closing funds' : 'Shift Accounted'}</span>
                <span className="font-semibold">{fmt(closeTotalAccounted)}</span>
              </div>
              {!balanceBased && totalCreditReceipts > 0 && (
                <div className="flex justify-between text-xs text-green-700">
                  <span>Debt receipts included</span>
                  <span>{fmt(totalCreditReceipts)}</span>
                </div>
              )}
              <div className={`flex justify-between font-bold ${closeVariance >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                <span>Variance</span>
                <span>{closeVariance >= 0 ? '+' : ''}{fmt(closeVariance)}</span>
              </div>
            </div>}

            <div className="mb-4">
              <p className="text-sm font-semibold text-gray-700 mb-2">Reconciliation review</p>
              <div className="space-y-2 text-sm">
                <label className="flex items-start gap-2">
                  <input type="checkbox" checked={closeReview.readings} onChange={(event) => setCloseReview({ ...closeReview, readings: event.target.checked })} className="mt-0.5" />
                  <span>Pump closing readings match the physical displays.</span>
                </label>
                <label className="flex items-start gap-2">
                  <input type="checkbox" checked={closeReview.collections} onChange={(event) => setCloseReview({ ...closeReview, collections: event.target.checked })} className="mt-0.5" />
                  <span>{balanceBased ? 'Cash remaining and M-Pesa balance match the counted funds and account balance.' : 'Cash and M-Pesa totals match the counted cash and payment records.'}</span>
                </label>
                <label className="flex items-start gap-2">
                  <input type="checkbox" checked={closeReview.entries} onChange={(event) => setCloseReview({ ...closeReview, entries: event.target.checked })} className="mt-0.5" />
                  <span>Credits, invoice litres, debt receipts, expenses, and wage treatment have been reviewed.</span>
                </label>
              </div>
            </div>


            <label className="mb-4 block text-sm font-medium text-gray-700">Notes
              <textarea value={closeNotes} onChange={e => setCloseNotes(e.target.value)} rows={2}
                placeholder="Anything to remember about this shift" className="mt-1 w-full border border-gray-300 rounded-lg p-3 text-base" />
            </label>
            {closeError && <p className="text-sm text-red-600 mb-3">{closeError}</p>}
            {/* Confirm */}
            <button onClick={handleClose} disabled={closing || !closeReviewComplete}
              className="w-full bg-red-600 text-white py-3 rounded-xl font-semibold disabled:opacity-50">
              {closing ? 'Closing...' : 'Confirm Close & Lock'}
            </button>
          </div>
        </div>
      )}

      {/* Collect Receipt Modal */}
      {showReceiptModal && (
        <div className="mobile-modal-overlay flex items-end justify-center">
          <div className="mobile-bottom-sheet max-w-lg rounded-t-2xl p-5">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-gray-800">Collect Debt Payment</h3>
              <button onClick={() => { setShowReceiptModal(false); setReceiptForm({ account_id: '', amount: '', payment_method: 'cash', notes: '' }); }}
                className="p-1 text-gray-400"><X size={20} /></button>
            </div>

            <div className="mb-3">
              <label className="text-sm font-medium text-gray-700 mb-1 block">Customer Account</label>
              <select value={receiptForm.account_id}
                onChange={e => setReceiptForm({ ...receiptForm, account_id: e.target.value })}
                className="w-full border border-gray-300 rounded-lg p-3 text-base bg-white">
                <option value="">Select account...</option>
                {creditAccounts.map((a: any) => (
                  <option key={a.id} value={a.id}>
                    {a.name} (Bal: KES {Number(a.outstanding_balance ?? a.balance ?? 0).toLocaleString('en-KE', { minimumFractionDigits: 2 })})
                  </option>
                ))}
              </select>
            </div>

            <div className="mb-3">
              <label className="text-sm font-medium text-gray-700 mb-1 block">Amount (KES)</label>
              <input type="number" step="0.01" value={receiptForm.amount}
                onChange={e => setReceiptForm({ ...receiptForm, amount: e.target.value })}
                placeholder="0.00" className="w-full border border-gray-300 rounded-lg p-3 text-base" />
            </div>

            <div className="mb-3">
              <label className="text-sm font-medium text-gray-700 mb-1 block">Payment Method</label>
              <div className="grid grid-cols-2 gap-2">
                {['cash', 'mpesa'].map(m => (
                  <button key={m} type="button"
                    onClick={() => setReceiptForm({ ...receiptForm, payment_method: m })}
                    className={`py-2.5 rounded-lg text-sm font-medium capitalize border ${receiptForm.payment_method === m ? 'bg-green-600 text-white border-green-600' : 'bg-white text-gray-600 border-gray-300'}`}>
                    {m === 'mpesa' ? 'M-Pesa' : 'Cash'}
                  </button>
                ))}
              </div>
            </div>


            {receiptError && <p className="text-sm text-red-600 mb-3">{receiptError}</p>}
            <button onClick={handleCollectReceipt}
              disabled={collectingReceipt || !receiptForm.account_id || !receiptForm.amount}
              className="w-full bg-green-600 text-white py-3 rounded-xl font-semibold disabled:opacity-50">
              {collectingReceipt ? 'Recording...' : 'Record Payment'}
            </button>
          </div>
        </div>
      )}


    </div>
  );
}
