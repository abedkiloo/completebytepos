/**
 * Notes that must be ticked block the assignee. Other notes never block.
 * Returned-sale notices cannot be ticked — the sale itself must be fixed.
 */

import {
  noticeRequiresDebtCollectionFix,
  noticeRequiresEditFix,
  noticeRequiresSaleFix,
} from './approvalReturn';
import { sortByPriorityThen } from './dailyNotesPriority';

export function isStickyNote(note) {
  return Boolean(note?.is_sticky);
}

export function isGeneralNote(note) {
  return !isStickyNote(note);
}

export function isNoteDone(note) {
  return Boolean(note?.is_done);
}

export function unresolvedStickyNotes(notes = []) {
  return (Array.isArray(notes) ? notes : []).filter(
    (note) => isStickyNote(note) && !isNoteDone(note),
  );
}

export function hasBlockingStickyNotes(notes = []) {
  return unresolvedStickyNotes(notes).length > 0;
}

export function unresolvedInboxNotes(notes = []) {
  return (Array.isArray(notes) ? notes : []).filter((note) => !isNoteDone(note));
}

export function hasInboxNotes(notes = []) {
  return unresolvedInboxNotes(notes).length > 0;
}

export function canEditDailyNote(note, userId) {
  return isNoteAuthor(note, userId);
}

export function noteKindLabel(note) {
  if (noticeRequiresSaleFix(note)) return 'Fix sale';
  if (noticeRequiresDebtCollectionFix(note)) return 'Fix collection';
  return isStickyNote(note) ? 'Must tick' : 'Note';
}

/**
 * One-line preview for note list rows (Apple Notes–style secondary line).
 *
 * @param {object|null|undefined} note
 * @param {number} [maxLen=110]
 * @returns {string}
 */
export function notePreviewText(note, maxLen = 110) {
  const raw = String(note?.content || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return '';
  const limit = Number.isFinite(maxLen) && maxLen > 24 ? maxLen : 110;
  if (raw.length <= limit) return raw;
  return `${raw.slice(0, limit - 1).trimEnd()}…`;
}

export function noteBoardColumn(note) {
  // Done always wins — Mark done must land in Past even if a stale
  // board_column / in_progress flag is still on the client payload.
  if (isNoteDone(note)) return 'past';
  const raw = (note?.board_column || '').toString().trim().toLowerCase();
  if (raw === 'todo' || raw === 'doing' || raw === 'past') return raw;
  if (note?.in_progress) return 'doing';
  return 'todo';
}

export function notesForBoardColumn(notes = [], column) {
  return (Array.isArray(notes) ? notes : []).filter(
    (note) => noteBoardColumn(note) === column,
  );
}

export const NOTE_BOARD_COLUMNS = [
  { id: 'todo', title: 'To do' },
  { id: 'doing', title: 'Doing' },
  { id: 'past', title: 'Past' },
];

export function isNoteAuthor(note, userId) {
  if (!note || userId == null) return false;
  return note.author === userId || note.author_id === userId;
}

export function isNoteAssignee(note, userId) {
  if (!note || userId == null) return false;
  return note.assigned_to === userId || note.assigned_to_id === userId;
}

/** Assignee, author, or admin (view-all) may tick / untick. Returned sales/collections cannot. */
export function canToggleDailyNote(note, userId, viewAll = false) {
  if (noticeRequiresEditFix(note)) return false;
  if (viewAll) return true;
  return isNoteAuthor(note, userId) || isNoteAssignee(note, userId);
}

export function sortDailyNotes(notes = []) {
  return [...(Array.isArray(notes) ? notes : [])].sort((a, b) => {
    const stickyDelta = Number(isStickyNote(b)) - Number(isStickyNote(a));
    if (stickyDelta) return stickyDelta;
    const doneDelta = Number(isNoteDone(a)) - Number(isNoteDone(b));
    if (doneDelta) return doneDelta;
    return sortByPriorityThen(a, b, () =>
      String(b.created_at || '').localeCompare(String(a.created_at || '')),
    );
  });
}
