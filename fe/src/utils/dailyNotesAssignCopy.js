/**
 * Shared assign / must-tick copy for Daily notes (web + mobile parity).
 * Keep wording in sync with mobile `dailyNotesAssignCopy` helpers.
 */

export const ASSIGN_SECTION_LABEL = 'Assign to';

export const ASSIGN_MODE_SOMEONE = 'Someone';
export const ASSIGN_MODE_ROLE = 'Everyone in a role';
export const ASSIGN_MODE_EVERYONE = 'Everyone';

export const ASSIGN_PERSON_PLACEHOLDER = 'Select staff member…';
export const ASSIGN_ROLE_PLACEHOLDER = 'Select role…';

export const ASSIGN_EVERYONE_HINT =
  'Sends a copy to every active staff member in the system.';

export const ASSIGN_HELPER =
  'Pick who should see and action this note. Optional for a personal journal; required when Must tick is on.';

export const ASSIGN_STICKY_REQUIRED =
  'Must-tick notes need a person, a role, or everyone so someone can tick them.';

export const ASSIGN_STICKY_VALIDATION =
  'Assign this note to a person, a role, or everyone.';

export const MUST_TICK_LABEL =
  'Must tick — the person assigned cannot use the system until they tick this';

export const MUST_TICK_SELF =
  'This note will block you until you tick it.';

/**
 * Board / list line for who the note is for.
 *
 * @param {{ assigned_to_name?: string, assigned_role_name?: string }} note
 * @returns {string} Empty when unassigned; otherwise "Assigned to …".
 */
export function noteAssignedToLabel(note) {
  const person = String(note?.assigned_to_name || '').trim();
  const role = String(note?.assigned_role_name || '').trim();
  if (person && role) return `Assigned to ${role} · ${person}`;
  if (role) return `Assigned to ${role}`;
  if (person) return `Assigned to ${person}`;
  return '';
}
