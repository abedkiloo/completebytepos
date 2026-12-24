/**
 * Sidebar visibility by persona + permissions.
 * Works with Layout NAV_SECTIONS and module feature flags.
 */
import {
  PERSONA,
  resolvePersona,
  hasPermission,
  getStoredAuth,
  isFieldSalesFromStorage,
} from './roleAccess';
import { localRegistryFeatureDefault } from '../config/moduleFeatureDefaults';
import {
  normalizeModuleSettings,
  isModuleEnabledInSettings,
  isFeatureEnabledInSettings,
  registryFeatureDefault,
} from './moduleCache';
import { readCachedModuleSettings, isModuleFlagEnabled } from './moduleSettingsCache';
import { readCachedStoreSettings } from './storeSettingsCache';
import { salesCatalogAccessEnabled } from './productAccess';
import { userMayOpenDailyNotes } from './dailyNotesAccess';
import { canViewDailySalesFromStorage } from './dailySalesAccess';
import { NAV_SECTION_MODULES, navSectionGrantedByPermissions } from './permissionRoutes';

/** Field Sales sidebar — customers, own sales, own commission only. */
const FIELD_SALES_NAV_PATHS = new Set([
  '/',
  '/customers',
  '/sales',
  '/sales/field-loads',
  '/sales/daily',
  '/payroll',
]);

/** Section ids visible per persona (`null` = all sections). */
export const VISIBLE_SECTIONS = {
  [PERSONA.SUPER_ADMIN]: null,
  [PERSONA.MANAGER]: [
    'main',
    'inventory',
    'stock',
    'store',
    'suppliers',
    'employees',
    'sales',
    'field',
    'customers',
    'invoicing',
    'reports',
    'accounting',
    'website',
  ],
  [PERSONA.SALES]: ['main', 'sales', 'field', 'customers', 'store'],
};

/** Sales nav: cashiers only need fast checkout paths. */
const SALES_ONLY_PATHS = new Set(['/pos', '/pos/billing']);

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

export function isSuperAdminFromStorage() {
  const { user, profile } = getStoredAuth();
  return (
    user?.is_superuser ||
    profile?.role === 'super_admin' ||
    profile?.is_super_admin ||
    profile?.custom_role?.name === 'Super Admin'
  );
}

/** Admin or Super Admin — shop settings (mirrors BE user_has_admin_checker_override). */
const ADMIN_SETTINGS_ROLE_NAMES = new Set(['Admin', 'Administrator', 'Super Admin']);

export function isAdminOrSuperAdminFromStorage() {
  const { user, profile } = getStoredAuth();
  if (user?.is_superuser) return true;
  if (profile?.is_super_admin) return true;
  const legacy = String(profile?.role || '');
  if (legacy === 'admin' || legacy === 'super_admin') return true;
  const roleName = String(profile?.custom_role?.name || '').trim();
  return ADMIN_SETTINGS_ROLE_NAMES.has(roleName);
}

function sectionAllowedForPersona(sectionId, persona, permissions = []) {
  if (persona === PERSONA.SALES && sectionId === 'inventory') {
    if (
      salesCatalogAccessEnabled(
        readCachedModuleSettings('products'),
        readCachedStoreSettings()
      )
    ) {
      return true;
    }
    return navSectionGrantedByPermissions(sectionId, permissions, NAV_SECTION_MODULES);
  }
  if (persona === PERSONA.SALES && sectionId === 'sales') {
    return true;
  }
  const allowed = VISIBLE_SECTIONS[persona];
  if (allowed === null) return true;
  if (allowed.includes(sectionId)) return true;
  if (persona === PERSONA.SALES) {
    return navSectionGrantedByPermissions(sectionId, permissions, NAV_SECTION_MODULES);
  }
  return false;
}

/**
 * Whether a nav leaf link should render for the current user.
 */
