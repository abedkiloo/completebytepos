import {
  isAdminOrSuperAdminFromStorage,
  canSeeNavItem,
} from './navAccess';
import { PERSONA } from './roleAccess';
import { isAdminSettingsPath, canAccessRoute } from './roleAccess';

describe('admin settings gating', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test('isAdminOrSuperAdminFromStorage recognizes Admin and Super Admin', () => {
    localStorage.setItem('user', JSON.stringify({ id: 1 }));
    localStorage.setItem(
      'profile',
      JSON.stringify({ role: 'manager', custom_role: { name: 'Admin' } })
    );
    expect(isAdminOrSuperAdminFromStorage()).toBe(true);

    localStorage.setItem(
      'profile',
      JSON.stringify({ role: 'manager', custom_role: { name: 'Manager' } })
    );
    expect(isAdminOrSuperAdminFromStorage()).toBe(false);

    localStorage.setItem(
      'profile',
      JSON.stringify({ role: 'super_admin', custom_role: { name: 'Super Admin' } })
    );
    expect(isAdminOrSuperAdminFromStorage()).toBe(true);
  });

  test('isAdminSettingsPath covers leave and module settings', () => {
    expect(isAdminSettingsPath('/module-settings')).toBe(true);
    expect(isAdminSettingsPath('/employees/leave/settings')).toBe(true);
    expect(isAdminSettingsPath('/employees/leave')).toBe(false);
    expect(isAdminSettingsPath('/payroll')).toBe(false);
  });

  test('non-admin cannot access settings routes; admin can', () => {
    expect(canAccessRoute(PERSONA.MANAGER, '/system-settings')).toBe(false);
    expect(
      canAccessRoute(PERSONA.MANAGER, '/system-settings', {
        isAdminOrSuperAdmin: true,
      })
    ).toBe(true);
  });

  test('requireAdminSettings hides settings nav for managers', () => {
    const mgr = {
      persona: PERSONA.MANAGER,
      isSuperAdmin: false,
      isAdminOrSuperAdmin: false,
      permissions: [],
      isModuleEnabled: () => true,
      isFeatureEnabled: () => true,
    };
    expect(
      canSeeNavItem(
        { to: '/system-settings', label: 'System', requireAdminSettings: true },
        'settings',
        mgr
      )
    ).toBe(false);
  });
});
