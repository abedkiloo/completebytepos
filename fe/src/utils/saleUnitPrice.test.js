import {
  defaultSaleUnitPrice,
  firstFiniteMoney,
  isSaleUnitPriceOverrideAllowed,
  lineCatalogFloor,
  lineRetailPrice,
  saleUnitPriceOverrideError,
} from './saleUnitPrice';

describe('saleUnitPrice', () => {
  it('firstFiniteMoney skips empty values', () => {
    expect(firstFiniteMoney(null, '', undefined, '1800')).toBe(1800);
    expect(firstFiniteMoney()).toBeNaN();
  });

  it('lineCatalogFloor prefers wholesale_price then catalog_price over charged price', () => {
    expect(
      lineCatalogFloor({
        wholesale_price: 400,
        catalog_price: 1800,
        selling_price: 1800,
        price: 17600,
      })
    ).toBe(400);
    expect(
      lineCatalogFloor({
        catalog_price: 1800,
        selling_price: 1800,
        price: 17600,
      })
    ).toBe(1800);
    expect(lineCatalogFloor({ price: 50 })).toBe(50);
    expect(lineCatalogFloor(null)).toBeNaN();
  });

  it('lineRetailPrice and defaultSaleUnitPrice prefer MRP', () => {
    expect(lineRetailPrice({ retail_price: 500, mrp: 480 })).toBe(500);
    expect(lineRetailPrice({ mrp: 480, price: 400 })).toBe(480);
    expect(defaultSaleUnitPrice({ mrp: 500, wholesale_price: 400 })).toBe(500);
    expect(defaultSaleUnitPrice({ wholesale_price: 400, price: 400 })).toBe(400);
  });

  it('allows charging wholesale or higher (including below retail)', () => {
    expect(
      isSaleUnitPriceOverrideAllowed({
        catalogPrice: 20,
        requestedPrice: 20,
      })
    ).toBe(true);
    expect(
      isSaleUnitPriceOverrideAllowed({
        catalogPrice: 20,
        requestedPrice: 50,
      })
    ).toBe(true);
    expect(
      isSaleUnitPriceOverrideAllowed({
        catalogPrice: 400,
        requestedPrice: 450,
      })
    ).toBe(true);
  });

  it('blocks undercutting wholesale for cashiers', () => {
    expect(
      isSaleUnitPriceOverrideAllowed({
        catalogPrice: 20,
        requestedPrice: 15,
        mayEditPricing: false,
      })
    ).toBe(false);
    expect(
      saleUnitPriceOverrideError({
        catalogPrice: 20,
        requestedPrice: 15,
        mayEditPricing: false,
      })
    ).toMatch(/below wholesale/i);
  });

  it('blocks undercutting wholesale even for pricing editors', () => {
    expect(
      isSaleUnitPriceOverrideAllowed({
        catalogPrice: 20,
        requestedPrice: 5,
        mayEditPricing: true,
      })
    ).toBe(false);
    expect(
      saleUnitPriceOverrideError({
        catalogPrice: 20,
        requestedPrice: 5,
        mayEditPricing: true,
      })
    ).toMatch(/below wholesale/i);
  });

  it('rejects negative prices', () => {
    expect(
      isSaleUnitPriceOverrideAllowed({
        catalogPrice: 20,
        requestedPrice: -1,
        mayEditPricing: true,
      })
    ).toBe(false);
  });
});
