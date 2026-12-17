import {
  confirmAcceptReturn,
  confirmApproveIssue,
  confirmSaveFieldLoad,
  confirmSubmitReturn,
  displayStatus,
  draftLineKey,
  draftLineName,
  fieldLoadCarryingLabel,
  fieldLoadHasSales,
  fieldLoadItemCount,
  fieldLoadNextStepLabel,
  fieldLoadNoSalesLabel,
  fieldLoadSaleCount,
  fieldLoadSinceLabel,
  loadBuckets,
  loadMatchesFilter,
  missingUnits,
  returnCountHasMismatch,
  saleBasketTotal,
  saleTotal,
  statusLabel,
} from './fieldLoad';

describe('field load math', () => {
  test('missing is taken minus sold minus returned, and blank means not counted', () => {
    expect(missingUnits(40, 5, 35)).toBe(0);
    expect(missingUnits(20, 10, 8)).toBe(2);
    expect(missingUnits(15, 0, '')).toBeNull();
    expect(missingUnits(15, 0, null)).toBeNull();
  });

  test('a pending load with a gap is a shortage, and a field order status is not invented', () => {
    expect(displayStatus({
      status: 'pending_review',
      lines: [{ quantity_missing: 2 }],
    })).toBe('shortage');
    expect(displayStatus({ status: 'open', display_status: 'open', lines: [] })).toBe('open');
    expect(statusLabel('shortage')).toBe('Shortage');
    expect(statusLabel('shortage', { shortageUnits: 1 })).toBe('Short by 1');
    expect(statusLabel('open')).toBe('In the field');
    expect(statusLabel('awaiting_issue')).toBe('Waiting for count');
    expect(statusLabel('accepted')).toBe('Closed, all counted');
    expect(saleTotal('150', 5)).toBe(750);
    expect(saleTotal('nope', 1)).toBe(0);
    expect(saleBasketTotal([
      { unitPrice: '50', quantity: 2 },
      { unitPrice: '50', quantity: 0 },
      { unitPrice: '30', quantity: 1 },
    ])).toBe(130);
    expect(saleBasketTotal(null)).toBe(0);
  });

  test('tiles count each display status once across 300 loads', () => {
    const loads = Array.from({ length: 300 }, (_, index) => ({
      status: index % 4 === 0 ? 'open' : 'accepted',
      lines: [],
    }));
    const buckets = loadBuckets(loads);
    expect(buckets.active + buckets.accepted).toBe(300);
    expect(buckets.shortage).toBe(0);
  });

  test('each tab keeps only its own loads, including 300 mixed rows', () => {
    const waiting = { status: 'awaiting_issue', lines: [] };
    const open = { status: 'open', lines: [] };
    const shortage = { status: 'pending_review', lines: [{ quantity_missing: 2 }] };
    expect(loadMatchesFilter(waiting, 'awaiting')).toBe(true);
    expect(loadMatchesFilter(waiting, 'open')).toBe(false);
    expect(loadMatchesFilter(open, 'awaiting')).toBe(false);
    expect(loadMatchesFilter(shortage, 'shortage')).toBe(true);
    expect(loadMatchesFilter(shortage, 'awaiting')).toBe(false);
    expect(loadMatchesFilter(null, 'all')).toBe(false);
    const mixed = Array.from({ length: 300 }, (_, index) => (
      index % 2 === 0 ? waiting : open
    ));
    expect(mixed.filter((row) => loadMatchesFilter(row, 'awaiting'))).toHaveLength(150);
    expect(mixed.filter((row) => loadMatchesFilter(row, 'open'))).toHaveLength(150);
  });

  test('unit: a load with no sales is labeled clearly', () => {
    expect(fieldLoadHasSales({ sales: [], units_sold: 0, lines: [] })).toBe(false);
    expect(fieldLoadNoSalesLabel({ status: 'open', sales: [] })).toBe('No sales yet on this load.');
    expect(fieldLoadNoSalesLabel({ status: 'accepted', sales: [] })).toBe('No sales on this load.');
    expect(fieldLoadSaleCount({ sales: [] })).toBe(0);
  });

  test('corrected: sales on the load clear the empty label', () => {
    const withSales = {
      status: 'open',
      sales: [{ id: 1, sale_number: 'S-1', total: '100.00' }],
      units_sold: 2,
    };
    expect(fieldLoadHasSales(withSales)).toBe(true);
    expect(fieldLoadNoSalesLabel(withSales)).toBe('');
    expect(fieldLoadSaleCount(withSales)).toBe(1);
    expect(fieldLoadHasSales({ sales: [], units_sold: 0, lines: [{ quantity_sold: 3 }] })).toBe(true);
  });

  test('stress: empty-sale detection stays correct across many loads', () => {
    for (let i = 0; i < 400; i += 1) {
      const empty = { sales: [], units_sold: 0, lines: [{ quantity_sold: 0 }] };
      const filled = { sales: [{ id: i }], units_sold: i + 1 };
      expect(fieldLoadHasSales(empty)).toBe(false);
      expect(fieldLoadHasSales(filled)).toBe(true);
    }
  });

  test('security: no-sale helpers never echo a phone number', () => {
    const label = fieldLoadNoSalesLabel({
      status: 'open',
      sales: [],
      agent_phone: '0718000999',
    });
    expect(label).toBe('No sales yet on this load.');
    expect(label).not.toMatch(/07\d/);
    expect(fieldLoadHasSales(null)).toBe(false);
  });

  test('unit: draft keys keep product and variant apart', () => {
    expect(draftLineKey(9, 55)).toBe('9:55');
    expect(draftLineKey(9, null)).toBe('9:base');
    expect(draftLineKey(9, '')).toBe('9:base');
    expect(draftLineName('Shirt', 'L / Gold')).toBe('Shirt · L / Gold');
    expect(draftLineName('Shirt', '')).toBe('Shirt');
    expect(draftLineName('', null)).toBe('Product');
  });

  test('corrected: same product different variants get distinct draft keys', () => {
    expect(draftLineKey(4, 11)).not.toBe(draftLineKey(4, 12));
    expect(draftLineKey(4, 11)).not.toBe(draftLineKey(4, null));
  });

  test('stress: draft keys stay unique across many variant ids', () => {
    const keys = new Set();
    for (let i = 0; i < 500; i += 1) {
      keys.add(draftLineKey(7, i));
    }
    expect(keys.size).toBe(500);
  });

  test('security: draft line name never embeds a phone', () => {
    const name = draftLineName('Cups', 'Gold');
    expect(name).toBe('Cups · Gold');
    expect(name).not.toMatch(/07\d/);
  });

  test('unit: table row helpers for carrying, next step, and since', () => {
    expect(fieldLoadCarryingLabel([{ id: 1 }])).toBe('1 product');
    expect(fieldLoadCarryingLabel([{ id: 1 }, { id: 2 }, { id: 3 }])).toBe('3 products');
    expect(fieldLoadNextStepLabel('awaiting_issue')).toBe('Count stock');
    expect(fieldLoadNextStepLabel('pending_review')).toBe('Check return');
    expect(fieldLoadNextStepLabel('open')).toBe('Open load');
    expect(fieldLoadNextStepLabel('accepted')).toBe('None');
    expect(fieldLoadSinceLabel({ issued_at: '2026-12-17T08:40:00' }, new Date('2026-12-17T12:00:00')))
      .toBe('Today 08:40');
    expect(fieldLoadSinceLabel({ issued_at: '2026-12-16T08:40:00' }, new Date('2026-12-17T12:00:00')))
      .toMatch(/16/);
    expect(fieldLoadSinceLabel({})).toBe('');
  });

  test('confirm copy names item count and flags return mismatches', () => {
    expect(fieldLoadItemCount([{ id: 1 }, { id: 2 }, { id: 3 }])).toBe(3);
    expect(confirmSaveFieldLoad(3).message).toMatch(/3 items/);
    expect(confirmApproveIssue(2, 9).message).toMatch(/approve these units/);
    expect(returnCountHasMismatch(
      [{ id: 1, quantity_taken: 4, quantity_sold: 1 }],
      { 1: 3 },
    )).toBe(false);
    expect(returnCountHasMismatch(
      [{ id: 1, quantity_taken: 4, quantity_sold: 1 }],
      { 1: 2 },
    )).toBe(true);
    expect(confirmSubmitReturn(3, true).message).toMatch(/not matching/);
    expect(confirmAcceptReturn(3, true).message).toMatch(/not matching with unit returned/);
    expect(confirmAcceptReturn(1, false).message).toMatch(/1 item/);
  });
});
