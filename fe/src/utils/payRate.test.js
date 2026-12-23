import { formatPayRate, prorationNote } from './payRate';

describe('payRate', () => {
  it('unit: formats stored fractions and typed percents', () => {
    expect(formatPayRate('0.15')).toBe('15.00%');
    expect(formatPayRate(15)).toBe('15.00%');
    expect(formatPayRate(null)).toBeNull();
  });

  it('corrected: 15 is shown as 15% not 1500%', () => {
    expect(formatPayRate('15')).toBe('15.00%');
    expect(formatPayRate('15')).not.toBe('1500.00%');
  });

  it('unit: proration note uses days worked', () => {
    expect(prorationNote({ prorated: true, days_worked: 8, period_days: 31 })).toBe(
      'Prorated 8/31 days'
    );
    expect(prorationNote({ prorated: false })).toBe('');
    expect(prorationNote(null)).toBe('');
  });

  it('stress: formats many rates without throwing', () => {
    for (let i = 0; i < 200; i += 1) {
      expect(formatPayRate(i % 2 === 0 ? '0.03' : '3')).toBe('3.00%');
    }
  });

  it('security: non-numeric rate stays a string and does not throw', () => {
    expect(formatPayRate('<script>')).toBe('<script>');
  });
});
