/**
 * Role + permission helpers for the three bootstrap personas.
 * Data comes from GET /api/accounts/auth/me/ (stored after login).
 */
import { normalizeModuleSettings, isRichModulePayload } from './moduleCache';
import { readCachedModuleSettings } from './moduleSettingsCache';
import { readCachedStoreSettings } from './storeSettingsCache';
import {
  salesCatalogAccessEnabled,
  userMayEditAnyProductFinancialFieldFromStorage,
} from './productAccess';
import { salesDailyNotesAccessEnabled, userMayOpenDailyNotes } from './dailyNotesAccess';
import { canViewDailySalesFromStorage } from './dailySalesAccess';
import {
  ROUTE_MODULE_MAP,
  PERMISSION_MODULE_ROUTES,
  routesFromPermissionList,
  routePermissionGateForPath,
} from './permissionRoutes';

export { ROUTE_MODULE_MAP, PERMISSION_MODULE_ROUTES as MODULE_ROUTE_PREFIXES };

export const PERSONA = {
  SUPER_ADMIN: 'super_admin',
  MANAGER: 'manager',
  SALES: 'sales',
};

/** All in-app routes (keep in sync with App.js). */
export const APP_ROUTE_PREFIXES = [
  '/',
  '/change-password',
  '/pos',
  '/products',
  '/categories',
  '/product-attributes',
  '/sales',
  '/sales/approvals',
  '/inventory',
  '/inventory/checkpoints',
  '/store',
  '/barcodes',
  '/reports',
  '/audit-log',
  '/pending-approvals',
  '/expenses',
  '/expenses/categories',
  '/accounting',
  '/income',
  '/users',
  '/roles',
  '/customers',
  '/suppliers',
  '/employees',
  '/appraisals',
  '/payroll',
  '/daily-notes',
  '/normal-sale',
  '/module-settings',
  '/system-settings',
  '/invoices',
  '/branches',
  '/website',
];

/** Shop settings — Admin or Super Admin only (not Store Manager). */
const ADMIN_SETTINGS_PREFIXES = [
  '/users',
  '/roles',
  '/module-settings',
  '/system-settings',
  '/branches',
  '/employees/leave/settings',
];

const SUPER_ADMIN_ONLY_PREFIXES = new Set(ADMIN_SETTINGS_PREFIXES);

/**
 * Route prefixes each persona may open.
 * `null` = unrestricted (super admin).
 */
export const ALLOWED_ROUTE_PREFIXES = {
  [PERSONA.SUPER_ADMIN]: null,
  [PERSONA.MANAGER]: APP_ROUTE_PREFIXES.filter((p) => !SUPER_ADMIN_ONLY_PREFIXES.has(p)),
  [PERSONA.SALES]: ['/', '/change-password', '/pos', '/customers'],
};

/**
 * Sales Personnel must still attach an M-Pesa screenshot on Terminal POS.
 *
 * @param {object|null} profile Profile from login. `custom_role.name` is 0–150 characters.
 * @returns {boolean} True for Sales Personnel. A missing profile is false.
 */
export function isSalesPersonnelProfile(profile) {
  if (!profile) return false;
  const customName = profile.custom_role?.name || '';
  return customName === 'Sales Personnel' || profile.role === 'sales';
}

/**
 * M-Pesa/till payment screenshot is required for every checkout role.
 *
 * Managers, cashiers, and Sales Personnel must attach a till or bank
 * confirmation screenshot when collecting M-Pesa now.
 *
 * @returns {boolean} Always true.
 */
export function terminalMpesaScreenshotRequired() {
  return true;
}

export function getStoredAuth() {
  try {
    const user = JSON.parse(localStorage.getItem('user') || 'null');
    const profile = JSON.parse(localStorage.getItem('profile') || 'null');
    const permissions = JSON.parse(localStorage.getItem('permissions') || '[]');
    const enabledModules = JSON.parse(localStorage.getItem('enabled_modules') || '{}');
    return { user, profile, permissions, enabledModules };
  } catch {
    return { user: null, profile: null, permissions: [], enabledModules: {} };
  }
}

export function resolvePersona(mePayload) {
  const profile = mePayload?.profile;
  const user = mePayload?.user;
  const role = profile?.role;
  const customName = profile?.custom_role?.name;
  if (
    mePayload?.is_super_admin ||
    user?.is_superuser ||
    role === 'super_admin' ||
    customName === 'Super Admin'
  ) {
    return PERSONA.SUPER_ADMIN;
  }
  if (role === 'manager' || customName === 'Manager') {
    return PERSONA.MANAGER;
  }
  return PERSONA.SALES;
}

