import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';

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

function seedAuth(permissions) {
  localStorage.setItem(
    'user',
    JSON.stringify({ id: 8, first_name: 'Asha', last_name: 'Wanjiku', username: 'asha' })
  );
  localStorage.setItem(
    'profile',
    JSON.stringify({ role: 'cashier', custom_role: { name: 'Sales Personnel' } })
  );
  localStorage.setItem('permissions', JSON.stringify(permissions));
}

beforeEach(() => {
  mockSearch = new URLSearchParams('view=requests');
  localStorage.setItem('enabled_modules', JSON.stringify({
    employees: {
      is_enabled: true,
      features: { leave_requests: { is_enabled: true } },
    },
  }));
  leaveAPI.list.mockResolvedValue({
    data: {
      results: [{
        id: 7,
        user_id: 8,
        kind: 'leave',
        day: '2026-12-28',
        note: 'Family travel.',
        status: 'approved',
        requester_name: 'Asha',
        can_decide: false,
        can_edit_note: false,
        decision_note: 'Cover arranged.',
        decided_by_name: 'Mo Lead',
        decided_at: '2026-12-20T10:00:00Z',
      }],
      allowance: { limit: 2, used: 1, remaining: 1, custom: false, month: '2026-12' },
      can_configure: false,
    },
  });
});

test('staff without leave_approve cannot edit a manager note', async () => {
  seedAuth([
    { module: 'employees', action: 'leave_request', name: 'employees.leave_request' },
  ]);
  mockSearch = new URLSearchParams();
  render(<LeavePage />);
  fireEvent.click(await screen.findByTestId('leave-row'));
  const detail = await screen.findByTestId('leave-day-detail');
  expect(within(detail).getByTestId('leave-manager-note')).toHaveTextContent('Cover arranged');
  expect(screen.queryByRole('button', { name: 'Save note' })).not.toBeInTheDocument();
  expect(leaveAPI.updateNote).not.toHaveBeenCalled();
});

test('approver without can_edit_note cannot save a manager note', async () => {
  seedAuth([
    { module: 'employees', action: 'leave_request', name: 'employees.leave_request' },
    { module: 'employees', action: 'leave_approve', name: 'employees.leave_approve' },
  ]);
  render(<LeavePage />);
  const detail = await screen.findByTestId('leave-approvals-detail');
  expect(within(detail).getByTestId('leave-manager-note')).toHaveTextContent('Cover arranged');
  expect(within(detail).queryByRole('button', { name: 'Save note' })).not.toBeInTheDocument();
  expect(leaveAPI.updateNote).not.toHaveBeenCalled();
});
