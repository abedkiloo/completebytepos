import { defaultSaleUnitPrice, lineCatalogFloor } from './saleUnitPrice';

/**
 * Module: pricing helpers do not depend on feature flags; when MRP is absent
 * the charge falls back to wholesale so sales still work without retail module data.
 */
describe('saleUnitPrice module fallback', () => {
  it('falls back to wholesale when MRP / retail is unset', () => {
    const item = { wholesale_price: 320, catalog_price: 320, price: 320 };
    expect(lineCatalogFloor(item)).toBe(320);
    expect(defaultSaleUnitPrice(item)).toBe(320);
  });

  it('uses retail when MRP exists even if charged price was previously wholesale', () => {
    const item = {
      wholesale_price: 320,
      catalog_price: 320,
      mrp: 450,
      price: 320,
    };
    expect(defaultSaleUnitPrice(item)).toBe(450);
  });
});
