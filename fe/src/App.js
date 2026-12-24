import React, { useState, useEffect, Suspense, lazy } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation, Outlet } from 'react-router-dom';
import ToastContainer from './components/Toast/ToastContainer';
import { subscribeToToasts } from './utils/toast';
import { PageLoading } from './components/page';
import {
  getPersonaFromStorage,
  isAdminOrSuperAdminFromStorage,
  isSuperAdminFromStorage,
} from './utils/navAccess';
import { authAPI } from './services/api';
import { canAccessRoute, persistMeResponse } from './utils/roleAccess';
import { storedMustChangePassword } from './utils/authSession';
import { normalizeModuleSettings, readCachedModules } from './utils/moduleCache';
import SetupGate from './components/Installation/SetupGate';
import AppLayout from './components/Layout/AppLayout';
import PendingTasksOnLogin from './components/DailyNotes/PendingTasksOnLogin';
import StickyNotesGate from './components/DailyNotes/StickyNotesGate';
import AppraisalGreeting from './components/Appraisals/AppraisalGreeting';
import { fetchSetupStatus } from './utils/setupStatus';
import './styles/responsive.css';
import './styles/transitions.css';
import './styles/mobile-fixes.css';
import './styles/app-shell-mobile.css';
import './styles/forms-compact.css';

const Login = lazy(() => import('./components/Auth/Login'));
const ChangePassword = lazy(() => import('./components/Auth/ChangePassword'));
const Dashboard = lazy(() => import('./components/Dashboard/Dashboard'));
const POS = lazy(() => import('./components/POS/v2/POSPage'));
const BillingPOS = lazy(() => import('./components/POS/billing/BillingPOSPage'));
const Products = lazy(() => import('./components/Products/Products'));
const Categories = lazy(() => import('./components/Categories/Categories'));
const ProductAttributes = lazy(() => import('./components/Products/ProductAttributes'));
const Sales = lazy(() => import('./components/Sales/Sales'));
const FieldSales = lazy(() => import('./components/Sales/FieldSalesPage'));
const FieldLoadsPage = lazy(() => import('./components/Sales/FieldLoadsPage'));
const DailySales = lazy(() => import('./components/Sales/DailySalesPage'));
const CustomerDailyDetail = lazy(() => import('./components/Sales/CustomerDailyDetailPage'));
const RecordPastSale = lazy(() => import('./components/Sales/RecordPastSale'));
const Inventory = lazy(() => import('./components/Inventory/Inventory'));
const StoreWarehouse = lazy(() => import('./components/Store/StoreWarehouse'));
const StockCheckpoints = lazy(() => import('./components/Inventory/StockCheckpointsPage'));
const Barcodes = lazy(() => import('./components/Barcodes/Barcodes'));
const Reports = lazy(() => import('./components/Reports/Reports'));
const AuditLogPage = lazy(() => import('./components/AuditLog/AuditLogPage'));
const PendingApprovalsPage = lazy(() => import('./components/Approvals/PendingApprovalsPage'));
const SaleApprovalsPage = lazy(() => import('./components/Sales/SaleApprovalsPage'));
const Expenses = lazy(() => import('./components/Expenses/Expenses'));
const ExpenseCategories = lazy(() => import('./components/Expenses/ExpenseCategories'));
const Income = lazy(() => import('./components/Income/Income'));
const Accounting = lazy(() => import('./components/Accounting/Accounting'));
const Users = lazy(() => import('./components/Users/Users'));
const Roles = lazy(() => import('./components/Roles/Roles'));
const Customers = lazy(() => import('./components/Customers/Customers'));
const CallBookPage = lazy(() => import('./components/Customers/CallBookPage'));
const CustomerDetail = lazy(() => import('./components/Customers/CustomerDetailPage'));
const DebtManagement = lazy(() => import('./components/Customers/DebtManagementPage'));
const PaymentsTrail = lazy(() => import('./components/Customers/PaymentsTrailPage'));
const Suppliers = lazy(() => import('./components/Suppliers/Suppliers'));
const Employees = lazy(() => import('./components/Employees/Employees'));
const LeavePage = lazy(() => import('./components/Employees/LeavePage'));
const LeaveSettingsPage = lazy(() => import('./components/Employees/LeaveSettingsPage'));
const DailyNotes = lazy(() => import('./components/DailyNotes/DailyNotes'));
const AppraisalsPage = lazy(() => import('./components/Appraisals/AppraisalsPage'));
const PayrollPage = lazy(() => import('./components/Payroll/PayrollPage'));
const NormalSale = lazy(() => import('./components/NormalSale/NormalSale'));
const ModuleSettings = lazy(() => import('./components/ModuleSettings/ModuleSettings'));
const Invoices = lazy(() => import('./components/Invoices/Invoices'));
const Branches = lazy(() => import('./components/Branches/Branches'));
const BlogPosts = lazy(() => import('./components/Website/BlogPosts'));
const WebsiteEnquiries = lazy(() => import('./components/Website/WebsiteEnquiries'));
const SystemSettings = lazy(() => import('./components/Settings/SystemSettings'));
const SmsTemplatesPage = lazy(() => import('./components/Settings/SmsTemplatesPage'));
const Installation = lazy(() => import('./components/Installation/Installation'));

