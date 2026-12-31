import {
  storeDefaultCount,
  storeDocumentsForView,
  storeKindLabel,
  storeLineSummary,
  storeNextStep,
  storeParseQty,
  storeStatusLabel,
  storeTodoDocuments,
  storeConfirmCopy,
  storeFilterStock,
  storeViewCopy,
  storeViewFromSearch,
} from './storeFlow';

describe('storeFlow', () => {
  test('home is the default view and unknown views fall back to home', () => {
    expect(storeViewFromSearch('')).toBe('home');
    expect(storeViewFromSearch('?view=receive')).toBe('receive');
    expect(storeViewFromSearch('view=nope')).toBe('home');
  });

  test('each Store screen has its own job sentence', () => {
    expect(storeViewCopy('reports').description).toBe(
      'See how much is in Store, on the way, and in the shop.'
    );
    expect(storeViewCopy('send').title).toBe('Send to shop');
    expect(storeViewCopy('nope').title).toBe('Store');
    expect(storeViewCopy('').description).toContain('till still sells shop stock only');
  });

  test('status and kind labels stay in shop language', () => {
    expect(storeStatusLabel('in_transit')).toBe('On the way to the shop');
    expect(storeStatusLabel('')).toBe('Waiting');
    expect(storeKindLabel('return')).toBe('Return to Store');
  });

  test('parse qty rejects empty, zero receive, and over max', () => {
    expect(storeParseQty('', 1, 10)).toBeNull();
    expect(storeParseQty(0, 1, 10)).toBeNull();
    expect(storeParseQty(3.9, 1, 10)).toBe(3);
    expect(storeParseQty(11, 1, 10)).toBeNull();
  });

  test('next step for a shop request is count and send', () => {
    const step = storeNextStep(
      { kind: 'request', status: 'requested' },
      { canCount: true }
    );
    expect(step.label).toBe('Count and send to shop');
    expect(step.canAct).toBe(true);
    expect(step.needsDamaged).toBe(false);
  });

  test('view-only user cannot act on the next step', () => {
    const step = storeNextStep(
      { kind: 'send', status: 'in_transit' },
      { canCount: true, canConfirm: false }
    );
    expect(step.label).toBe('Count and add to shop');
    expect(step.canAct).toBe(false);
  });

  test('line summary and default shop count prefer arrived qty', () => {
    expect(storeLineSummary({ lines: [] })).toBe('No products');
    expect(
      storeLineSummary({ lines: [{ product_name: 'Shirt', requested_qty: 4 }] })
    ).toBe('Shirt × 4');
    expect(
      storeDefaultCount(
        { requested_qty: 5, store_counted_qty: 4, shop_counted_qty: 0 },
        'in_transit'
      )
    ).toBe(4);
  });

  test('todo list keeps only open documents', () => {
    const rows = storeTodoDocuments(
      [
        { id: 1, status: 'requested', kind: 'request' },
        { id: 2, status: 'closed', kind: 'send' },
      ],
      { canCount: true }
    );
    expect(rows.map((row) => row.id)).toEqual([1]);
  });

  test('receive and count saves ask before stock moves', () => {
    const receive = storeConfirmCopy('receive', { name: 'Shop Oil', quantity: 5 });
    expect(receive.message).toContain('Are you sure you want to receive 5 of Shop Oil into Store?');
    expect(receive.confirmText).toBe('Receive into Store');
    const send = storeConfirmCopy('send-count');
    expect(send.message).toContain('Store stock drops');
    expect(storeConfirmCopy('nope').title).toBe('Save this Store change?');
    expect(storeConfirmCopy('receive', {}).message).toContain('this product');
  });

  test('stock filter matches name or SKU and keeps every row when blank', () => {
    const rows = [
      { name: 'Shop Cooking Oil 1L', sku: 'OIL-1', size_name: '', color_name: '' },
      { name: 'Shop Shirt (Large / Blue)', sku: 'SHOP-SHIRT-1', size_name: 'Large', color_name: 'Blue' },
    ];
    expect(storeFilterStock(rows, '')).toHaveLength(2);
    expect(storeFilterStock(rows, null)).toHaveLength(2);
    expect(storeFilterStock(null, 'oil')).toEqual([]);
    expect(storeFilterStock(rows, 'oil').map((row) => row.sku)).toEqual(['OIL-1']);
    expect(storeFilterStock(rows, 'shirt-1').map((row) => row.sku)).toEqual(['SHOP-SHIRT-1']);
    expect(storeFilterStock(rows, 'large').map((row) => row.sku)).toEqual(['SHOP-SHIRT-1']);
    expect(storeFilterStock(rows, 'missing')).toEqual([]);
    expect(storeFilterStock(rows, '<script>oil</script>')).toEqual([]);
  });

  test('send view hides returns and finished sends', () => {
    const rows = storeDocumentsForView(
      [
        { id: 1, kind: 'send', status: 'draft' },
        { id: 2, kind: 'return', status: 'return_draft' },
        { id: 3, kind: 'send', status: 'closed' },
      ],
      'send'
    );
    expect(rows.map((row) => row.id)).toEqual([1]);
  });
});
