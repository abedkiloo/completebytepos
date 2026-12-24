import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Menu,
  ChevronDown,
  LogOut,
  Settings,
  User as UserIcon,
  Search,
  X,
  LayoutDashboard,
  Package,
  FolderTree,
  Barcode,
  QrCode,
  BarChart3,
  Scale,
  ArrowLeftRight,
  Factory,
  ShoppingCart,
  Briefcase,
  DollarSign,
  Users as UsersIcon,
  FileText,
  CreditCard,
  Calendar,
  Boxes,
  PieChart,
  ScrollText,
  CheckCircle2,
  ClipboardCheck,
  Receipt,
  TrendingDown,
  TrendingUp,
  ShieldCheck,
  KeyRound,
  Building2,
  Calculator,
  SlidersHorizontal,
  MessageSquareText,
  UserCog,
  Palette,
  NotebookPen,
  Star,
  Wallet,
  Banknote,
  MapPin,
  Phone,
  Newspaper,
  Inbox,
  Warehouse,
} from 'lucide-react';

import { modulesAPI, storeSettingsAPI } from '../../services/api';
import BranchSelector from '../BranchSelector/BranchSelector';
import { Button } from '../ui/button';
import { Separator } from '../ui/separator';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { cn } from '../../lib/cn';
import { canSeeNavItem, buildNavContext } from '../../utils/navAccess';
import { normalizeModuleSettings, readCachedModules } from '../../utils/moduleCache';
import { clearAuthState, logoutLocally, clearSessionTeardownFlag } from '../../utils/authSession';
import { isManagerOrAdminFromStorage } from '../../utils/roleAccess';
import { stopIdleSessionWatch } from '../../utils/sessionIdle';
import { cacheStoreSettings } from '../../utils/storeSettingsCache';
import { resolveStoreName } from '../../utils/storeBranding';
import { useStoreSettings } from '../../hooks/useStoreSettings';
import BrandMark from '../Shared/BrandMark';
import { useNavBadgeCounts } from '../../hooks/useNavBadgeCounts';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { navBadgeCountForItem } from '../../utils/navBadges';
import { filterNavSections, normalizeNavQuery } from '../../utils/navSearch';
import { Input } from '../ui/input';
import NavCountBadge from './NavCountBadge';

/** Short debounce: filter is in-memory only (no API). */
const NAV_SEARCH_DEBOUNCE_MS = 120;

/**
 * Navigation tree.
 *
 * Defined once, rendered everywhere — replaces the old approach of writing
 * each link twice (once for the inline sidebar and once for the hover popout).
 * Visibility is computed at render time via the module-settings predicates,
 * so adding/removing a section is now a one-line change in this array.
 *
 * Each entry:
 *  - `id`      — used as the expand/hover state key
 *  - `label`   — section header
 *  - `module`  — backend module name; section hidden when module disabled
 *  - `items`   — leaf links. Optional `feature` is checked against module
 *                feature flags. Optional `requireSuperAdmin` gates by role.
 */
