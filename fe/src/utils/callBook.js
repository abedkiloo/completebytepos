/**
 * Labels and summary text for the weekly call book.
 *
 * Weekdays are Monday–Friday only (indexes 0–4). Outcomes are the four
 * marks the API accepts. Count lines never include a phone number.
 * The screen copies a number. It does not place the call.
 */

export const WEEKDAY_LABELS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

export const CALL_OUTCOMES = [
  { value: 'called', label: 'Called', tone: 'success' },
  { value: 'ask_later', label: 'Call later', tone: 'warning' },
  { value: 'no_answer', label: 'No answer', tone: 'outline' },
  { value: 'unreachable', label: 'Unreachable', tone: 'destructive' },
];

/**
 * Monday–Friday name for a weekday index.
 *
 * @param {number} index Weekday 0–4. Anything else returns an empty string.
 * @returns {string} Label, at most 9 characters.
 */
export function weekdayLabel(index) {
  if (index < 0 || index > 4) return '';
  return WEEKDAY_LABELS[index] || '';
}

/**
 * Sub-counties shown on one day's header.
 *
 * @param {object} day Day row from the book summary.
 * @param {number} [limit] Names to show, 1–40. Extra names become a count.
 * @returns {string} Comma-separated names, or an empty string.
 */
export function daySubCountyLabel(day, limit = 4) {
  const names = Array.isArray(day?.sub_counties)
    ? day.sub_counties.map((name) => String(name || '').trim()).filter(Boolean).slice(0, 40)
    : [];
  const cap = Math.min(40, Math.max(1, Number(limit) || 4));
  const shown = names.slice(0, cap);
  if (!shown.length) return '';
  const extra = names.length - shown.length;
  return extra > 0 ? `${shown.join(', ')} +${extra} more` : shown.join(', ');
}

/**
 * Staff-facing name for a call outcome.
 *
 * @param {string} outcome `called`, `ask_later`, `no_answer`, or `unreachable`.
 * @returns {string} Short label, or an empty string when unknown.
 */
export function outcomeLabel(outcome) {
  const match = CALL_OUTCOMES.find((item) => item.value === outcome);
  return match ? match.label : '';
}

/**
 * Coverage sentence for the book header.
 *
 * @param {object|null} summary API summary with called, callable, cannot_call.
 * @returns {string} One sentence. Empty when summary is missing. No phone.
 */
export function callBookCountLine(summary) {
  if (!summary) return '';
  const called = Number(summary.called) || 0;
  const callable = Number(summary.callable) || 0;
  const cannot = Number(summary.cannot_call) || 0;
  return `Called ${called} of ${callable}. ${cannot} cannot be called.`;
}

/**
 * Calendar-day call volume for one weekday (matches day-log `count`).
 *
 * Prefers ``called_on_day`` from the API. Falls back to plan ``called`` when
 * older payloads omit the field.
 *
 * @param {object|null|undefined} day Day row from ``summary.days``.
 * @returns {number} Non-negative integer. 0 when missing.
 */
export function callDayRecordedCount(day) {
  if (!day) return 0;
  if (day.called_on_day != null && day.called_on_day !== '') {
    return Math.max(0, Number(day.called_on_day) || 0);
  }
  return Math.max(0, Number(day.called) || 0);
}

/**
 * Day-plan row for one weekday from the book summary.
 *
 * ``called`` / ``called_on_day`` are calendar-day volume (same as the day
 * call log). ``not_called`` / ``callable`` stay plan remaining / plan size.
 *
 * @param {object|null|undefined} summary API summary with `days`.
 * @param {number} weekday Weekday index 0–4 (Monday–Friday).
 * @returns {{weekday: number, called: number, called_on_day: number, not_called: number, callable: number}|null}
 *   Counts for that day, or null when summary/day is missing. Never a phone.
 */
export function callDayPlanCounts(summary, weekday) {
  const index = Number(weekday);
  if (!summary || Number.isNaN(index) || index < 0 || index > 4) return null;
  const days = Array.isArray(summary.days) ? summary.days : [];
  const match = days.find((item) => Number(item?.weekday) === index);
  if (!match) {
    return { weekday: index, called: 0, called_on_day: 0, not_called: 0, callable: 0 };
  }
  const calledOnDay = callDayRecordedCount(match);
  return {
    weekday: index,
    called: calledOnDay,
    called_on_day: calledOnDay,
    not_called: Math.max(0, Number(match.not_called) || 0),
    callable: Math.max(0, Number(match.callable) || 0),
  };
}

/**
 * Live ticker for one day: calendar-day called vs plan still to call.
 *
 * @param {object|null|undefined} day Day counts (`called` / `called_on_day`,
 *   `not_called`, optional `callable`).
 * @param {object} [options]
 * @param {boolean} [options.includeCallable=false] Append "of N on plan" when true.
 * @returns {string} Short ticker. Empty when day is missing. No phone numbers.
 */
export function callDayPlanTicker(day, options = {}) {
  if (!day) return '';
  const called = callDayRecordedCount(day);
  const notCalled = Math.max(0, Number(day.not_called) || 0);
  const includeCallable = Boolean(options.includeCallable);
  const callable = Math.max(0, Number(day.callable) || 0);
  const base = `${called} called · ${notCalled} not called`;
  if (!includeCallable || callable <= 0) return base;
  return `${base} · ${callable} on plan`;
}

/**
 * People marked called on the Nairobi calendar day (in or out of plan).
 *
 * @param {object|null|undefined} summary API summary with `called_today`.
 * @returns {number} Non-negative integer. 0 when missing.
 */
export function callTodayRecordedCount(summary) {
  return Math.max(0, Number(summary?.called_today) || 0);
}

