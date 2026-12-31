import {
  LEAVE_NOTE_MAX,
  addDays,
  formatLeaveDay,
  kindLabel,
  mondayOf,
  statusDisplay,
} from './leaveDisplay';

test('kind and status labels match the leave UI copy', () => {
  expect(kindLabel('leave')).toBe('Annual leave');
  expect(kindLabel('sick')).toBe('Sick leave');
  expect(statusDisplay('pending').label).toBe('Waiting');
  expect(statusDisplay('approved').label).toBe('Approved');
  expect(statusDisplay('rejected').label).toBe('Declined');
});

test('leave notes allow 1000 characters', () => {
  expect(LEAVE_NOTE_MAX).toBe(1000);
});

test('week helpers stay on Monday and shift by whole days', () => {
  expect(mondayOf('2026-12-17')).toBe('2026-12-14');
  expect(addDays('2026-12-14', 7)).toBe('2026-12-21');
  expect(formatLeaveDay('2026-12-28')).toMatch(/28/);
});
