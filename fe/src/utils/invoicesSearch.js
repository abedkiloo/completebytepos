/**
 * Seed the invoices search box from ``?search=`` / ``?q=``.
 *
 * @param {URLSearchParams|null|undefined} params Router search params.
 * @returns {string} Trimmed query, 0–200 characters, or empty when absent.
 */
export function invoicesSearchFromParams(params) {
  if (!params || typeof params.get !== 'function') return '';
  const raw = params.get('search') || params.get('q') || '';
  return String(raw).trim().slice(0, 200);
}
