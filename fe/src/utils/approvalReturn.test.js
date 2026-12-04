import {
  canResubmitRejection,
  isReturnedDebtCollectionNotice,
  isReturnedSaleNotice,
  isApprovalRejectionNote,
  isApprovalRejectionTask,
  noticeRequiresDebtCollectionFix,
  parseApprovalRejectionNotice,
  rejectedDebtCollectionFixPath,
  rejectedSaleFixPath,
  rejectionFixPath,
  rejectionReturnedMessage,
  resubmitSuccessMessage,
} from './approvalReturn';

describe('approvalReturn', () => {
  it('detects rejection titles', () => {
    expect(isApprovalRejectionTask({ title: 'Approval rejected: sale rollback' })).toBe(true);
    expect(isApprovalRejectionNote({ title: 'Approval rejected: expense' })).toBe(true);
    expect(isApprovalRejectionNote({ title: 'Shift handover' })).toBe(false);
    expect(isApprovalRejectionTask({})).toBe(false);
  });

  it('parses source and id from notice footer', () => {
    const text = 'Bea returned your request.\n---\nsource: pending_change\nid: 42';
    expect(parseApprovalRejectionNotice(text)).toEqual({
      source: 'pending_change',
      id: 42,
    });
    expect(
      parseApprovalRejectionNotice(
        'Returned.\n---\nsource: pending_change\nid: 42\nsale_id: 99\nref: reject/sale/99'
      )
    ).toEqual({
      source: 'pending_change',
      id: 42,
      saleId: 99,
    });
    expect(parseApprovalRejectionNotice('no footer')).toBeNull();
    expect(parseApprovalRejectionNotice('')).toBeNull();
  });

  it('treats a returned past-sale entry as needing a fix, not a plain resend', () => {
    const text =
      'Returned.\n---\nsource: pending_change\nid: 7\nref: reject/backfill/7/\nref: reject/pending_change/7/';
    const parsed = parseApprovalRejectionNotice(text);
    expect(isReturnedSaleNotice(parsed, text, 'Approval rejected: past sale entry')).toBe(true);
    expect(canResubmitRejection(parsed, text, 'Approval rejected: past sale entry')).toBe(false);
    const expenseText = 'Returned.\n---\nsource: expense\nid: 4\nref: reject/expense/4/';
    expect(canResubmitRejection(parseApprovalRejectionNotice(expenseText), expenseText)).toBe(true);
  });

  it('routes a returned sale to Terminal POS or Record past sale', () => {
    expect(rejectedSaleFixPath({ source: 'pending_change', id: 42, saleId: 99 })).toBe(
      '/pos/billing?sale=99'
    );
    expect(
      rejectedSaleFixPath(
        { source: 'pending_change', id: 7 },
        'Approval rejected: past sale entry'
      )
    ).toBe('/sales/record-past?resubmit=7');
    expect(rejectedSaleFixPath({ source: 'expense', id: 3 })).toBeNull();
  });

  it('routes a returned debt collection to Debt management edit form', () => {
    const parsed = { source: 'pending_change', id: 18 };
    const title = 'Approval rejected: debt collection';
    expect(isReturnedDebtCollectionNotice(parsed, '', title)).toBe(true);
    expect(canResubmitRejection(parsed, '', title)).toBe(false);
    expect(rejectedDebtCollectionFixPath(parsed, title)).toBe(
      '/customers/debt?resubmit=18'
    );
    expect(rejectionFixPath(parsed, title)).toBe('/customers/debt?resubmit=18');
    expect(
      noticeRequiresDebtCollectionFix({
        title,
        content: 'source: pending_change\nid: 18',
      })
    ).toBe(true);
  });

  it('describes returning a request to the maker', () => {
    expect(rejectionReturnedMessage('sale_complete')).toMatch(/open that sale/i);
    expect(rejectionReturnedMessage('sale_complete')).toMatch(/Ticking/i);
    expect(rejectionReturnedMessage('sale_backfill')).toMatch(/Record past sale/i);
    expect(rejectionReturnedMessage('debt_collection')).toMatch(/Debt management/i);
    expect(rejectionReturnedMessage('product_price')).toMatch(/Daily notes/i);
    expect(resubmitSuccessMessage()).toMatch(/Sent back/i);
    expect(resubmitSuccessMessage('expense')).toMatch(/Sent back/i);
  });

  it('canResubmitRejection allows known sources but not returned sales', () => {
    const { canResubmitRejection, noticeRequiresSaleFix } = require('./approvalReturn');
    expect(canResubmitRejection({ source: 'pending_change', id: 1 })).toBe(true);
    expect(canResubmitRejection({ source: 'expense', id: 2 })).toBe(true);
    expect(canResubmitRejection({ source: 'unknown', id: 1 })).toBe(false);
    expect(canResubmitRejection(null)).toBe(false);
    expect(
      canResubmitRejection({ source: 'pending_change', id: 51, saleId: 99 })
    ).toBe(false);
    expect(
      noticeRequiresSaleFix({
        title: 'Approval rejected: sale completion',
        content: 'source: pending_change\nid: 51\nsale_id: 99',
      })
    ).toBe(true);
  });
});
