import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

import LeavePage from './LeavePage';
import LeaveSettingsPage from './LeaveSettingsPage';

// react-router-dom v7 named exports are undefined under CRA Jest ESM interop.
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
  role = 'admin',
  roleName = 'Admin',
  permissions = [
    { module: 'employees', action: 'leave_request', name: 'employees.leave_request' },
    { module: 'employees', action: 'leave_approve', name: 'employees.leave_approve' },
  ],
} = {}) {
  localStorage.setItem(
    'user',
    JSON.stringify({
      id: 9,
      first_name: 'Mercy',
      last_name: 'Njeri',
      username: 'mercy',
    })
  );
  localStorage.setItem(
    'profile',
    JSON.stringify({ role, custom_role: { name: roleName } })
  );
  localStorage.setItem('permissions', JSON.stringify(permissions));
}

function renderLeave(query = '') {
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
      results: [{
        id: 4,
        user_id: 8,
        kind: 'sick',
        day: '2026-11-20',
        note: 'Fever',
        status: 'pending',
        requester_name: 'Asha',
        can_decide: true,
        decision_note: '',
        decided_by_name: '',
        decided_at: '',
      }],
      allowance: { limit: 1, used: 0, remaining: 1, custom: false, month: '2026-11' },
      can_configure: true,
    },
  });
  leaveAPI.allowance.mockResolvedValue({
    data: { shop_days: 1, people: [{ id: 8, name: 'Asha', monthly_leave_days: null, effective: 1 }] },
  });
  leaveAPI.saveAllowance.mockResolvedValue({ data: { shop_days: 2 } });
  leaveAPI.create.mockResolvedValue({ data: { id: 5 } });
  leaveAPI.decide.mockResolvedValue({ data: { status: 'approved' } });
  leaveAPI.coverage.mockResolvedValue({
    data: {
      week_start: '2026-11-16',
      week_end: '2026-11-22',
      days: [
        '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19',
        '2026-11-20', '2026-11-21', '2026-11-22',
      ],
      staff: [{
        user_id: 8,
        name: 'Asha',
        role: 'Cashier',
        cells: {
          '2026-11-16': { status: 'working', leave_id: null, kind: '' },
          '2026-11-17': { status: 'working', leave_id: null, kind: '' },
          '2026-11-18': { status: 'working', leave_id: null, kind: '' },
          '2026-11-19': { status: 'working', leave_id: null, kind: '' },
          '2026-11-20': { status: 'asked', leave_id: 4, kind: 'sick' },
          '2026-11-21': { status: 'rest', leave_id: null, kind: '' },
          '2026-11-22': { status: 'rest', leave_id: null, kind: '' },
        },
      }],
    },
  });
});

test('approvals show notes and require a decline note', async () => {
  renderLeave('view=requests');
  expect(await screen.findByTestId('leave-approvals-detail')).toBeInTheDocument();
  expect(screen.getByTestId('leave-staff-note')).toHaveTextContent('Fever');
  expect(screen.getByTestId('leave-manager-note')).toHaveTextContent('Waiting for decision');

  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  await waitFor(() => expect(leaveAPI.decide).toHaveBeenCalledWith(4, { decision: 'approved', note: '' }));

  leaveAPI.decide.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
  expect(leaveAPI.decide).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText('Note to staff'), { target: { value: 'Need you in' } });
  fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
  await waitFor(() => expect(leaveAPI.decide).toHaveBeenCalledWith(4, {
    decision: 'rejected',
    note: 'Need you in',
  }));
});

test('my leave shows KPIs and opens day detail with both notes', async () => {
  leaveAPI.list.mockResolvedValue({
    data: {
      results: [{
        id: 7,
        user_id: 9,
        kind: 'leave',
        day: '2026-12-28',
        note: 'Family travel upcountry.',
        status: 'approved',
        requester_name: 'Mercy Njeri',
        can_decide: false,
        decision_note: 'Cover arranged with Grace.',
        decided_by_name: 'Ada Manager',
        decided_at: '2026-12-20T10:00:00Z',
      }],
      allowance: { limit: 2, used: 1, remaining: 1, custom: false, month: '2026-12' },
      can_configure: false,
    },
  });
  seedAuth({
    role: 'cashier',
    roleName: 'Sales Personnel',
    permissions: [
      { module: 'employees', action: 'leave_request', name: 'employees.leave_request' },
    ],
  });

  renderLeave();
  expect(await screen.findByTestId('leave-allowance')).toHaveTextContent('1 of 2');
  fireEvent.click(screen.getByTestId('leave-row'));
  const detail = await screen.findByTestId('leave-day-detail');
  expect(within(detail).getByTestId('leave-staff-note')).toHaveTextContent('Family travel');
  expect(within(detail).getByTestId('leave-manager-note')).toHaveTextContent('Cover arranged');
});

test('request leave sends one day and returns to my leave', async () => {
  seedAuth({
    role: 'cashier',
    roleName: 'Sales Personnel',
    permissions: [
      { module: 'employees', action: 'leave_request', name: 'employees.leave_request' },
    ],
  });
  renderLeave();
  fireEvent.click(await screen.findByRole('button', { name: /Request leave/i }));
  fireEvent.change(screen.getByLabelText('Day'), { target: { value: '2026-11-21' } });
  fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Handover done' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
  await waitFor(() => expect(leaveAPI.create).toHaveBeenCalledWith({
    kind: 'leave',
    day: '2026-11-21',
    note: 'Handover done',
  }));
});

test('team coverage grid loads and opens asked cells', async () => {
  renderLeave('view=coverage');
  expect(await screen.findByTestId('leave-coverage')).toBeInTheDocument();
  expect(leaveAPI.coverage).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Asked' }));
  expect(await screen.findByTestId('leave-day-detail')).toBeInTheDocument();
});

test('leave settings link follows can_configure from the API', async () => {
  renderLeave('view=requests');
  expect(await screen.findByRole('link', { name: /Leave settings/i })).toBeInTheDocument();
});

test('leave settings link is hidden when can_configure is false', async () => {
  leaveAPI.list.mockResolvedValue({
    data: {
      results: [{
        id: 4,
        user_id: 8,
        kind: 'sick',
        day: '2026-11-20',
        note: 'Fever',
        status: 'pending',
        requester_name: 'Asha',
        can_decide: true,
        decision_note: '',
        decided_by_name: '',
        decided_at: '',
      }],
      allowance: { limit: 1, used: 0, remaining: 1, custom: false, month: '2026-11' },
      can_configure: false,
    },
  });
  renderLeave('view=requests');
  expect(await screen.findByTestId('leave-approvals-detail')).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /Leave settings/i })).not.toBeInTheDocument();
});

test('leave settings saves shop allowance and is separate from approvals', async () => {
  render(<LeaveSettingsPage />);
  expect(await screen.findByTestId('leave-settings-shop')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Days off each month for everyone'), { target: { value: '2' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(leaveAPI.saveAllowance).toHaveBeenCalledWith({ monthly_leave_days: 2 }));
  expect(toast.success).toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
});

test('leave settings blocks non-admin users', async () => {
  seedAuth({ role: 'manager', roleName: 'Manager' });
  render(<LeaveSettingsPage />);
  expect(await screen.findByText(/Admin or Super Admin/i)).toBeInTheDocument();
  expect(screen.queryByTestId('leave-settings-shop')).not.toBeInTheDocument();
});
