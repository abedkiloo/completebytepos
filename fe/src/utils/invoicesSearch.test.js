import { invoicesSearchFromParams } from './invoicesSearch';

describe('invoicesSearchFromParams (unit)', () => {
  it('reads search and caps length', () => {
    expect(invoicesSearchFromParams(new URLSearchParams('search=Acme+Duka'))).toBe('Acme Duka');
    expect(invoicesSearchFromParams(new URLSearchParams('q=Shop'))).toBe('Shop');
    expect(invoicesSearchFromParams(null)).toBe('');
    expect(invoicesSearchFromParams(undefined)).toBe('');
    expect(invoicesSearchFromParams({})).toBe('');
    const long = 'x'.repeat(250);
    expect(invoicesSearchFromParams(new URLSearchParams(`search=${long}`)).length).toBe(200);
  });

  it('security: does not treat script-looking params as executable', () => {
    const raw = '<script>alert(1)</script>';
    const out = invoicesSearchFromParams(new URLSearchParams(`search=${encodeURIComponent(raw)}`));
    expect(out).toBe(raw);
    expect(out).not.toMatch(/^javascript:/i);
  });
});
