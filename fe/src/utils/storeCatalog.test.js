import {
  parseStoreCatalogKey,
  storeCatalogKey,
  storeCatalogLabel,
  storeCatalogPayload,
} from './storeCatalog';

describe('storeCatalog', () => {
  test('builds keys for simple products and variants', () => {
    expect(storeCatalogKey(4, null)).toBe('4');
    expect(storeCatalogKey(4, 9)).toBe('4:9');
  });

  test('parses empty and invalid keys as null ids', () => {
    expect(parseStoreCatalogKey('')).toEqual({ product_id: null, variant_id: null });
    expect(parseStoreCatalogKey('nope')).toEqual({ product_id: null, variant_id: null });
  });

  test('payload includes variant_id only for sized products', () => {
    expect(storeCatalogPayload('4')).toEqual({ product_id: 4 });
    expect(storeCatalogPayload('4:9')).toEqual({ product_id: 4, variant_id: 9 });
  });

  test('label prefers shop catalog name with variant', () => {
    expect(storeCatalogLabel({ name: 'Shop Shirt (Large / Blue)' })).toBe('Shop Shirt (Large / Blue)');
    expect(storeCatalogLabel({ product_name: 'Shop Shirt', variant_label: 'Large / Blue' })).toBe(
      'Shop Shirt (Large / Blue)'
    );
    expect(storeCatalogLabel(null)).toBe('');
  });
});
