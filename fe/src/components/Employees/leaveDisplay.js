/**
 * Shared leave labels and status pills for My leave, approvals, and coverage.
 */

/** Staff and manager leave notes, 0–1000 characters. */
export const LEAVE_NOTE_MAX = 1000;

export const LEAVE_KINDS = [
  { id: 'leave', label: 'Annual leave', short: 'Annual' },
  { id: 'sick', label: 'Sick leave', short: 'Sick' },
];

/**
 * Human label for a leave kind.
 *
 * @param {string} kind - API kind (`leave` or `sick`).
 * @returns {string} Display label.
 */
export function kindLabel(kind) {
  if (kind === 'sick') return 'Sick leave';
  return 'Annual leave';
}

/**
 * Status pill copy for staff and managers.
 *
 * @param {string} status - `pending` / `approved` / `rejected`.
 * @returns {{ label: string, tone: string }}
 */
export function statusDisplay(status) {
  if (status === 'approved') return { label: 'Approved', tone: 'success' };
  if (status === 'rejected') return { label: 'Declined', tone: 'destructive' };
  return { label: 'Waiting', tone: 'warning' };
}

/**
 * Format an ISO date for leave detail headers.
 *
 * @param {string} iso - YYYY-MM-DD.
 * @returns {string} e.g. Mon 28 Dec 2026.
 */
export function formatLeaveDay(iso) {
  if (!iso) return '';
  const parts = String(iso).slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return iso;
  const date = new Date(parts[0], parts[1] - 1, parts[2]);
  return date.toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/**
 * Signed-in display name from local auth storage.
 *
 * @returns {string}
 */
export function signedInName() {
  try {
    const raw = localStorage.getItem('user');
    if (!raw) return '';
    const user = JSON.parse(raw);
    const name = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
    return name || user.username || '';
  } catch {
    return '';
  }
}

/**
 * Today's date as YYYY-MM-DD in local time.
 *
 * @returns {string}
 */
export function todayKey() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

/**
 * Monday of the week containing ``iso`` (or today).
 *
 * @param {string} [iso] - YYYY-MM-DD.
 * @returns {string} Monday YYYY-MM-DD.
 */
export function mondayOf(iso) {
  const key = iso || todayKey();
  const parts = key.split('-').map(Number);
  const date = new Date(parts[0], parts[1] - 1, parts[2]);
  const day = date.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  date.setDate(date.getDate() + diff);
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${m}-${d}`;
}

/**
 * Shift a YYYY-MM-DD by ``days``.
 *
 * @param {string} iso - YYYY-MM-DD.
 * @param {number} days - Whole days to add (may be negative).
 * @returns {string}
 */
export function addDays(iso, days) {
  const parts = String(iso).slice(0, 10).split('-').map(Number);
  const date = new Date(parts[0], parts[1] - 1, parts[2]);
  date.setDate(date.getDate() + Number(days || 0));
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${m}-${d}`;
}
