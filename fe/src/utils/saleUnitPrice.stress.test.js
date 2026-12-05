import {
  defaultSaleUnitPrice,
  isSaleUnitPriceOverrideAllowed,
  lineCatalogFloor,
} from './saleUnitPrice';

describe('saleUnitPrice stress', () => {
  it('validates hundreds of retail/wholesale pairs without drift', () => {
    for (let i = 1; i <= 400; i += 1) {
      const wholesale = i;
      const retail = i + 50;
      const item = {
        wholesale_price: wholesale,
        catalog_price: wholesale,
        retail_price: retail,
        mrp: retail,
        price: retail,
      };
      expect(lineCatalogFloor(item)).toBe(wholesale);
      expect(defaultSaleUnitPrice(item)).toBe(retail);
      expect(
        isSaleUnitPriceOverrideAllowed({
          catalogPrice: wholesale,
          requestedPrice: wholesale,
        })
      ).toBe(true);
      expect(
        isSaleUnitPriceOverrideAllowed({
          catalogPrice: wholesale,
          requestedPrice: wholesale - 0.01,
        })
      ).toBe(false);
      expect(
        isSaleUnitPriceOverrideAllowed({
          catalogPrice: wholesale,
          requestedPrice: retail + i,
        })
      ).toBe(true);
    }
  });
});
