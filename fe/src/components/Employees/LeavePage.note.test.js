import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

import LeavePage from './LeavePage';

let mockSearch = new URLSearchParams();
const mockSetSearchParams = jest.fn((next) => {
  if (typeof next === 'function') {
    mockSearch = next(mockSearch);
  } else if (next instanceof URLSearchParams) {
    mockSearch = next;
  } else {
    mockSearch = new URLSearchParams(next);
  }
});

jest.mock('react-router-dom', () => ({
  MemoryRouter: ({ children }) => <>{children}</>,
  Link: ({ to, children, ...props }) => (
    <a href={typeof to === 'string' ? to : '#'} {...props}>
      {children}
    </a>
  ),
  useNavigate: () => jest.fn(),
  useSearchParams: () => [mockSearch, mockSetSearchParams],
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
const { toast } = require('../../utils/toast');

function seedAuth({
  role = 'manager',
  roleName = 'Manager',
  permissions = [
    { module: 'employees', action: 'leave_request', name: 'employees.leave_request' },
    { module: 'employees', action: 'leave_approve', name: 'employees.leave_approve' },
  ],
} = {}) {
  localStorage.setItem(
    'user',
    JSON.stringify({
      id: 2,
      first_name: 'Mo',
      last_name: 'Lead',
      username: 'manager',
    })
  );
  localStorage.setItem(
    'profile',
    JSON.stringify({ role, custom_role: { name: roleName } })
  );
  localStorage.setItem('permissions', JSON.stringify(permissions));
}

function approvedRow(overrides = {}) {
  return {
    id: 7,
    user_id: 8,
    kind: 'leave',
    day: '2026-12-28',
    note: 'Family travel upcountry.',
    status: 'approved',
    requester_name: 'Asha',
    can_decide: false,
    can_edit_note: true,
    decision_note: 'Cover arranged with Grace.',
    decided_by_name: 'Mo Lead',
    decided_at: '2026-12-20T10:00:00Z',
    ...overrides,
  };
}

function renderLeave(query = 'view=requests') {
  mockSearch = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query);
  return render(<LeavePage />);
}

beforeEach(() => {
  mockSearch = new URLSearchParams();
  mockSetSearchParams.mockClear();
  localStorage.setItem('enabled_modules', JSON.stringify({
    employees: {
      is_enabled: true,
      features: { leave_requests: { is_enabled: true } },
    },
  }));
  seedAuth();
  leaveAPI.list.mockResolvedValue({
    data: {
      results: [approvedRow()],
      allowance: { limit: 2, used: 1, remaining: 1, custom: false, month: '2026-12' },
      can_configure: false,
    },
  });
  leaveAPI.updateNote.mockResolvedValue({
    data: approvedRow({ decision_note: 'Cover with Peter.' }),
  });
  leaveAPI.coverage.mockResolvedValue({
    data: { week_start: '2026-12-21', week_end: '2026-12-27', days: [], staff: [] },
  });
});

test('corrected manager note stays editable after a decision', async () => {
  renderLeave();
  const detail = await screen.findByTestId('leave-approvals-detail');
  const noteField = within(detail).getByLabelText('Note from manager');
  expect(noteField).toHaveValue('Cover arranged with Grace.');
  fireEvent.change(noteField, { target: { value: 'Cover with Peter.' } });
  fireEvent.click(within(detail).getByRole('button', { name: 'Save note' }));
  await waitFor(() => expect(leaveAPI.updateNote).toHaveBeenCalledWith(7, {
    note: 'Cover with Peter.',
  }));
  expect(toast.success).toHaveBeenCalled();
});

test('declined manager note cannot be saved blank', async () => {
  leaveAPI.list.mockResolvedValue({
    data: {
      results: [approvedRow({
        status: 'rejected',
        decision_note: 'Need you in',
      })],
      allowance: { limit: 2, used: 1, remaining: 1, custom: false, month: '2026-12' },
      can_configure: false,
    },
  });
  renderLeave();
  const detail = await screen.findByTestId('leave-approvals-detail');
  fireEvent.change(within(detail).getByLabelText('Note from manager'), {
    target: { value: '   ' },
  });
  expect(within(detail).getByRole('button', { name: 'Save note' })).toBeDisabled();
  expect(leaveAPI.updateNote).not.toHaveBeenCalled();
});

test('staff still see the manager note read-only', async () => {
  seedAuth({
    role: 'cashier',
    roleName: 'Sales Personnel',
    permissions: [
      { module: 'employees', action: 'leave_request', name: 'employees.leave_request' },
    ],
  });
  leaveAPI.list.mockResolvedValue({
    data: {
      results: [approvedRow({ user_id: 2, can_edit_note: false })],
      allowance: { limit: 2, used: 1, remaining: 1, custom: false, month: '2026-12' },
      can_configure: false,
    },
  });
  mockSearch = new URLSearchParams();
  render(<LeavePage />);
  fireEvent.click(await screen.findByTestId('leave-row'));
  const detail = await screen.findByTestId('leave-day-detail');
  expect(within(detail).getByTestId('leave-manager-note')).toHaveTextContent('Cover arranged');
  expect(within(detail).queryByRole('button', { name: 'Save note' })).not.toBeInTheDocument();
});

test('module off hides leave and does not save a manager note', async () => {
  localStorage.setItem('enabled_modules', JSON.stringify({
    employees: {
      is_enabled: true,
      features: { leave_requests: { is_enabled: false } },
    },
  }));
  renderLeave();
  expect((await screen.findAllByText(/Leave requests are switched off/i)).length).toBeGreaterThan(0);
  expect(leaveAPI.updateNote).not.toHaveBeenCalled();
});