/**
 * Short line for calendar-day call volume.
 *
 * @param {object|null|undefined} summary API summary with `called_today`.
 * @returns {string} e.g. "5 recorded today". Empty when summary missing.
 */
export function callTodayRecordedLabel(summary) {
  if (!summary) return '';
  const count = callTodayRecordedCount(summary);
  return `${count} recorded today`;
}

/**
 * Share of the week already recorded, as a whole percent.
 *
 * @param {number} called Customers with a result this week. 0 or more.
 * @param {number} callable Customers with a usable number. 0 or more.
 * @returns {number} 0–100. Zero when there is nobody to call.
 */
export function callCoveragePercent(called, callable) {
  const done = Number(called) || 0;
  const total = Number(callable) || 0;
  if (total <= 0 || done <= 0) return 0;
  return Math.min(100, Math.round((done / total) * 100));
}

/**
 * Short customer type for the call workspace.
 *
 * @param {string} segment Buyer segment from the book row.
 * @returns {string} At most 20 characters. Never a phone number.
 */
export function customerCategoryLabel(segment) {
  if (segment === 'dormant') return 'Dormant';
  if (segment === 'at_risk') return 'Cooling off';
  if (!segment || segment === 'none') return 'Not yet a buyer';
  return 'Existing customer';
}

/**
 * Unique caller names from a week of call entries.
 *
 * @param {Array<{called_by?: string}>|null|undefined} callers API caller rows.
 * @returns {string} Comma-separated names, at most 5 shown then "+N more".
 *   Empty when there are no names. Never a phone number.
 */
export function callerNamesLine(callers) {
  if (!Array.isArray(callers) || !callers.length) return '';
  const names = [];
  const seen = new Set();
  for (const entry of callers) {
    const name = String(entry?.called_by || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  if (!names.length) return '';
  if (names.length <= 5) return names.join(', ');
  return `${names.slice(0, 5).join(', ')} +${names.length - 5} more`;
}

/**
 * Short note when last week's callers differ from this week's.
 *
 * @param {object|null|undefined} row Call-book row with caller lists.
 * @returns {string} One sentence, or empty when unchanged / incomplete.
 */
export function callerChangedLine(row) {
  if (!row?.caller_changed) return '';
  const thisWeek = callerNamesLine(row.callers_this_week);
  const lastWeek = callerNamesLine(row.callers_last_week);
  if (!thisWeek || !lastWeek) return 'Different people called this week.';
  return `This week: ${thisWeek}. Last week: ${lastWeek}.`;
}

/**
 * Claim message when another person owns the customer for the day.
 *
 * @param {object|null|undefined} hold Hold payload from the book.
 * @returns {string} Message for the UI. Empty when free or held by me.
 */
export function dayClaimBlockedLine(hold) {
  if (!hold || hold.held_by_me) return '';
  const name = String(hold.held_by || 'Another staff member').trim() || 'Another staff member';
  return `${name} claimed this customer for today. Only one person can call them today.`;
}

/**
 * Sub-county choices for one county in the place filter.
 *
 * @param {Array<{county: string, sub_counties?: string[]}>|null|undefined} locations
 *   County choices from the book (`locations`). At most 100 counties.
 * @param {string} county Chosen county name, 0–100 characters. Blank returns [].
 * @returns {string[]} Sub-county names for that county, 0–100 names. Matching
 *   ignores case. Empty when the county is not in the list. No phone numbers.
 */
export function subCountiesForCounty(locations, county) {
  const key = String(county || '').trim().toLowerCase();
  if (!key || !Array.isArray(locations)) return [];
  const match = locations.find(
    (item) => String(item?.county || '').trim().toLowerCase() === key,
  );
  if (!match || !Array.isArray(match.sub_counties)) return [];
  return match.sub_counties
    .map((name) => String(name || '').trim())
    .filter(Boolean)
    .slice(0, 100);
}

/**
 * Ward choices for one sub-county inside a county in the place filter.
 *
 * @param {Array<{county: string, wards_by_sub_county?: Record<string, string[]>}>|null|undefined} locations
 *   County choices from the book (`locations`). At most 100 counties.
 * @param {string} county Chosen county name, 0–100 characters. Blank returns [].
 * @param {string} subCounty Chosen sub-county name, 0–100 characters. Blank returns [].
 * @returns {string[]} Ward names for that sub-county, 0–100 names. Matching
 *   ignores case. Empty when the county or sub-county is not in the list. No phone numbers.
 */
export function wardsForSubCounty(locations, county, subCounty) {
  const countyKey = String(county || '').trim().toLowerCase();
  const subKey = String(subCounty || '').trim().toLowerCase();
  if (!countyKey || !subKey || !Array.isArray(locations)) return [];
  const match = locations.find(
    (item) => String(item?.county || '').trim().toLowerCase() === countyKey,
  );
  const wardsMap = match?.wards_by_sub_county;
  if (!wardsMap || typeof wardsMap !== 'object') return [];
  const entry = Object.entries(wardsMap).find(
    ([name]) => String(name || '').trim().toLowerCase() === subKey,
  );
  if (!entry || !Array.isArray(entry[1])) return [];
  return entry[1]
    .map((name) => String(name || '').trim())
    .filter(Boolean)
    .slice(0, 100);
}

/**
 * Short label for the chosen place, such as `Nairobi · Westlands · Parklands`.
 *
 * @param {string} county County name, 0–100 characters. Blank is skipped.
 * @param {string} [subCounty] Sub-county name, 0–100 characters. Blank is skipped.
 * @param {string} [ward] Ward name, 0–100 characters. Blank is skipped.
 * @returns {string} Joined label, at most 310 characters. Empty when all are blank.
 */
export function callPlaceLabel(county, subCounty = '', ward = '') {
  return [county, subCounty, ward]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .join(' · ');
}