export function getPersonaFromStorage() {
  const { user, profile } = getStoredAuth();
  return resolvePersona({
    user,
    profile,
    is_super_admin:
      user?.is_superuser ||
      profile?.role === 'super_admin' ||
      profile?.is_super_admin,
  });
}

/** Field Sales (or legacy field_sales) — directory scoped to dukas they onboarded. */
export function isFieldSalesFromStorage() {
  const { profile } = getStoredAuth();
  const customName = (profile?.custom_role?.name || '').trim();
  if (customName === 'Field Sales') return true;
  const legacy = (profile?.role || '').trim();
  return legacy === 'field_sales' || legacy === 'field_agent';
}

/** May edit at least one product pricing, cost, or stock field (module settings apply). */
export function userMayEditFinancialFieldsFromStorage() {
  const persona = getPersonaFromStorage();
  return userMayEditAnyProductFinancialFieldFromStorage(
    persona,
    readCachedModuleSettings('products'),
    readCachedStoreSettings()
  );
}

export function isManagerOrAdminFromStorage() {
  const persona = getPersonaFromStorage();
  return persona === PERSONA.SUPER_ADMIN || persona === PERSONA.MANAGER;
}

/**
 * On-click period money totals (Sales history / Payments trail Show total).
 * Grant ``sales.period_totals`` on any role. Super Admin / legacy Admin keep
 * access; Manager / Sales need the Roles checkbox.
 *
 * @returns {boolean} True when the stored permission list includes
 *   ``sales.period_totals``, or the signed-in profile is Super Admin / Admin.
 */
export function userCanViewPeriodTotalsFromStorage() {
  const { permissions, user, profile } = getStoredAuth();
  if (user?.is_superuser) return true;
  if (profile?.is_super_admin) return true;
  if (hasPermission(permissions, 'sales', 'period_totals')) return true;
  // Legacy Admin profiles often ship an empty permission list in storage.
  const legacy = (profile?.role || '').toString().trim();
  return legacy === 'super_admin' || legacy === 'admin';
}

/**
 * Store-wide sales totals (today / week / month / daily tracker for all sellers).
 * Default: Super Admin / Admin / Manager. Sales see only their own sales unless
 * Roles grants sales.view_all (“View other staff sales”).
 */
export function userSeesAllSalesFromStorage() {
  const { permissions, user, profile } = getStoredAuth();
  if (user?.is_superuser) return true;
  if (profile?.is_super_admin) return true;
  const legacy = (profile?.role || '').toString();
  if (legacy === 'super_admin' || legacy === 'admin') return true;
  const roleName = (
    profile?.custom_role?.name
    || profile?.role_display
    || ''
  ).toString().trim();
  if (['Super Admin', 'Admin', 'Administrator', 'Manager'].includes(roleName)) return true;
  if (legacy === 'manager' && !profile?.custom_role) return true;
  return hasPermission(permissions, 'sales', 'view_all');
}

const DELIVERY_HISTORY_ROLES = ['Super Admin', 'Manager', 'Admin', 'Administrator'];

/** Past driver routes and completed stops — managers/admins, or delivery.history. */
export function userMayViewDeliveryHistory(auth) {
  const { permissions, user, profile } = auth || getStoredAuth();
  if (user?.is_superuser) return true;
  if (profile?.is_super_admin) return true;
  const legacy = (profile?.role || '').toString();
  if (legacy === 'super_admin' || legacy === 'admin') return true;
  const roleName = (
    profile?.custom_role?.name
    || profile?.role_display
    || ''
  ).toString().trim();
  if (DELIVERY_HISTORY_ROLES.includes(roleName)) return true;
  return hasPermission(permissions, 'delivery', 'history');
}

export function hasPermission(permissions, module, action) {
  if (!Array.isArray(permissions)) return false;
  const key = `${module}.${action}`;
  return permissions.some((p) => p.name === key || (p.module === module && p.action === action));
}