const ProtectedRoute = () => {
  const location = useLocation();
  const accessToken = localStorage.getItem('access_token');
  const isAuthenticated = accessToken && localStorage.getItem('isAuthenticated') === 'true';
  const [setupChecked, setSetupChecked] = React.useState(false);
  const [needsInstall, setNeedsInstall] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    fetchSetupStatus()
      .then((s) => {
        if (!cancelled) {
          setNeedsInstall(Boolean(s.needs_install));
          setSetupChecked(true);
        }
      })
      .catch(() => {
        if (!cancelled) setSetupChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!setupChecked) {
    return <RouteFallback />;
  }

  if (needsInstall) {
    return <Navigate to="/install" replace />;
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  const mustChangePassword = storedMustChangePassword();
  const onChangePassword = location.pathname === '/change-password';
  if (mustChangePassword && !onChangePassword) {
    return <Navigate to="/change-password" replace />;
  }
  if (!mustChangePassword && onChangePassword) {
    return <Navigate to="/" replace />;
  }
  if (onChangePassword) {
    return <Outlet />;
  }

  const persona = getPersonaFromStorage();
  const isSuperAdmin = isSuperAdminFromStorage();
  const isAdminOrSuperAdmin = isAdminOrSuperAdminFromStorage();
  const moduleSettings = normalizeModuleSettings(readCachedModules());
  if (
    !canAccessRoute(persona, location.pathname, {
      isSuperAdmin,
      isAdminOrSuperAdmin,
      moduleSettings,
    })
  ) {
    return <Navigate to="/" replace />;
  }

  return (
    <>
      <StickyNotesGate />
      <AppraisalGreeting />
      <PendingTasksOnLogin />
      <Outlet />
    </>
  );
};

function AuthBootstrap({ children }) {
  useEffect(() => {
    const token = localStorage.getItem('access_token');
    if (!token || localStorage.getItem('isAuthenticated') !== 'true') return;
    authAPI
      .me()
      .then((res) => persistMeResponse(res.data))
      .catch(() => {});
  }, []);
  return children;
}

function RouteFallback() {
  return (
    <div className="app-surface flex min-h-screen items-center justify-center p-8">
      <div className="w-full max-w-md">
        <PageLoading rows={4} />
      </div>
    </div>
  );
}

function App() {
  const [toasts, setToasts] = useState([]);

  useEffect(() => {
    const unsubscribe = subscribeToToasts((newToast) => {
      setToasts((prev) => [...prev, newToast]);
    });
    return () => unsubscribe();
  }, []);

  const removeToast = (id) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  };

  return (
    <Router>
      <div className="App">
        <AuthBootstrap>
        <ToastContainer toasts={toasts} removeToast={removeToast} />
        <SetupGate>
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            <Route path="/install" element={<Installation />} />
            <Route path="/login" element={<Login />} />
            <Route element={<ProtectedRoute />}>
              <Route path="/change-password" element={<ChangePassword />} />
              {/* Full-screen POS — no sidebar shell */}
              <Route path="/pos" element={<POS />} />
              <Route element={<AppLayout />}>
                <Route path="/" element={<Dashboard />} />
                <Route path="/pos/billing" element={<BillingPOS />} />
                <Route path="/products" element={<Products />} />
                <Route path="/categories" element={<Categories />} />
                <Route path="/product-attributes" element={<ProductAttributes />} />
                <Route path="/sales" element={<Sales />} />
                <Route path="/sales/approvals" element={<SaleApprovalsPage />} />
                <Route path="/sales/field" element={<FieldSales />} />
                <Route path="/sales/field-loads" element={<FieldLoadsPage />} />
                <Route path="/sales/daily" element={<DailySales />} />
                <Route path="/sales/daily/customers/:customerId" element={<CustomerDailyDetail />} />
                <Route path="/sales/record-past" element={<RecordPastSale />} />
                <Route path="/inventory/checkpoints" element={<StockCheckpoints />} />
                <Route path="/inventory" element={<Inventory />} />
                <Route path="/store" element={<StoreWarehouse />} />
                <Route path="/barcodes" element={<Barcodes />} />
                <Route path="/reports" element={<Reports />} />
                <Route path="/audit-log" element={<AuditLogPage />} />
                <Route path="/pending-approvals" element={<PendingApprovalsPage />} />
                <Route path="/expenses" element={<Expenses />} />
                <Route path="/expenses/categories" element={<ExpenseCategories />} />
                <Route path="/accounting" element={<Accounting />} />
                <Route path="/income" element={<Income />} />
                <Route path="/users" element={<Users />} />
                <Route path="/roles" element={<Roles />} />
                <Route path="/customers" element={<Customers />} />
                <Route path="/customers/call-book" element={<CallBookPage />} />
                <Route path="/customers/debt" element={<DebtManagement />} />
                <Route path="/customers/payments" element={<PaymentsTrail />} />
                <Route path="/customers/:customerId" element={<CustomerDetail />} />
                <Route path="/suppliers" element={<Suppliers />} />
                <Route path="/employees" element={<Employees />} />
                <Route path="/employees/leave" element={<LeavePage />} />
                <Route path="/employees/leave/settings" element={<LeaveSettingsPage />} />
                <Route path="/appraisals" element={<AppraisalsPage />} />
                <Route path="/payroll" element={<PayrollPage />} />
                <Route path="/daily-notes" element={<DailyNotes />} />
                <Route path="/normal-sale" element={<NormalSale />} />
                <Route path="/module-settings" element={<ModuleSettings />} />
                <Route path="/system-settings" element={<SystemSettings />} />
                <Route path="/sms-templates" element={<SmsTemplatesPage />} />
                <Route path="/invoices" element={<Invoices />} />
                <Route path="/branches" element={<Branches />} />
                <Route path="/website/blog" element={<BlogPosts />} />
                <Route path="/website/enquiries" element={<WebsiteEnquiries />} />
              </Route>
            </Route>
          </Routes>
        </Suspense>
        </SetupGate>
        </AuthBootstrap>
      </div>
    </Router>
  );
}

export default App;