export function canSeeNavItem(item, sectionId, ctx) {
  const {
    persona,
    isSuperAdmin,
    permissions,
    isModuleEnabled,
    isFeatureEnabled,
  } = ctx;

  if (!sectionAllowedForPersona(sectionId, persona, permissions)) {
    // Settings nav is Super Admin only in VISIBLE_SECTIONS; Admin still gets it.
    if (!(sectionId === 'settings' && ctx.isAdminOrSuperAdmin)) {
      return false;
    }
  }

  if (item.requireSuperAdmin && !isSuperAdmin) return false;
  if (item.requireAdminSettings && !ctx.isAdminOrSuperAdmin) return false;
  if (item.managerOnly && persona === PERSONA.SALES) return false;

  if (isFieldSalesFromStorage()) {
    const path = (item.to || '').split('?')[0];
    if (!FIELD_SALES_NAV_PATHS.has(path)) return false;
    if (item.module && !isModuleEnabled(item.module)) return false;
    if (item.permission) {
      const [mod, action] = item.permission;
      if (!hasPermission(permissions, mod, action)) return false;
    }
    if (item.dailySalesAccess && !canViewDailySalesFromStorage()) return false;
    const payrollSelfServiceOnly =
      path === '/payroll' &&
      hasPermission(permissions, 'payroll', 'view_own') &&
      !hasPermission(permissions, 'payroll', 'view') &&
      !hasPermission(permissions, 'payroll', 'manage');
    if (
      item.feature &&
      !payrollSelfServiceOnly &&
      !isFeatureEnabled(item.feature[0], item.feature[1])
    ) {
      return false;
    }
    return true;
  }

  if (item.to === '/daily-notes') {
    if (
      !userMayOpenDailyNotes(
        persona,
        permissions,
        readCachedModuleSettings('daily_notes')
      )
    ) {
      return false;
    }
    if (item.module && !isModuleEnabled(item.module)) return false;
    return true;
  }

  if (persona === PERSONA.SALES && !ctx.isAdminOrSuperAdmin) {
    const path = item.to.split('?')[0];
    const salesCatalog = salesCatalogAccessEnabled(
      readCachedModuleSettings('products'),
      readCachedStoreSettings()
    );
    const permissionSection = navSectionGrantedByPermissions(
      sectionId,
      permissions,
      NAV_SECTION_MODULES
    );

    if (permissionSection) {
      if (item.managerOnly) return false;
    } else {
      if (item.salesCatalogItem) {
        return salesCatalog;
      }
      if (path === '/products' || path === '/categories') {
        return salesCatalog;
      }
      if (sectionId === 'inventory') return false;
      if (sectionId === 'sales' && !SALES_ONLY_PATHS.has(path)) {
        if (!hasPermission(permissions, 'sales', 'view')) return false;
      }
      if (sectionId === 'settings') return false;
      if (sectionId === 'reports' || sectionId === 'accounting') return false;
      if (sectionId === 'stock' || sectionId === 'suppliers') return false;
    }
  }

  if (persona === PERSONA.MANAGER && !ctx.isAdminOrSuperAdmin) {
    if (item.requireSuperAdmin) return false;
    if (item.requireAdminSettings) return false;
    if (item.to === '/module-settings' || item.to === '/branches') return false;
    if (item.to === '/employees/leave/settings') return false;
    if (sectionId === 'settings' && item.to === '/roles') {
      return hasPermission(permissions, 'settings', 'role_management');
    }
  }

  if (item.module && !isModuleEnabled(item.module)) return false;

  // Payroll self-service (view_own): show My payslips when the payroll module is
  // on, even if the admin-only "payroll_runs" feature toggle is off.
  const payrollSelfServiceOnly =
    item.to === '/payroll' &&
    !isSuperAdmin &&
    hasPermission(permissions, 'payroll', 'view_own') &&
    !hasPermission(permissions, 'payroll', 'view') &&
    !hasPermission(permissions, 'payroll', 'manage');
  if (
    item.feature &&
    !payrollSelfServiceOnly &&
    !isFeatureEnabled(item.feature[0], item.feature[1])
  ) {
    return false;
  }

  // Target delivery: hide from staff when packaging toggle is off (admins with manage still see it).
  if (item.to === '/appraisals') {
    const appraisalSettings = readCachedModuleSettings('appraisals');
    const offered = isModuleFlagEnabled(appraisalSettings, 'staff_facing', true);
    if (!offered && !hasPermission(permissions, 'appraisals', 'manage') && !isSuperAdmin) {
      return false;
    }
  }

  // Daily Sales: Module Settings flag + explicit sales.daily_sales (not sales.view alone).
  if (item.dailySalesAccess) {
    return canViewDailySalesFromStorage();
  }

  if (item.anyPermission?.length) {
    if (!isSuperAdmin) {
      const allowed = item.anyPermission.some(
        ([mod, action]) => hasPermission(permissions, mod, action)
      );
      if (!allowed) return false;
    }
  } else if (item.permission) {
    if (!isSuperAdmin) {
      const [mod, action] = item.permission;
      if (!hasPermission(permissions, mod, action)) return false;
    }
  }

  return true;
}

export function buildNavContext(moduleSettings, loadingModules) {
  const { permissions } = getStoredAuth();
  const persona = getPersonaFromStorage();
  const isSuperAdmin = isSuperAdminFromStorage();
  const modules = normalizeModuleSettings(moduleSettings);

  const isModuleEnabled = (moduleName) =>
    isModuleEnabledInSettings(modules, moduleName, { loading: loadingModules });

  const isFeatureEnabled = (moduleName, featureKey) => {
    const defaultWhenMissing = modules?.registry?.feature_defaults
      ? registryFeatureDefault(modules, moduleName, featureKey)
      : localRegistryFeatureDefault(moduleName, featureKey);
    return isFeatureEnabledInSettings(modules, moduleName, featureKey, {
      loading: loadingModules,
      defaultWhenMissing,
    });
  };

  return {
    persona,
    isSuperAdmin,
    isAdminOrSuperAdmin: isAdminOrSuperAdminFromStorage(),
    permissions,
    isModuleEnabled,
    isFeatureEnabled,
  };
}