function pathMatchesPrefix(pathname, prefix) {
  if (prefix === '/') {
    return pathname === '/';
  }
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function hasAnyPermissionForModule(permissions, moduleOrModules) {
  if (!Array.isArray(permissions)) return false;
  const modules = Array.isArray(moduleOrModules) ? moduleOrModules : [moduleOrModules];
  return permissions.some((p) => modules.includes(p.module));
}

/** Extra routes granted by stored role permissions (custom roles / edited system roles). */
export function routesFromPermissions(permissions) {
  return routesFromPermissionList(permissions);
}

/** Field Sales may only open customers, own sales, and own payroll. */
const FIELD_SALES_ROUTE_PREFIXES = [
  '/',
  '/change-password',
  '/customers',
  '/sales',
  '/payroll',
];

function salesRoutePrefixes() {
  if (isFieldSalesFromStorage()) {
    return [...FIELD_SALES_ROUTE_PREFIXES];
  }
  const { permissions } = getStoredAuth();
  const base = ALLOWED_ROUTE_PREFIXES[PERSONA.SALES];
  const store = readCachedStoreSettings();
  const productsSettings = readCachedModuleSettings('products');
  let routes = [...base];
  if (salesCatalogAccessEnabled(productsSettings, store)) {
    routes = [...routes, '/products', '/categories', '/product-attributes'];
  }
  if (salesDailyNotesAccessEnabled(readCachedModuleSettings('daily_notes'))) {
    routes = [...routes, '/daily-notes'];
  }
  for (const prefix of routesFromPermissions(permissions)) {
    if (!routes.includes(prefix)) routes.push(prefix);
  }
  return routes;
}

/**
 * Whether ``pathname`` is a shop settings surface (Admin / Super Admin only).
 *
 * @param {string} pathname App path, e.g. ``/module-settings``.
 * @returns {boolean}
 */
export function isAdminSettingsPath(pathname) {
  const path = String(pathname || '');
  return ADMIN_SETTINGS_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`)
  );
}

export function canAccessRoute(persona, pathname, options = {}) {
  const {
    isSuperAdmin = false,
    isAdminOrSuperAdmin = false,
    moduleSettings = null,
    loadingModules = false,
  } = options;

  if (isSuperAdmin || persona === PERSONA.SUPER_ADMIN) {
    return true;
  }

  if (isAdminSettingsPath(pathname)) {
    return Boolean(isAdminOrSuperAdmin);
  }

  if (isFieldSalesFromStorage()) {
    // Block debt / payments under /customers even though prefix matches.
    if (
      pathname.startsWith('/customers/debt') ||
      pathname.startsWith('/customers/payments') ||
      pathname.startsWith('/customers/call-book') ||
      pathname.startsWith('/pos') ||
      pathname.startsWith('/invoices') ||
      pathname.startsWith('/daily-notes') ||
      pathname.startsWith('/appraisals') ||
      pathname.startsWith('/products') ||
      pathname.startsWith('/categories')
    ) {
      return false;
    }
  }

  const allowed =
    persona === PERSONA.SALES
      ? salesRoutePrefixes()
      : ALLOWED_ROUTE_PREFIXES[persona];
  const list = allowed === null ? APP_ROUTE_PREFIXES : allowed || ALLOWED_ROUTE_PREFIXES[PERSONA.SALES];
  const routeAllowed = list.some((prefix) => pathMatchesPrefix(pathname, prefix));
  if (!routeAllowed) return false;

  const { permissions } = getStoredAuth();
  if (pathname === '/sales/daily' || pathname.startsWith('/sales/daily/')) {
    return canViewDailySalesFromStorage();
  }
  const gate = routePermissionGateForPath(pathname);
  if (gate) {
    const options = gate.anyOf?.length
      ? gate.anyOf
      : [{ module: gate.module, action: gate.action }];
    const allowedByGate = options.some((opt) =>
      hasPermission(permissions, opt.module, opt.action)
    );
    if (!allowedByGate) {
      return false;
    }
  }

  const pathKey = Object.keys(ROUTE_MODULE_MAP)
    .filter((p) => pathname === p || pathname.startsWith(`${p}/`))
    .sort((a, b) => b.length - a.length)[0];
  if (pathKey && !gate) {
    const permissionModule = ROUTE_MODULE_MAP[pathKey];
    if (permissionModule === 'daily_notes') {
      if (
        !userMayOpenDailyNotes(
          persona,
          permissions,
          readCachedModuleSettings('daily_notes')
        )
      ) {
        return false;
      }
    } else if (!hasAnyPermissionForModule(permissions, permissionModule)) {
      return false;
    }
  }
  if (!pathKey || !moduleSettings || loadingModules) {
    return true;
  }

  const moduleName = ROUTE_MODULE_MAP[pathKey];
  const mod = moduleSettings[moduleName];
  if (mod == null) return moduleName !== 'store';
  if (typeof mod === 'boolean') return mod;
  return Boolean(mod.is_enabled);
}

export function persistMeResponse(data) {
  if (data?.user) {
    localStorage.setItem('user', JSON.stringify(data.user));
  }
  if (data?.profile) {
    localStorage.setItem('profile', JSON.stringify(data.profile));
  }
  if (data?.permissions) {
    localStorage.setItem('permissions', JSON.stringify(data.permissions));
  }
  if (data?.enabled_modules && isRichModulePayload(data.enabled_modules)) {
    localStorage.setItem(
      'enabled_modules',
      JSON.stringify(normalizeModuleSettings(data.enabled_modules))
    );
  }
}
