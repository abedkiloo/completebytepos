import { parseRejectedDebtCollectionChange } from './debtCollectionResubmit';

describe('parseRejectedDebtCollectionChange', () => {
  const base = {
    id: 12,
    action_type: 'debt_collection',
    status: 'rejected',
    entity_id: 44,
    entity_repr: 'Njoki Duka',
    rejection_reason: 'Wrong till',
    apply_payload: {
      amount: '150.00',
      payment_method: 'mpesa',
      reference: 'QAZWSX12345',
      notes: 'partial',
      payer_name: 'Njoki',
      payer_phone: '0700111222',
      mpesa_destination: 'till',
      occurred_at: '2026-03-01T12:00:00+03:00',
      receipt_image_path: 'debt_receipts/pending/a.jpg',
    },
    proposed_values: {
      amount: '150.00',
      payment_method: 'mpesa',
      has_receipt_image: true,
    },
  };

  it('prefills editable fields from a rejected debt collection', () => {
    const parsed = parseRejectedDebtCollectionChange(base);
    expect(parsed.ok).toBe(true);
    expect(parsed.resubmitPendingId).toBe(12);
    expect(parsed.customerId).toBe(44);
    expect(parsed.rejectionReason).toBe('Wrong till');
    expect(parsed.hasPriorReceipt).toBe(true);
    expect(parsed.prefill).toEqual({
      amount: '150.00',
      payment_method: 'mpesa',
      reference: 'QAZWSX12345',
      notes: 'partial',
      payer_name: 'Njoki',
      payer_phone: '0700111222',
      mpesa_destination: 'till',
      payment_date: '2026-03-01',
    });
  });

  it('rejects non-debt and non-rejected rows', () => {
    expect(
      parseRejectedDebtCollectionChange({ ...base, action_type: 'expense' }).ok
    ).toBe(false);
    expect(
      parseRejectedDebtCollectionChange({ ...base, status: 'pending_approval' }).ok
    ).toBe(false);
    expect(parseRejectedDebtCollectionChange(null).ok).toBe(false);
  });
});
