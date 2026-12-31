import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';

import LeavePage from './LeavePage';
import { LEAVE_NOTE_MAX } from './leaveDisplay';

jest.mock('react-router-dom', () => ({
  MemoryRouter: ({ children }) => <>{children}</>,
  Link: ({ to, children, ...props }) => (
    <a href={typeof to === 'string' ? to : '#'} {...props}>
      {children}
    </a>
  ),
  useNavigate: () => jest.fn(),
  useSearchParams: () => [new URLSearchParams(), jest.fn()],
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

test('request note counter stays correct across long edits', async () => {
  localStorage.setItem('enabled_modules', JSON.stringify({
    employees: {
      is_enabled: true,
      features: { leave_requests: { is_enabled: true } },
    },
  }));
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
  leaveAPI.list.mockResolvedValue({
    data: {
      results: [],
      allowance: { limit: 2, used: 0, remaining: 2, custom: false, month: '2026-12' },
      can_configure: false,
    },
  });
  render(<LeavePage />);
  fireEvent.click(await screen.findByRole('button', { name: /Request leave/i }));
  const field = screen.getByLabelText('Note');
  for (let index = 0; index < 40; index += 1) {
    const text = (`Note ${index}. ` + 'Handover details. '.repeat(30)).slice(0, LEAVE_NOTE_MAX);
    fireEvent.change(field, { target: { value: text } });
    expect(field).toHaveValue(text);
    expect(screen.getByText(`${text.length}/${LEAVE_NOTE_MAX}`)).toBeInTheDocument();
  }
});
