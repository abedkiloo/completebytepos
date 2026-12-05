import {
  defaultSaleUnitPrice,
  isSaleUnitPriceOverrideAllowed,
  lineCatalogFloor,
  lineRetailPrice,
  saleUnitPriceOverrideError,
} from './saleUnitPrice';

/**
 * Corrected: Retail = MRP (default charge); Wholesale = today's selling (floor).
 * Seller may pick either preset or type any amount ≥ wholesale.
 */
describe('saleUnitPrice corrected MRP retail / wholesale floor', () => {
  const item = {
    wholesale_price: 400,
    catalog_price: 400,
    selling_price: 400,
    retail_price: 500,
    mrp: 500,
    price: 500,
  };

  it('defaults charge to Retail (MRP), not wholesale', () => {
    expect(lineRetailPrice(item)).toBe(500);
    expect(lineCatalogFloor(item)).toBe(400);
    expect(defaultSaleUnitPrice(item)).toBe(500);
  });

  it('allows typing between wholesale and retail', () => {
    expect(
      isSaleUnitPriceOverrideAllowed({
        catalogPrice: 400,
        requestedPrice: 450,
      })
    ).toBe(true);
    expect(
      saleUnitPriceOverrideError({
        catalogPrice: 400,
        requestedPrice: 450,
      })
    ).toBeNull();
  });

  it('allows wholesale preset and above-MRP markup', () => {
    expect(
      isSaleUnitPriceOverrideAllowed({
        catalogPrice: 400,
        requestedPrice: 400,
      })
    ).toBe(true);
    expect(
      isSaleUnitPriceOverrideAllowed({
        catalogPrice: 400,
        requestedPrice: 600,
      })
    ).toBe(true);
  });

  it('still rejects below wholesale', () => {
    expect(
      saleUnitPriceOverrideError({
        catalogPrice: 400,
        requestedPrice: 399,
      })
    ).toMatch(/below wholesale/i);
  });
});
