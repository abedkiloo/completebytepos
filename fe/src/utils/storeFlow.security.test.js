/**
 * Security checks for Store stock search filtering.
 *
 * Search text is treated as a literal substring. Markup must not create
 * extra rows or execute.
 */
import { storeFilterStock } from './storeFlow';

describe('storeFlow security', () => {
  test('stock search treats markup as plain text and does not invent rows', () => {
    const rows = [
      { name: 'Secure Shirt', sku: 'SEC-1', unit_cost: 40 },
    ];
    const hits = storeFilterStock(rows, '<img src=x onerror=alert(1)>');
    expect(hits).toEqual([]);
    expect(storeFilterStock(rows, 'Secure').map((row) => row.sku)).toEqual(['SEC-1']);
    expect(JSON.stringify(storeFilterStock(rows, 'SEC'))).not.toContain('password');
  });
});
