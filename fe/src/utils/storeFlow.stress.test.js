import { storeConfirmCopy, storeDocumentsForView, storeFilterStock, storeNextStep, storeTodoDocuments, storeViewCopy } from './storeFlow';

describe('storeFlow stress', () => {
  test('labels and next steps stay stable across hundreds of documents', () => {
    const transfers = Array.from({ length: 400 }, (_, index) => ({
      id: index + 1,
      kind: index % 3 === 0 ? 'return' : index % 2 === 0 ? 'request' : 'send',
      status: index % 3 === 0 ? 'return_draft' : index % 2 === 0 ? 'requested' : 'in_transit',
      lines: [{ product_name: `Item ${index}`, requested_qty: 1 }],
    }));
    const access = { canCount: true, canConfirm: true, canManage: true };
    const todos = storeTodoDocuments(transfers, access);
    expect(todos).toHaveLength(400);
    todos.forEach((doc) => {
      const step = storeNextStep(doc, access);
      expect(step.open).toBe(true);
      expect(step.label.length).toBeGreaterThan(3);
    });
    expect(storeDocumentsForView(transfers, 'returns').every((doc) => doc.kind === 'return')).toBe(true);
    for (let index = 0; index < 400; index += 1) {
      const copy = storeViewCopy(index % 2 === 0 ? 'reports' : 'nope');
      expect(copy.title.length).toBeGreaterThan(3);
      expect(copy.description.length).toBeGreaterThan(10);
      const confirm = storeConfirmCopy(index % 2 === 0 ? 'receive' : 'adjust', {
        name: `Item ${index}`,
        quantity: index + 1,
      });
      expect(confirm.message).toContain('Are you sure');
    }
  });

  test('stock filter stays correct across hundreds of typed searches', () => {
    const rows = Array.from({ length: 200 }, (_, index) => ({
      name: `Product ${index + 1}`,
      sku: `SKU-${index + 1}`,
      size_name: index % 2 === 0 ? 'Large' : 'Small',
    }));
    for (let index = 0; index < 400; index += 1) {
      const hits = storeFilterStock(rows, index % 2 === 0 ? 'Large' : 'SKU-1');
      expect(hits.length).toBeGreaterThan(0);
      expect(storeFilterStock(rows, '').length).toBe(200);
    }
  });
});
