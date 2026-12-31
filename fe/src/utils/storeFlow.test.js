import {
  storeDefaultCount,
  storeDocumentsForView,
  storeKindLabel,
  storeLineSummary,
  storeNextStep,
  storeParseQty,
  storeStatusLabel,
  storeTodoDocuments,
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
