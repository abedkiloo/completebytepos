import { newIdempotencyKey, withIdempotency } from './idempotencyKey';

describe('idempotencyKey', () => {
  test('newIdempotencyKey returns a non-empty string', () => {
    const key = newIdempotencyKey();
    expect(typeof key).toBe('string');
    expect(key.length).toBeGreaterThanOrEqual(8);
    expect(key.length).toBeLessThanOrEqual(64);
  });

  test('withIdempotency reuses provided key', () => {
    const cfg = withIdempotency('same-key-1');
    expect(cfg.idempotencyKey).toBe('same-key-1');
    expect(cfg.headers['Idempotency-Key']).toBe('same-key-1');
  });

  test('withIdempotency mints when omitted', () => {
    const cfg = withIdempotency();
    expect(cfg.headers['Idempotency-Key']).toBe(cfg.idempotencyKey);
    expect(cfg.idempotencyKey.length).toBeGreaterThanOrEqual(8);
  });

  test('stress: many keys stay unique', () => {
    const keys = new Set(Array.from({ length: 200 }, () => newIdempotencyKey()));
    expect(keys.size).toBe(200);
  });
});
