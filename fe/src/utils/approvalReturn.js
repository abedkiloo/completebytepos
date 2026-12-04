/**
 * Parse Daily notes rejection notices and map resubmit API calls.
 */

export const REJECTION_TITLE_PREFIX = 'Approval rejected';

export function isApprovalRejectionTask(task) {
  return String(task?.title || '').startsWith(REJECTION_TITLE_PREFIX);
}

export function isApprovalRejectionNote(note) {
  return String(note?.title || '').startsWith(REJECTION_TITLE_PREFIX);
}

export function parseApprovalRejectionNotice(text) {
  const raw = String(text || '');
  const sourceMatch = raw.match(/^source:\s*(\S+)/m);
  const idMatch = raw.match(/^id:\s*(\d+)/m);
  const saleIdMatch = raw.match(/^sale_id:\s*(\d+)/m);
  const source = sourceMatch ? sourceMatch[1] : '';
  const id = idMatch ? parseInt(idMatch[1], 10) : NaN;
  const saleId = saleIdMatch ? parseInt(saleIdMatch[1], 10) : NaN;
  if (!source || !Number.isFinite(id)) return null;
  const parsed = { source, id };
  if (Number.isFinite(saleId)) parsed.saleId = saleId;
  return parsed;
}

export function isReturnedSaleNotice(parsed, text = '', title = '') {
  if (Number.isFinite(parsed?.saleId)) return true;
  const raw = String(text || '');
  if (/ref:\s*reject\/(sale|backfill)\//i.test(raw)) return true;
  return (
    /(?:^|\n)sale_id:\s*\d+/i.test(raw) &&
    /approval rejected/i.test(String(title || ''))
  );
}

export function isReturnedDebtCollectionNotice(parsed, text = '', title = '') {
  if (parsed?.source !== 'pending_change' || !Number.isFinite(parsed?.id)) {
    return false;
  }
  return /debt collection/i.test(String(title || ''));
}

export function noticeRequiresSaleFix(entry) {
  const text = entry?.content || entry?.description || '';
  return isReturnedSaleNotice(
    parseApprovalRejectionNotice(text),
    text,
    entry?.title
  );
}

export function noticeRequiresDebtCollectionFix(entry) {
  const text = entry?.content || entry?.description || '';
  return isReturnedDebtCollectionNotice(
    parseApprovalRejectionNotice(text),
    text,
    entry?.title
  );
}

/** Returned sale or debt collection — must edit the form, not blind-resend. */
export function noticeRequiresEditFix(entry) {
  return noticeRequiresSaleFix(entry) || noticeRequiresDebtCollectionFix(entry);
}

export function rejectedSalePosPath(saleId) {
  return `/pos/billing?sale=${saleId}`;
}

export function rejectedSaleFixPath(parsed, title = '') {
  if (Number.isFinite(parsed?.saleId)) return rejectedSalePosPath(parsed.saleId);
  if (
    parsed?.source === 'pending_change' &&
    Number.isFinite(parsed?.id) &&
    /past sale/i.test(String(title || ''))
  ) {
    return `/sales/record-past?resubmit=${parsed.id}`;
  }
  return null;
}

export function rejectedDebtCollectionFixPath(parsed, title = '') {
  if (!isReturnedDebtCollectionNotice(parsed, '', title)) return null;
  return `/customers/debt?resubmit=${parsed.id}`;
}

/** Prefer sale / past-sale / debt-collection edit routes over blind resubmit. */
export function rejectionFixPath(parsed, title = '') {
  return (
    rejectedSaleFixPath(parsed, title) ||
    rejectedDebtCollectionFixPath(parsed, title)
  );
}

export function rejectionReturnedMessage(actionType) {
  if (actionType === 'sale_complete') {
    return 'Returned to the salesperson. They must open that sale, resolve your comment, then send it back for approval. Ticking the Daily note is not enough.';
  }
  if (actionType === 'sale_backfill') {
    return 'Returned to the requester. They can fix it on Record past sale, and will see a Daily notes task.';
  }
  if (actionType === 'debt_collection') {
    return 'Returned to the requester. They can open Debt management, edit the collection, and send it back for approval.';
  }
  return 'Returned to the requester. They will see a Daily notes task with your reason and can send it back for approval.';
}

export function resubmitSuccessMessage() {
  return 'Sent back for approval.';
}

const RESUBMIT_SOURCES = new Set([
  'pending_change',
  'expense',
  'income',
  'transfer',
]);

export function canResubmitRejection(parsed, text = '', title = '') {
  if (isReturnedSaleNotice(parsed, text, title)) return false;
  if (isReturnedDebtCollectionNotice(parsed, text, title)) return false;
  return Boolean(parsed && RESUBMIT_SOURCES.has(parsed.source) && parsed.id);
}