export const NAV_SECTIONS = [
  {
    id: 'main',
    label: 'Main',
    items: [
      { to: '/', label: 'Dashboard', icon: LayoutDashboard },
      {
        to: '/daily-notes',
        label: 'Daily notes',
        icon: NotebookPen,
        module: 'daily_notes',
        permission: ['daily_notes', 'view'],
        anyPermission: [
          ['daily_notes', 'view'],
          ['sales', 'view'],
          ['pos', 'view'],
        ],
      },
      {
        to: '/appraisals',
        label: 'Target delivery',
        icon: Star,
        module: 'appraisals',
        permission: ['appraisals', 'view'],
      },
    ],
  },
  {
    id: 'sales',
    label: 'Sales',
    module: 'sales',
    items: [
      { to: '/pos', label: 'POS', icon: ShoppingCart, feature: ['sales', 'pos'], permission: ['pos', 'view'] },
      { to: '/pos/billing', label: 'Terminal POS', icon: Receipt, feature: ['sales', 'billing_pos'], permission: ['pos', 'view'] },
      { to: '/products', label: 'Products', icon: Package, salesCatalogItem: true, module: 'products', permission: ['products', 'view'] },
      { to: '/categories', label: 'Categories', icon: FolderTree, salesCatalogItem: true, module: 'products', permission: ['categories', 'view'] },
      { to: '/product-attributes', label: 'Sizes, colors & units', icon: Palette, salesCatalogItem: true, module: 'products', permission: ['products', 'view'] },
      { to: '/normal-sale', label: 'Normal Sale', icon: Briefcase, feature: ['sales', 'normal_sale'], permission: ['sales', 'create'] },
      {
        to: '/sales/daily',
        label: 'Daily Sales',
        icon: Calendar,
        feature: ['sales', 'daily_sales'],
        permission: ['sales', 'daily_sales'],
        dailySalesAccess: true,
      },
      { to: '/sales', label: 'Sales History', icon: DollarSign, feature: ['sales', 'sales_history'], permission: ['sales', 'view'] },
      {
        to: '/sales/approvals',
        label: 'Approve sales',
        icon: CheckCircle2,
        permission: ['sales', 'approve'],
        anyPermission: [
          ['sales', 'approve'],
          ['debt_management', 'approve'],
        ],
      },
    ],
  },
  {
    id: 'field',
    label: 'Field',
    items: [
      {
        to: '/sales/field',
        label: 'Field orders',
        icon: MapPin,
        permission: ['dispatch', 'view'],
      },
      {
        to: '/sales/field-loads',
        label: 'Field loads',
        icon: Boxes,
        permission: ['agents', 'field_load'],
        feature: ['sales', 'field_load'],
      },
    ],
  },
  {
    id: 'customers',
    label: 'Customers',
    module: 'customers',
    items: [
      { to: '/customers', label: 'Customers', icon: UsersIcon, permission: ['customers', 'view'] },
      {
        to: '/customers/call-book',
        label: 'Call centre',
        icon: Phone,
        permission: ['customers', 'call_book'],
        feature: ['customers', 'call_book'],
      },
      {
        to: '/customers/debt',
        label: 'Debt Management',
        icon: Wallet,
        permission: ['debt_management', 'view'],
      },
      {
        to: '/customers/payments',
        label: 'Payments trail',
        icon: Banknote,
        permission: ['debt_management', 'payments_trail'],
      },
      {
        to: '/sms-templates',
        label: 'SMS templates',
        icon: MessageSquareText,
        permission: ['messaging', 'view'],
      },
    ],
  },
  {
    id: 'employees',
    label: 'Employees',
    module: 'employees',
    items: [
      { to: '/employees', label: 'Employees', icon: UserCog, feature: ['employees', 'employee_management'], permission: ['employees', 'view'] },
      { to: '/employees/leave', label: 'Leave', icon: Calendar, feature: ['employees', 'leave_requests'], permission: ['employees', 'leave_request'] },
      {
        to: '/employees/leave/settings',
        label: 'Leave settings',
        icon: Calendar,
        feature: ['employees', 'leave_requests'],
        requireAdminSettings: true,
      },
      {
        to: '/payroll',
        label: 'Payroll',
        icon: Wallet,
        module: 'payroll',
        feature: ['payroll', 'payroll_runs'],
        anyPermission: [
          ['payroll', 'view'],
          ['payroll', 'view_own'],
        ],
      },
    ],
  },
  {
    id: 'inventory',
    label: 'Inventory',
    module: 'products',
    items: [
      { to: '/products', label: 'Products', icon: Package, permission: ['products', 'view'] },
      { to: '/categories', label: 'Categories', icon: FolderTree, permission: ['categories', 'view'] },
      { to: '/product-attributes', label: 'Sizes, colors & units', icon: Palette, permission: ['products', 'view'] },
      { to: '/barcodes', label: 'Print Barcode', icon: Barcode, module: 'barcodes', permission: ['barcodes', 'view'] },
      { to: '/barcodes', label: 'Print QR Code', icon: QrCode, module: 'barcodes', permission: ['barcodes', 'view'] },
    ],
  },
  {
    id: 'stock',
    label: 'Stock',
    module: 'stock',
    items: [
      { to: '/inventory?view=movements', label: 'Manage Stock', icon: BarChart3, feature: ['stock', 'manage_stock'], permission: ['inventory', 'view'] },
      { to: '/inventory?action=adjust', label: 'Stock adjustment', icon: Scale, feature: ['stock', 'stock_adjustments'], permission: ['inventory', 'update'] },
      { to: '/inventory?action=transfer', label: 'Stock Transfer', icon: ArrowLeftRight, feature: ['stock', 'stock_transfers'], permission: ['inventory', 'update'] },
      {
        to: '/inventory/checkpoints',
        label: 'Stock checkpoints',
        icon: ClipboardCheck,
        permission: ['inventory', 'manage'],
      },
    ],
  },
  {
    id: 'store',
    label: 'Store',
    module: 'store',
    items: [
      { to: '/store', label: 'Store stock', icon: Warehouse, feature: ['store', 'store_stock'], permission: ['store', 'view'], match: 'store-stock' },
      { to: '/store?view=receive', label: 'Receive into store', icon: Package, feature: ['store', 'store_receive'], permission: ['store', 'receive'], match: 'view=receive' },
      { to: '/store?view=requests', label: 'Requests', icon: Inbox, module: 'sales', feature: ['store', 'store_requests'], permission: ['store', 'view'], match: 'view=requests' },
      { to: '/store?view=send', label: 'Send from store', icon: ArrowLeftRight, module: 'sales', feature: ['store', 'store_dispatch'], permission: ['store', 'count'], match: 'view=send' },
      { to: '/store?view=transit', label: 'In transit', icon: ArrowLeftRight, module: 'sales', feature: ['store', 'store_dispatch'], permission: ['store', 'view'], match: 'view=transit' },
      { to: '/store?view=shop-receive', label: 'Shop receive', icon: ClipboardCheck, module: 'sales', feature: ['store', 'store_dispatch'], permission: ['store', 'confirm'], match: 'view=shop-receive' },
      { to: '/store?view=returns', label: 'Return to store', icon: Scale, module: 'sales', feature: ['store', 'store_returns'], permission: ['store', 'confirm'], match: 'view=returns' },
      { to: '/store?view=reports', label: 'Store vs shop', icon: BarChart3, feature: ['store', 'store_reports'], permission: ['store', 'view'], match: 'view=reports' },
    ],
  },
  {
    id: 'suppliers',
    label: 'Suppliers',
    module: 'suppliers',
    items: [
      { to: '/suppliers', label: 'Suppliers', icon: Factory, permission: ['suppliers', 'view'] },
    ],
  },
  {
    id: 'invoicing',
    label: 'Invoicing',
    module: 'invoicing',
    items: [
      { to: '/invoices', label: 'Invoices', icon: FileText, permission: ['invoicing', 'view'] },
    ],
  },
  {
    id: 'reports',
    label: 'Reports',
    module: 'reports',
    items: [
      { to: '/reports?report=sales', label: 'Sales Summary', icon: BarChart3, match: 'report=sales', permission: ['reports', 'view'] },
      { to: '/reports?report=sales-by-person', label: 'Sales by staff', icon: UsersIcon, match: 'report=sales-by-person', permission: ['reports', 'view'] },
      { to: '/reports?report=sales-by-method', label: 'Sales by Payment', icon: CreditCard, match: 'report=sales-by-method', permission: ['reports', 'view'] },
      {
        to: '/sales/daily',
        label: 'Daily Sales',
        icon: Calendar,
        feature: ['sales', 'daily_sales'],
        permission: ['sales', 'daily_sales'],
        dailySalesAccess: true,
      },
      { to: '/reports?report=products', label: 'Product Performance', icon: Boxes, match: 'report=products', permission: ['reports', 'view'] },
      { to: '/reports?report=inventory', label: 'Inventory Overview', icon: PieChart, match: 'report=inventory', permission: ['reports', 'view'] },
      { to: '/reports?report=stock-valuation', label: 'Stock valuation', icon: Package, match: 'report=stock-valuation', permission: ['reports', 'view'] },
      {
        to: '/reports?report=trading-profit',
        label: 'Trading profit',
        icon: TrendingUp,
        match: 'report=trading-profit',
        module: 'reports',
        feature: ['reports', 'trading_profit'],
        permission: ['reports', 'profit'],
      },
      { to: '/audit-log', label: 'Audit log', icon: ScrollText, managerOnly: true, permission: ['reports', 'view'] },
      { to: '/pending-approvals', label: 'Pending approvals', icon: ClipboardCheck, managerOnly: true, permission: ['reports', 'view'] },
    ],
  },
  {
    id: 'accounting',
    label: 'Finance & Accounts',
    module: 'accounting',
    items: [
      { to: '/accounting', label: 'Accounting', icon: Calculator, permission: ['accounting', 'view'] },
      {
        to: '/expenses',
        label: 'Expenses',
        icon: TrendingDown,
        module: 'expenses',
        permission: ['expenses', 'view'],
        anyPermission: [
          ['expenses', 'view'],
          ['expenses', 'claim'],
        ],
      },
      { to: '/expenses/categories', label: 'Expense Categories', icon: FolderTree, module: 'expenses', permission: ['expenses', 'view'] },
      { to: '/income', label: 'Income', icon: TrendingUp, module: 'income', permission: ['income', 'view'] },
    ],
  },
  {
    id: 'website',
    label: 'Website',
    items: [
      { to: '/website/blog', label: 'Blog posts', icon: Newspaper, permission: ['website', 'manage'] },
      { to: '/website/enquiries', label: 'Enquiries', icon: Inbox, permission: ['website', 'manage'] },
    ],
  },
  {
    id: 'settings',
    label: 'Settings',
    module: 'settings',
    items: [
      { to: '/users', label: 'User Management', icon: UsersIcon, feature: ['settings', 'user_management'], requireAdminSettings: true, permission: ['users', 'view'] },
      { to: '/roles', label: 'Role Management', icon: ShieldCheck, feature: ['settings', 'role_management'], requireAdminSettings: true, permission: ['roles', 'view'] },
      { to: '/module-settings', label: 'Module Settings', icon: KeyRound, requireAdminSettings: true, permission: ['modules', 'view'] },
      { to: '/system-settings', label: 'System Settings', icon: SlidersHorizontal, requireAdminSettings: true, permission: ['settings', 'view'] },
      { to: '/sms-templates', label: 'SMS templates', icon: MessageSquareText, requireAdminSettings: true, permission: ['messaging', 'view'] },
      { to: '/branches', label: 'Branch Management', icon: Building2, requireAdminSettings: true, permission: ['settings', 'manage'] },
    ],
  },
];

