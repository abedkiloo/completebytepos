/**
 * Stable Idempotency-Key helpers for POS writes (create / holding / checkout).
 * Reuse the same key across retries of the identical request body.
 */

/**
 * Build a new Idempotency-Key (UUID when available).
 * @returns {string} Key length 8–64 characters.
 */
export function newIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Axios config fragment with Idempotency-Key header.
 * @param {string} [key] Existing key to reuse on retry; omit to mint a new one.
 * @returns {{ headers: { 'Idempotency-Key': string }, idempotencyKey: string }}
 */
export function withIdempotency(key) {
  const idempotencyKey = key || newIdempotencyKey();
  return {
    idempotencyKey,
    headers: { 'Idempotency-Key': idempotencyKey },
  };
}
