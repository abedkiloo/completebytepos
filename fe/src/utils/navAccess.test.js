import {
  PERSONA,
  canAccessRoute,
} from './roleAccess';
import {
  canSeeNavItem,
  getPersonaFromStorage,
  VISIBLE_SECTIONS,
} from './navAccess';
import { cacheModuleSettings } from './moduleSettingsCache';
import { cacheStoreSettings } from './storeSettingsCache';

const ctx = (persona, overrides = {}) => ({
  persona,
  isSuperAdmin: persona === PERSONA.SUPER_ADMIN,
  isAdminOrSuperAdmin: persona === PERSONA.SUPER_ADMIN,
  permissions: [],
  isModuleEnabled: () => true,
  isFeatureEnabled: () => true,
  ...overrides,
});

describe('navAccess', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(
      'permissions',
      JSON.stringify([
        { module: 'pos', action: 'view', name: 'pos.view' },
        { module: 'customers', action: 'view', name: 'customers.view' },
      ])
    );
  });

  test('sales persona only sees allowed sales paths', () => {
    expect(canAccessRoute(PERSONA.SALES, '/pos')).toBe(true);
    expect(canAccessRoute(PERSONA.SALES, '/pos/billing')).toBe(true);
    expect(canAccessRoute(PERSONA.SALES, '/customers')).toBe(true);
    expect(canAccessRoute(PERSONA.SALES, '/reports')).toBe(false);
    expect(canAccessRoute(PERSONA.SALES, '/users')).toBe(false);
  });

  test('sales nav hides normal sale and sales history', () => {
    const salesCtx = ctx(PERSONA.SALES);
    expect(
      canSeeNavItem(
        { to: '/pos', label: 'POS' },
        'sales',
        salesCtx
      )
    ).toBe(true);
    expect(
      canSeeNavItem(
        { to: '/pos/billing', label: 'Terminal POS' },
        'sales',
        salesCtx
      )
    ).toBe(true);
    expect(
      canSeeNavItem(
        { to: '/normal-sale', label: 'Normal' },
        'sales',
        salesCtx
      )
    ).toBe(false);
    expect(
      canSeeNavItem(
        { to: '/sales', label: 'History' },
        'sales',
        salesCtx
      )
    ).toBe(false);
  });

  test('manager sees reports and field sections but not module settings', () => {
    const mgr = ctx(PERSONA.MANAGER);
    expect(VISIBLE_SECTIONS[PERSONA.MANAGER]).toContain('reports');
    expect(VISIBLE_SECTIONS[PERSONA.MANAGER]).toContain('field');
    expect(VISIBLE_SECTIONS[PERSONA.SALES]).toContain('field');
    expect(
      canSeeNavItem(
        { to: '/module-settings', label: 'Modules', requireAdminSettings: true },
        'settings',
        mgr
      )
    ).toBe(false);
  });

  test('super admin sees module settings link', () => {
    const admin = ctx(PERSONA.SUPER_ADMIN);
    expect(
      canSeeNavItem(
        { to: '/module-settings', label: 'Modules', requireAdminSettings: true },
        'settings',
        admin
      )
    ).toBe(true);
  });

  test('admin settings helper sees leave and module settings', () => {
    const admin = ctx(PERSONA.MANAGER, { isAdminOrSuperAdmin: true });
    expect(
      canSeeNavItem(
        { to: '/module-settings', label: 'Modules', requireAdminSettings: true },
        'settings',
        admin
      )
    ).toBe(true);
    expect(
      canSeeNavItem(
        {
          to: '/employees/leave/settings',
          label: 'Leave settings',
          requireAdminSettings: true,
        },
        'employees',
        admin
      )
    ).toBe(true);
  });

  test('manager without admin flag cannot see leave settings', () => {
    const mgr = ctx(PERSONA.MANAGER);
    expect(
      canSeeNavItem(
        {
          to: '/employees/leave/settings',
          label: 'Leave settings',
          requireAdminSettings: true,
        },
        'employees',
        mgr
      )
    ).toBe(false);
  });

  test('super admin respects disabled module and feature flags in nav', () => {
    const admin = ctx(PERSONA.SUPER_ADMIN, {
      isModuleEnabled: (mod) => mod !== 'barcodes' && mod !== 'reports',
      isFeatureEnabled: (mod, feat) => !(mod === 'sales' && feat === 'pos'),
    });
    expect(
      canSeeNavItem(
        { to: '/pos', label: 'POS', feature: ['sales', 'pos'] },
        'sales',
        admin
      )
    ).toBe(false);
    expect(
      canSeeNavItem(
        { to: '/barcodes', label: 'Print Barcode', module: 'barcodes' },
        'inventory',
        admin
      )
    ).toBe(false);
    expect(
      canSeeNavItem(
        { to: '/pos/billing', label: 'Terminal POS', feature: ['sales', 'billing_pos'] },
        'sales',
        admin
      )
    ).toBe(true);
  });

  test('feature flag can hide nav item', () => {
    const mgr = ctx(PERSONA.MANAGER, {
      isFeatureEnabled: (mod, feat) => !(mod === 'sales' && feat === 'pos'),
    });
    expect(
      canSeeNavItem(
        { to: '/pos', label: 'POS', feature: ['sales', 'pos'] },
        'sales',
        mgr
      )
    ).toBe(false);
  });

  test('getPersonaFromStorage reads profile', () => {
    localStorage.setItem(
      'profile',
      JSON.stringify({ role: 'manager', custom_role: { name: 'Manager' } })
    );
    expect(getPersonaFromStorage()).toBe(PERSONA.MANAGER);
  });

  test('sales sees products nav when catalog add enabled', () => {
    cacheStoreSettings({ allow_sales_add_products: true });
    const salesCtx = ctx(PERSONA.SALES);
    expect(
      canSeeNavItem({ to: '/products', label: 'Products' }, 'inventory', salesCtx)
    ).toBe(true);
    expect(
      canSeeNavItem({ to: '/categories', label: 'Categories' }, 'inventory', salesCtx)
    ).toBe(true);
    expect(
      canSeeNavItem({ to: '/barcodes', label: 'Barcodes', module: 'barcodes' }, 'inventory', salesCtx)
    ).toBe(false);
  });

  test('sales sees products nav when catalog add enabled', () => {
    cacheStoreSettings({ allow_sales_add_products: true });
    const salesCtx = ctx(PERSONA.SALES);
    expect(
      canSeeNavItem(
        { to: '/products', label: 'Products', salesCatalogItem: true },
        'sales',
        salesCtx
      )
    ).toBe(true);
    expect(
      canSeeNavItem(
        { to: '/categories', label: 'Categories', salesCatalogItem: true },
        'sales',
        salesCtx
      )
    ).toBe(true);
  });

  test('sales hides inventory nav when catalog add disabled', () => {
    cacheStoreSettings({ allow_sales_add_products: false });
    const salesCtx = ctx(PERSONA.SALES);
    expect(
      canSeeNavItem({ to: '/products', label: 'Products' }, 'inventory', salesCtx)
    ).toBe(false);
  });

  test('sales hides products nav when module catalog access is off', () => {
    cacheStoreSettings({ allow_sales_add_products: true });
    cacheModuleSettings('products', { allow_sales_catalog_access: false });
    const salesCtx = ctx(PERSONA.SALES);
    expect(
      canSeeNavItem({ to: '/products', label: 'Products' }, 'inventory', salesCtx)
    ).toBe(false);
  });

  test('sales sees daily notes with sales.view even without daily_notes.view', () => {
    const salesCtx = ctx(PERSONA.SALES, {
      permissions: [{ module: 'sales', action: 'view', name: 'sales.view' }],
    });
    expect(
      canSeeNavItem(
        {
          to: '/daily-notes',
          label: 'Daily notes',
          module: 'daily_notes',
          permission: ['daily_notes', 'view'],
        },
        'main',
        salesCtx
      )
    ).toBe(true);
  });

  test('sales hides daily notes when sales access flag is off', () => {
    cacheModuleSettings('daily_notes', { allow_sales_access: false });
    const salesCtx = ctx(PERSONA.SALES, {
      permissions: [
        { module: 'sales', action: 'view', name: 'sales.view' },
        { module: 'daily_notes', action: 'view', name: 'daily_notes.view' },
      ],
    });
    expect(
      canSeeNavItem(
        {
          to: '/daily-notes',
          label: 'Daily notes',
          module: 'daily_notes',
          permission: ['daily_notes', 'view'],
        },
        'main',
        salesCtx
      )
    ).toBe(false);
  });

  test('sales sees invoices nav when role grants invoicing.view', () => {
    const invoicingPerms = [
      { name: 'invoicing.view', module: 'invoicing', action: 'view' },
      { name: 'invoicing.create', module: 'invoicing', action: 'create' },
    ];
    const salesCtx = ctx(PERSONA.SALES, { permissions: invoicingPerms });
    expect(
      canSeeNavItem(
        {
          to: '/invoices',
          label: 'Invoices',
          module: 'invoicing',
          permission: ['invoicing', 'view'],
        },
        'invoicing',
        salesCtx
      )
    ).toBe(true);
  });

  test('sales hides invoices nav without invoicing.view', () => {
    const salesCtx = ctx(PERSONA.SALES, { permissions: [] });
    expect(
      canSeeNavItem(
        {
          to: '/invoices',
          label: 'Invoices',
          module: 'invoicing',
          permission: ['invoicing', 'view'],
        },
        'invoicing',
        salesCtx
      )
    ).toBe(false);
  });
});
