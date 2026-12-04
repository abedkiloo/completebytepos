/**
 * Prefill helpers for editing a returned debt collection.
 */

/**
 * Map a rejected debt_collection PendingChange into dialog prefill fields.
 *
 * @param {object|null|undefined} change - PendingChange from the API.
 * @returns {{
 *   ok: boolean,
 *   error?: string,
 *   resubmitPendingId?: number,
 *   rejectionReason?: string,
 *   customerId?: number|string,
 *   customerName?: string,
 *   hasPriorReceipt?: boolean,
 *   prefill?: {
 *     amount: string,
 *     payment_method: string,
 *     reference: string,
 *     notes: string,
 *     payer_name: string,
 *     payer_phone: string,
 *     mpesa_destination: string,
 *     payment_date: string,
 *   },
 * }}
 */
export function parseRejectedDebtCollectionChange(change) {
  if (!change || typeof change !== 'object') {
    return { ok: false, error: 'Collection not found.' };
  }
  if (change.action_type !== 'debt_collection') {
    return { ok: false, error: 'This is not a debt collection.' };
  }
  if (change.status !== 'rejected') {
    return { ok: false, error: 'Only returned collections can be edited here.' };
  }
  const payload =
    change.apply_payload && typeof change.apply_payload === 'object'
      ? change.apply_payload
      : {};
  const proposed =
    change.proposed_values && typeof change.proposed_values === 'object'
      ? change.proposed_values
      : {};
  const amount = String(payload.amount || proposed.amount || '').trim();
  if (!amount) {
    return { ok: false, error: 'This collection has no amount to edit.' };
  }
  const customerId = change.entity_id;
  if (customerId == null || customerId === '') {
    return { ok: false, error: 'This collection has no customer.' };
  }

  let paymentDate = '';
  const occurred = String(payload.occurred_at || proposed.occurred_at || '').trim();
  if (occurred) {
    const match = occurred.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) paymentDate = match[1];
  }

  const receiptPath = String(payload.receipt_image_path || '').trim();
  const hasPriorReceipt =
    Boolean(receiptPath) || Boolean(proposed.has_receipt_image);

  return {
    ok: true,
    resubmitPendingId: Number(change.id),
    rejectionReason: String(change.rejection_reason || '').trim(),
    customerId,
    customerName: String(change.entity_repr || '').trim(),
    hasPriorReceipt,
    prefill: {
      amount,
      payment_method: String(payload.payment_method || proposed.payment_method || 'cash'),
      reference: String(payload.reference || proposed.reference || ''),
      notes: String(payload.notes || ''),
      payer_name: String(payload.payer_name || proposed.payer_name || ''),
      payer_phone: String(payload.payer_phone || proposed.payer_phone || ''),
      mpesa_destination: String(
        payload.mpesa_destination || proposed.mpesa_destination || ''
      ),
      payment_date: paymentDate,
    },
  };
}
