/**
 * Pay-rate helpers for payroll UI.
 *
 * Stored rates are fractions (`0.15` = 15%). Clerks may type `15` for 15%;
 * values greater than 1 are treated as percents.
 */

/**
 * Convert a typed or stored rate to a display percent string.
 *
 * @param {string|number|null|undefined} rate Fraction (`0.15`) or percent (`15`).
 * @returns {string|null} e.g. `15.00%`, or null when blank/invalid.
 */
export function formatPayRate(rate) {
  if (rate == null || rate === '') return null;
  const n = Number(rate);
  if (Number.isNaN(n)) return String(rate);
  const fraction = n > 1 ? n / 100 : n;
  return `${(fraction * 100).toFixed(2)}%`;
}

/**
 * Human note when a payslip or preview used mid-join proration.
 *
 * @param {object|null|undefined} proration Meta from calculate / estimate.
 * @param {boolean} [proration.prorated]
 * @param {number} [proration.days_worked] Inclusive days in the period, ≥ 0.
 * @param {number} [proration.period_days] Denominator days, typically 28–31.
 * @returns {string} Empty when not prorated.
 */
export function prorationNote(proration) {
  if (!proration || !proration.prorated) return '';
  const worked = proration.days_worked;
  const days = proration.period_days;
  if (worked == null || days == null) return 'Prorated for mid-month join';
  return `Prorated ${worked}/${days} days`;
}
