import { isModuleEnabledInSettings, normalizeModuleSettings } from './moduleCache';
import { canAccessRoute, PERSONA } from './roleAccess';

describe('Store module security and packaging', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test('missing store module stays off', () => {
    const modules = normalizeModuleSettings({ sales: { is_enabled: true } });
    expect(isModuleEnabledInSettings(modules, 'store')).toBe(false);
    expect(isModuleEnabledInSettings(modules, 'sales')).toBe(true);
  });

  test('store catalog stays behind the store module flag', () => {
    const modules = normalizeModuleSettings({
      sales: { is_enabled: true },
      store: { is_enabled: false },
    });
    expect(isModuleEnabledInSettings(modules, 'store')).toBe(false);
    expect(
      canAccessRoute(PERSONA.SALES, '/store', {
        moduleSettings: modules,
      })
    ).toBe(false);
  });

  test('sales without store permission cannot rely on a missing store flag', () => {
    localStorage.setItem('permissions', JSON.stringify([{ module: 'pos', action: 'view', name: 'pos.view' }]));
    localStorage.setItem(
      'enabled_modules',
      JSON.stringify({ sales: { is_enabled: true }, store: { is_enabled: false } })
    );
    expect(
      canAccessRoute(PERSONA.SALES, '/store', {
        moduleSettings: normalizeModuleSettings({
          sales: { is_enabled: true },
          store: { is_enabled: false },
        }),
      })
    ).toBe(false);
  });
});
