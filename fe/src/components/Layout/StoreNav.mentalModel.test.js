jest.mock('../../services/api', () => ({
  modulesAPI: {},
  storeSettingsAPI: {},
}));

import { NAV_SECTIONS } from './Layout';

describe('Store nav mental model', () => {
  test('Store sidebar keeps four plain jobs instead of eight transfer tabs', () => {
    const store = NAV_SECTIONS.find((section) => section.id === 'store');
    const labels = store.items.map((item) => item.label);
    expect(labels).toEqual(['Store', 'Stock', 'Receive goods', 'Store vs shop']);
    expect(labels).not.toContain('Shop receive');
    expect(labels).not.toContain('In transit');
  });
});
