import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

import LeavePage from './LeavePage';

let mockSearch = new URLSearchParams('view=requests');

jest.mock('react-router-dom', () => ({
  MemoryRouter: ({ children }) => <>{children}</>,
  Link: ({ to, children, ...props }) => (
    <a href={typeof to === 'string' ? to : '#'} {...props}>
      {children}
    </a>
  ),
  useNavigate: () => jest.fn(),
  useSearchParams: () => [mockSearch, jest.fn()],
}));

jest.mock('../../services/api', () => ({
  leaveAPI: {
    list: jest.fn(),
    create: jest.fn(),
    decide: jest.fn(),
    updateNote: jest.fn(),
    allowance: jest.fn(),
    saveAllowance: jest.fn(),
    coverage: jest.fn(),
  },
}));

jest.mock('../../utils/toast', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

const { leaveAPI } = require('../../services/api');

beforeEach(() => {
  mockSearch = new URLSearchParams('view=requests');
  localStorage.setItem('enabled_modules', JSON.stringify({
    employees: {
      is_enabled: true,
      features: { leave_requests: { is_enabled: true } },
    },
  }));
  localStorage.setItem(
    'user',
    JSON.stringify({ id: 2, first_name: 'Mo', last_name: 'Lead', username: 'manager' })
  );
  localStorage.setItem(
    'profile',
    JSON.stringify({ role: 'manager', custom_role: { name: 'Manager' } })
  );
  localStorage.setItem('permissions', JSON.stringify([
    { module: 'employees', action: 'leave_request', name: 'employees.leave_request' },
    { module: 'employees', action: 'leave_approve', name: 'employees.leave_approve' },
  ]));
  leaveAPI.list.mockResolvedValue({
    data: {
      results: [{
        id: 7,
        user_id: 8,
        kind: 'leave',
        day: '2026-12-28',
        note: 'Travel',
        status: 'approved',
        requester_name: 'Asha',
        can_decide: false,
        can_edit_note: true,
        decision_note: 'Start',
        decided_by_name: 'Mo Lead',
        decided_at: '2026-12-20T10:00:00Z',
      }],
      allowance: { limit: 2, used: 1, remaining: 1, custom: false, month: '2026-12' },
      can_configure: false,
    },
  });
  leaveAPI.updateNote.mockResolvedValue({ data: { status: 'approved' } });
});

test('repeated manager-note saves still call the note API', async () => {
  render(<LeavePage />);
  const detail = await screen.findByTestId('leave-approvals-detail');
  for (let index = 0; index < 40; index += 1) {
    const text = `Note ${index}`;
    fireEvent.change(within(detail).getByLabelText('Note from manager'), {
      target: { value: text },
    });
    fireEvent.click(within(detail).getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(leaveAPI.updateNote).toHaveBeenLastCalledWith(7, { note: text }));
  }
  expect(leaveAPI.updateNote).toHaveBeenCalledTimes(40);
});
