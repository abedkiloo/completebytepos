import {
  ASSIGN_MODE_ROLE,
  ASSIGN_SECTION_LABEL,
  noteAssignedToLabel,
} from './dailyNotesAssignCopy';

describe('dailyNotesAssignCopy', () => {
  test('keeps assign section labels stable for web/mobile parity', () => {
    expect(ASSIGN_SECTION_LABEL).toBe('Assign to');
    expect(ASSIGN_MODE_ROLE).toBe('Everyone in a role');
  });

  test('noteAssignedToLabel formats person, role, and both', () => {
    expect(noteAssignedToLabel({})).toBe('');
    expect(noteAssignedToLabel({ assigned_to_name: 'Ann' })).toBe('Assigned to Ann');
    expect(noteAssignedToLabel({ assigned_role_name: 'Sales' })).toBe('Assigned to Sales');
    expect(
      noteAssignedToLabel({ assigned_to_name: 'Ann', assigned_role_name: 'Sales' }),
    ).toBe('Assigned to Sales · Ann');
  });
});
