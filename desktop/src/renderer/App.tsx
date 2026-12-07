import { useEffect, useState } from 'react';
import { Routes, Route, NavLink, useLocation, Navigate } from 'react-router-dom';
import {
  LayoutDashboard, Gauge, Users, DollarSign,
  CreditCard, Receipt, BarChart3, Settings, Droplets, Truck,
  WalletCards, ClipboardCheck,
} from 'lucide-react';
import { getStaleShifts, getTanks, stationLogoUrl } from './services/api';
import { isLowStock } from '../../../shared/ui/TankLowStock';
import { Notifications } from '../../../shared/ui/Notify';
import Dashboard from './pages/Dashboard';
import Shifts from './pages/Shifts';
import ShiftDetail from './pages/ShiftDetail';
import Employees from './pages/Employees';
import FuelPricing from './pages/FuelPricing';
import Expenses from './pages/Expenses';
import CreditAccounts from './pages/CreditAccounts';
import CustomerInvoices from './pages/CustomerInvoices';
import TankStock from './pages/TankStock';
import Reports from './pages/Reports';
import Suppliers from './pages/Suppliers';
import SettingsPage from './pages/Settings';
import Payroll from './pages/Payroll';
import EmployeePay from './pages/EmployeePay';
import EmployeeVariances from './pages/EmployeeVariances';
import Corrections from './pages/Corrections';
import Customers from './pages/Customers';

const navGroups = [
  { title: 'Daily', items: [
    { to: '/', icon: LayoutDashboard, label: 'Today' },
    { to: '/shifts', icon: Gauge, label: 'Shifts' },
    { to: '/expenses', icon: Receipt, label: 'Expenses' },
    { to: '/customers', icon: CreditCard, label: 'Customers' },
  ] },
  { title: 'Staff', items: [
    { to: '/employees', icon: Users, label: 'Employees' },
    { to: '/payroll', icon: WalletCards, label: 'Payroll' },
  ] },
  { title: 'Stock', items: [
    { to: '/tank-stock', icon: Droplets, label: 'Stock' },
    { to: '/suppliers', icon: Truck, label: 'Suppliers' },
    { to: '/fuel-pricing', icon: DollarSign, label: 'Prices' },
  ] },
  { title: 'Office', items: [
    { to: '/reports', icon: BarChart3, label: 'Reports' },
    { to: '/corrections', icon: ClipboardCheck, label: 'Corrections' },
    { to: '/settings', icon: Settings, label: 'Settings' },
  ] },
];

const STALE_SHIFT_POLL_MS = 2 * 60 * 1000;

export default function App() {
  const location = useLocation();
  const [staleShiftCount, setStaleShiftCount] = useState(0);
  const [lowTankCount, setLowTankCount] = useState(0);
  const [logoFailed, setLogoFailed] = useState(false);

  useEffect(() => {
    let live = true;
    const check = () => {
      getStaleShifts()
        .then((res) => { if (live) setStaleShiftCount(res.data.data.count); })
        .catch(() => {});
      // Tanks below their order level (M7).
      getTanks()
        .then((res) => { if (live) setLowTankCount((res.data.data || []).filter(isLowStock).length); })
        .catch(() => {});
    };
    check();
    const timer = setInterval(check, STALE_SHIFT_POLL_MS);
    return () => { live = false; clearInterval(timer); };
  }, []);

  return (
    <div className="flex h-screen bg-gray-100">
      <Notifications />
      {/* Sidebar */}
      <aside className="w-56 bg-gray-900 text-white flex flex-col flex-shrink-0">
        <div className="p-3 border-b border-gray-700">
          {/* The station's logo (M8), on white so its colours show; the name if it cannot load. */}
          {logoFailed ? (
            <>
              <h1 className="text-xl font-bold text-blue-400">NexGen</h1>
              <p className="text-xs text-gray-400 mt-0.5">Petrol Station Manager</p>
            </>
          ) : (
            // A fixed box, so the menu never jumps when the logo arrives on a slow PC.
            <div className="flex h-[69px] items-center justify-center rounded-md bg-white px-2 py-1.5">
              <img src={stationLogoUrl()} alt="NexGen" className="h-full w-full object-contain" onError={() => setLogoFailed(true)} />
            </div>
          )}
        </div>
        <nav className="flex-1 py-2 px-2 overflow-y-auto">
          {navGroups.map(({ title, items }) => (
          <div key={title} className="mb-1">
            <p className="px-3 pt-3 pb-1 text-[11px] font-bold uppercase tracking-wider text-gray-400">{title}</p>
          {items.map(({ to, icon: Icon, label }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                `flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors ${
                  isActive
                    || (to === '/customers' && /^\/(credit-accounts|customer-invoices)/.test(location.pathname))
                    || (to === '/settings' && location.pathname.startsWith('/pumps'))
                    ? 'bg-blue-600 text-white font-semibold'
                    : 'text-gray-200 hover:bg-gray-800 hover:text-white'
                }`
              }
            >
              <Icon size={18} />
              <span className="flex-1">{label}</span>
              {to === '/shifts' && staleShiftCount > 0 && (
                <span
                  title={`${staleShiftCount} open shift${staleShiftCount === 1 ? '' : 's'} past the stale-shift warning threshold`}
                  className="rounded-full bg-amber-500 px-1.5 py-0.5 text-xs font-semibold leading-none text-gray-900"
                >
                  {staleShiftCount}
                </span>
              )}
              {to === '/tank-stock' && lowTankCount > 0 && (
                <span
                  title={`${lowTankCount} tank${lowTankCount === 1 ? '' : 's'} below the order level`}
                  className="rounded-full bg-red-500 px-1.5 py-0.5 text-xs font-semibold leading-none text-white"
                >
                  {lowTankCount}
                </span>
              )}
            </NavLink>
          ))}
          </div>
          ))}
        </nav>
        <div className="p-3 border-t border-gray-700 text-xs text-gray-500">
          v1.0.0
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto">
        <div className="p-6">
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/shifts" element={<Shifts />} />
            <Route path="/shifts/:id" element={<ShiftDetail />} />
            <Route path="/pumps" element={<Navigate to="/settings?tab=pumps" replace />} />
            <Route path="/employees" element={<Employees />} />
            <Route path="/employees/:id" element={<Employees />} />
            <Route path="/employees/:id/variances" element={<EmployeeVariances />} />
            <Route path="/payroll" element={<Payroll />} />
            <Route path="/employee-pay/:id" element={<EmployeePay />} />
            <Route path="/fuel-pricing" element={<FuelPricing />} />
            <Route path="/expenses" element={<Expenses />} />
            <Route path="/customers" element={<Customers />} />
            <Route path="/credit-accounts" element={<CreditAccounts />} />
            <Route path="/credits" element={<Navigate to="/credit-accounts" replace />} />
            <Route path="/invoices" element={<Navigate to="/customer-invoices" replace />} />
            <Route path="/customer-invoices" element={<CustomerInvoices />} />
            <Route path="/suppliers" element={<Suppliers />} />
            <Route path="/suppliers/:id" element={<Suppliers />} />
            <Route path="/tank-stock" element={<TankStock />} />
            <Route path="/tank-stock/:id" element={<TankStock />} />
            <Route path="/corrections" element={<Corrections />} />
            <Route path="/reports" element={<Reports />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Routes>
        </div>
      </main>
    </div>
  );
}