const Layout = ({ children }) => {
  const location = useLocation();
  const navigate = useNavigate();

  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== 'undefined' && window.innerWidth >= 1024
  );
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' && window.innerWidth < 1024
  );
  const [moduleSettings, setModuleSettings] = useState(() => readCachedModules());
  const [loadingModules, setLoadingModules] = useState(
    () => Object.keys(readCachedModules()).length === 0
  );
  // Initially everything collapsed except the most-used section to reduce
  // visual noise. Cashiers can pop sections open as they need them.
  const [expanded, setExpanded] = useState({ sales: true, inventory: true });
  const [navTick, setNavTick] = useState(0);
  const [navQuery, setNavQuery] = useState('');
  const debouncedNavQuery = useDebouncedValue(navQuery, NAV_SEARCH_DEBOUNCE_MS);
  const { settings: brandingSettings } = useStoreSettings();
  const storeName = resolveStoreName(brandingSettings);

  useEffect(() => {
    document.title = storeName;
  }, [storeName]);

  // Read user once per mount, not on every render (the original re-parsed the
  // localStorage JSON on every commit which broke dependency arrays). Stable
  // identity = stable hook deps.
  const user = useMemo(
    () => JSON.parse(localStorage.getItem('user') || '{}'),
    []
  );
  const userProfile = useMemo(() => {
    try {
      const stored = JSON.parse(localStorage.getItem('profile') || 'null');
      return stored || user.profile || {};
    } catch {
      return user.profile || {};
    }
  }, [user]);
  const isSuperAdmin =
    user?.is_superuser ||
    userProfile.role === 'super_admin' ||
    userProfile.is_super_admin ||
    userProfile.custom_role?.name === 'Super Admin';
  const isManagerOrAdmin = isManagerOrAdminFromStorage();

  const loadModuleSettings = useCallback(async () => {
    try {
      const response = await modulesAPI.list();
      const flat = normalizeModuleSettings(response.data || {});
      setModuleSettings(flat);
      localStorage.setItem('enabled_modules', JSON.stringify(flat));
    } catch {
      const cached = readCachedModules();
      if (Object.keys(cached).length > 0) {
        setModuleSettings(cached);
      }
    } finally {
      setLoadingModules(false);
    }
  }, []);

  const loadStoreSettings = useCallback(async () => {
    try {
      const response = await storeSettingsAPI.get();
      cacheStoreSettings(response.data);
      window.dispatchEvent(new CustomEvent('storeSettingsUpdated', { detail: response.data }));
    } catch {
      /* use cached defaults */
    }
  }, []);

  useEffect(() => {
    loadModuleSettings();
    loadStoreSettings();
  }, [loadModuleSettings, loadStoreSettings]);

  useEffect(() => {
    const onModulesUpdated = (event) => {
      const flat = normalizeModuleSettings(event.detail || {});
      setModuleSettings(flat);
      setLoadingModules(false);
    };
    const onStoreSettingsUpdated = () => {
      setNavTick((t) => t + 1);
    };
    window.addEventListener('moduleSettingsUpdated', onModulesUpdated);
    window.addEventListener('storeSettingsUpdated', onStoreSettingsUpdated);
    return () => {
      window.removeEventListener('moduleSettingsUpdated', onModulesUpdated);
      window.removeEventListener('storeSettingsUpdated', onStoreSettingsUpdated);
    };
  }, []);

  // Keep sidebar in sync with viewport size. < 1024 px = mobile; sidebar is
  // a drawer that overlays content. >= 1024 px = desktop; sidebar is pinned.
  useEffect(() => {
    const handleResize = () => {
      const mobile = window.innerWidth < 1024;
      setIsMobile(mobile);
      setSidebarOpen(!mobile);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Prevent background scroll bleed while the mobile drawer is open (iOS-safe).
  useEffect(() => {
    if (!isMobile || !sidebarOpen) {
      document.body.classList.remove('nav-drawer-open');
      return undefined;
    }

    const scrollY = window.scrollY;
    document.body.classList.add('nav-drawer-open');
    document.body.style.position = 'fixed';
    document.body.style.top = `-${scrollY}px`;
    document.body.style.left = '0';
    document.body.style.right = '0';
    document.body.style.width = '100%';

    return () => {
      document.body.classList.remove('nav-drawer-open');
      document.body.style.position = '';
      document.body.style.top = '';
      document.body.style.left = '';
      document.body.style.right = '';
      document.body.style.width = '';
      window.scrollTo(0, scrollY);
    };
  }, [isMobile, sidebarOpen]);

  const navCtx = useMemo(
    () => buildNavContext(moduleSettings, loadingModules),
    [moduleSettings, loadingModules]
  );

  const itemVisible = useCallback(
    (item, sectionId) => canSeeNavItem(item, sectionId, navCtx),
    [navCtx, navTick]
  );

  const isActive = useCallback(
    (item) => {
      if (item.match === 'store-stock') {
        return location.pathname === '/store' && !location.search.includes('view=');
      }
      if (item.match) {
        return location.pathname.startsWith(item.to.split('?')[0]) &&
          location.search.includes(item.match);
      }
      // Strip query string for plain matches so `/inventory?view=movements`
      // and `/inventory` both count as active on /inventory.
      const path = item.to.split('?')[0];
      return location.pathname === path;
    },
    [location]
  );

  const toggleSection = (id) =>
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));

  const handleLogout = async () => {
    try {
      stopIdleSessionWatch();
      await logoutLocally();
    } catch (e) {
      clearAuthState();
    } finally {
      clearSessionTeardownFlag();
      navigate('/login');
    }
  };

  const handleNavClick = () => {
    // Collapse the drawer after a navigation on mobile/tablet.
    if (isMobile) setSidebarOpen(false);
  };

  // Filter out empty sections (module off, all items hidden) so we don't
  // render a meaningless collapsed header.
  const visibleSections = useMemo(
    () =>
      NAV_SECTIONS.map((section) => ({
        ...section,
        visibleItems: section.items.filter((item) => itemVisible(item, section.id)),
      }))
        .filter(
          (section) =>
            (!section.module || navCtx.isModuleEnabled(section.module)) &&
            section.visibleItems.length > 0
        ),
    [itemVisible, navCtx]
  );

  // Search runs only over already-visible items (permissions already applied).
  // Empty query returns the same array reference — no extra work / re-renders.
  const displaySections = useMemo(
    () => filterNavSections(visibleSections, debouncedNavQuery),
    [visibleSections, debouncedNavQuery]
  );
  const navSearchActive = Boolean(normalizeNavQuery(debouncedNavQuery));

  const navBadgeCounts = useNavBadgeCounts();

  // On mobile, expand the section that contains the active route.
  useEffect(() => {
    if (!isMobile || navSearchActive) return;
    const activeSection = visibleSections.find((section) =>
      section.visibleItems.some((item) => isActive(item))
    );
    if (activeSection) {
      setExpanded((prev) => ({ ...prev, [activeSection.id]: true }));
    }
  }, [isMobile, location.pathname, location.search, visibleSections, isActive, navSearchActive]);

  const handleNavSearchKeyDown = (e) => {
    if (e.key === 'Escape' && navQuery) {
      e.preventDefault();
      setNavQuery('');
    }
  };

  return (
    <div className="flex h-[100dvh] max-h-[100dvh] flex-col overflow-hidden bg-background">
      {/* Top bar */}
      <header className="sticky top-0 z-40 flex h-14 min-w-0 items-center gap-2 border-b bg-background px-2 sm:gap-3 sm:px-4">
        <Button
          variant="ghost"
          size="icon"
          className="lg:hidden"
          onClick={() => setSidebarOpen((v) => !v)}
          aria-label="Toggle navigation"
        >
          <Menu className="h-5 w-5" />
        </Button>

        <Link to="/" className="flex min-w-0 shrink items-center gap-2">
          <BrandMark className="h-9 w-9" name={storeName} />
          <span className="hidden min-w-0 sm:flex sm:flex-col">
            <span className="brand-wordmark text-[11px] leading-none">OMUWENGA</span>
            <span className="mt-0.5 truncate text-xs font-medium text-muted-foreground">
              {storeName}
            </span>
          </span>
        </Link>

        <div className="ml-auto flex min-w-0 shrink-0 items-center gap-1 sm:gap-2">
          {isManagerOrAdmin && <BranchSelector showAllOption={isSuperAdmin} compact />}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                className="flex h-10 items-center gap-2 px-2"
                aria-label="User menu"
              >
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-primary-foreground text-sm font-semibold">
                  {user.username?.[0]?.toUpperCase() || 'U'}
                </span>
                <span className="hidden text-sm font-medium sm:inline">
                  {user.username || 'Admin'}
                </span>
                <ChevronDown className="hidden h-4 w-4 text-muted-foreground sm:inline" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel className="flex flex-col">
                <span>{user.username || 'Admin'}</span>
                {user.email && (
                  <span className="text-xs font-normal text-muted-foreground">{user.email}</span>
                )}
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled>
                <UserIcon className="h-4 w-4" />
                My Profile
              </DropdownMenuItem>
              <DropdownMenuItem disabled>
                <Settings className="h-4 w-4" />
                Settings
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={handleLogout} className="text-destructive focus:text-destructive">
                <LogOut className="h-4 w-4" />
                Log out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Backdrop for mobile drawer */}
        {isMobile && sidebarOpen && (
          <div
            className="fixed inset-0 top-14 z-30 bg-black/40 lg:hidden"
            onClick={() => setSidebarOpen(false)}
            onTouchMove={(e) => e.preventDefault()}
            aria-hidden="true"
          />
        )}

        {/* Sidebar */}
        <aside
          className={cn(
            'fixed bottom-0 left-0 top-14 z-40 flex w-[min(100vw-3rem,16rem)] shrink-0 flex-col border-r bg-background pb-[env(safe-area-inset-bottom)] transition-transform duration-200 lg:static lg:inset-auto lg:w-64 lg:translate-x-0',
            sidebarOpen ? 'translate-x-0' : '-translate-x-full'
          )}
          aria-label="Primary navigation"
        >
          <div className="shrink-0 border-b p-3">
            <label className="sr-only" htmlFor="nav-module-search">
              Search modules
            </label>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id="nav-module-search"
                type="search"
                value={navQuery}
                onChange={(e) => setNavQuery(e.target.value)}
                onKeyDown={handleNavSearchKeyDown}
                placeholder="Search modules…"
                className="h-9 pl-8 pr-8"
                autoComplete="off"
                spellCheck={false}
              />
              {navQuery ? (
                <button
                  type="button"
                  className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                  onClick={() => setNavQuery('')}
                  aria-label="Clear module search"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
          </div>
          <nav className="app-scroll-region min-h-0 flex-1 p-3">
            <div className="flex flex-col gap-1">
              {displaySections.length === 0 ? (
                <p className="px-2 py-3 text-sm text-muted-foreground">
                  No modules match “{normalizeNavQuery(debouncedNavQuery)}”.
                </p>
              ) : (
                displaySections.map((section, idx) => (
                  <NavSection
                    key={section.id}
                    section={section}
                    expanded={navSearchActive || !!expanded[section.id]}
                    onToggle={() => toggleSection(section.id)}
                    isActive={isActive}
                    onNavigate={handleNavClick}
                    showDivider={idx < displaySections.length - 1}
                    navBadgeCounts={navBadgeCounts}
                    forceOpen={navSearchActive}
                  />
                ))
              )}
            </div>
          </nav>
        </aside>

        {/* Main content area */}
        <main className="app-scroll-region app-surface min-h-0 min-w-0 flex-1">
          {children}
        </main>
      </div>
    </div>
  );
};

const NavSection = ({
  section,
  expanded,
  onToggle,
  isActive,
  onNavigate,
  showDivider,
  navBadgeCounts,
  forceOpen = false,
}) => (
  <div className="flex flex-col">
    <button
      type="button"
      onClick={forceOpen ? undefined : onToggle}
      disabled={forceOpen}
      className={cn(
        'flex h-10 items-center justify-between rounded-md px-3 text-sm font-semibold',
        'text-muted-foreground hover:bg-accent hover:text-foreground',
        forceOpen && 'cursor-default opacity-100'
      )}
      aria-expanded={expanded}
    >
      <span>{section.label}</span>
      <ChevronDown
        className={cn(
          'h-4 w-4 transition-transform duration-150',
          expanded ? 'rotate-0' : '-rotate-90'
        )}
      />
    </button>

    {expanded && (
      <div className="mt-1 flex flex-col gap-0.5">
        {section.visibleItems.map((item) => (
          <NavItem
            key={`${section.id}-${item.to}-${item.label}`}
            item={item}
            isActive={isActive}
            onNavigate={onNavigate}
            badgeCount={navBadgeCountForItem(item, navBadgeCounts)}
          />
        ))}
      </div>
    )}

    {showDivider && <Separator className="my-2" />}
  </div>
);

const NavItem = ({ item, isActive, onNavigate, badgeCount = 0 }) => {
  const Icon = item.icon;
  const active = isActive(item);
  return (
    <Link
      to={item.to}
      onClick={onNavigate}
      className={cn(
        'pos-target flex min-h-[44px] items-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors',
        active
          ? 'bg-primary/10 text-primary'
          : 'text-foreground/80 hover:bg-accent hover:text-foreground'
      )}
      aria-current={active ? 'page' : undefined}
    >
      {Icon && <Icon className="h-4 w-4 shrink-0" />}
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      <NavCountBadge count={badgeCount} />
    </Link>
  );
};

export default Layout;
