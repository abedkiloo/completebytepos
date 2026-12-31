import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

import LeavePage from './LeavePage';
import { LEAVE_NOTE_MAX } from './leaveDisplay';

let mockSearch = new URLSearchParams();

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

function seedStaff() {
  localStorage.setItem(
    'user',
    JSON.stringify({ id: 9, first_name: 'Asha', last_name: 'Wanjiku', username: 'asha' })
  );
  localStorage.setItem(
    'profile',
    JSON.stringify({ role: 'cashier', custom_role: { name: 'Sales Personnel' } })
  );
  localStorage.setItem('permissions', JSON.stringify([
    { module: 'employees', action: 'leave_request', name: 'employees.leave_request' },
  ]));
}

beforeEach(() => {
  mockSearch = new URLSearchParams();
  localStorage.setItem('enabled_modules', JSON.stringify({
    employees: {
      is_enabled: true,
      features: { leave_requests: { is_enabled: true } },
    },
  }));
  seedStaff();
  leaveAPI.list.mockResolvedValue({
    data: {
      results: [],
      allowance: { limit: 2, used: 0, remaining: 2, custom: false, month: '2026-12' },
      can_configure: false,
    },
  });
  leaveAPI.create.mockResolvedValue({ data: { id: 5 } });
});

test('corrected request note accepts more than 300 characters', async () => {
  const longNote = 'Please cover the till, supplier calls, and Friday count. '.repeat(8);
  expect(longNote.length).toBeGreaterThan(300);
  expect(longNote.length).toBeLessThanOrEqual(LEAVE_NOTE_MAX);
  render(<LeavePage />);
  fireEvent.click(await screen.findByRole('button', { name: /Request leave/i }));
  expect(screen.getByText(`0/${LEAVE_NOTE_MAX}`)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Day'), { target: { value: '2026-12-31' } });
  fireEvent.change(screen.getByLabelText('Note'), { target: { value: longNote } });
  expect(screen.getByLabelText('Note')).toHaveValue(longNote);
  fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
  await waitFor(() => expect(leaveAPI.create).toHaveBeenCalledWith({
    kind: 'leave',
    day: '2026-12-31',
    note: longNote.trim(),
  }));
});

test('module off hides leave and does not send a long note', async () => {
  localStorage.setItem('enabled_modules', JSON.stringify({
    employees: {
      is_enabled: true,
      features: { leave_requests: { is_enabled: false } },
    },
  }));
  render(<LeavePage />);
  expect((await screen.findAllByText(/Leave requests are switched off/i)).length).toBeGreaterThan(0);
  expect(leaveAPI.create).not.toHaveBeenCalled();
});
