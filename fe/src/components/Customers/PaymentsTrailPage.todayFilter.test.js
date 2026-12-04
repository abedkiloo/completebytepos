/**
 * Unit / integration / module / stress / corrected / security:
 * Payments trail Today and Last 30 days date presets.
 */
import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

jest.mock('react-router-dom', () => ({
  Link: ({ children, to, onClick, ...rest }) => (
    <a href={typeof to === 'string' ? to : '#'} onClick={onClick} {...rest}>
      {children}
    </a>
  ),
}));

jest.mock('../../hooks/useDebouncedValue', () => ({
  useDebouncedValue: (value) => value,
}));

jest.mock('../../services/api', () => ({
  customersAPI: {
    paymentsTrail: jest.fn(),
    paymentsTrailSummary: jest.fn(),
    paymentsTrailExport: jest.fn(),
    walletSettlementDetail: jest.fn(),
  },
  salesAPI: {
    get: jest.fn(),
  },
}));

const mockGetStoredAuth = jest.fn();
const mockHasPermission = jest.fn();
const mockCanViewPeriodTotals = jest.fn(() => true);

jest.mock('../../utils/roleAccess', () => ({
  getStoredAuth: (...args) => mockGetStoredAuth(...args),
  hasPermission: (...args) => mockHasPermission(...args),
  userCanViewPeriodTotalsFromStorage: (...args) => mockCanViewPeriodTotals(...args),
}));

jest.mock('../../utils/moduleFeatures', () => ({
  isModuleFeatureEnabled: () => true,
}));

jest.mock('../../utils/toast', () => ({
  toast: { error: jest.fn(), success: jest.fn(), warning: jest.fn() },
}));

jest.mock('lucide-react', () => {
  const React = require('react');
  const Icon = (props) => React.createElement('span', { 'data-testid': 'icon', ...props });
  return {
    __esModule: true,
    Banknote: Icon,
    Calculator: Icon,
    FileSpreadsheet: Icon,
    Search: Icon,
  };
});

jest.mock('../Shared/SearchableSelect', () => ({
  __esModule: true,
  default: ({ value, onChange, options = [], placeholder }) => (
    <select
      aria-label={placeholder || 'select'}
      value={value ?? ''}
      onChange={(e) => onChange({ target: { value: e.target.value } })}
    >
      {options.map((o) => (
        <option key={String(o.id)} value={o.id}>
          {o.name}
        </option>
      ))}
    </select>
  ),
}));

jest.mock('../Shared/ReceiptImageLink', () => ({
  __esModule: true,
  default: ({ label }) => <span>{label}</span>,
}));

jest.mock('./PaymentDetailDialog', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('../Sales/SaleDetailDialog', () => ({
  __esModule: true,
  default: () => null,
}));

import { customersAPI } from '../../services/api';
import {
  getTodayDateString,
  paymentsTrailLast30DaysRange,
  paymentsTrailTodayRange,
} from '../../utils/debtManagement';
import PaymentsTrailPage, {
  paymentsTrailPaidViaParts,
  paymentsTrailPaidViaValue,
} from './PaymentsTrailPage';

function grantTrailAccess({ canViewTotals = true } = {}) {
  mockGetStoredAuth.mockReturnValue({
    permissions: [
      {
        module: 'debt_management',
        action: 'payments_trail',
        name: 'debt_management.payments_trail',
      },
    ],
    profile: { role: canViewTotals ? 'admin' : 'manager' },
  });
  mockHasPermission.mockReturnValue(true);
  mockCanViewPeriodTotals.mockReturnValue(canViewTotals);
}

function denyTrailAccess() {
  mockGetStoredAuth.mockReturnValue({ permissions: [] });
  mockHasPermission.mockReturnValue(false);
  mockCanViewPeriodTotals.mockReturnValue(false);
}

describe('PaymentsTrailPage today filter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    grantTrailAccess();
    customersAPI.paymentsTrail.mockResolvedValue({
      data: { count: 0, results: [] },
    });
    customersAPI.paymentsTrailSummary.mockResolvedValue({
      data: { count: 0, total: '0.00' },
    });
  });

  it('unit: Paid via maps cash, till, bank, and bank transfer', () => {
    expect(paymentsTrailPaidViaParts('cash')).toEqual({
      method: 'cash',
      mpesaDestination: '',
    });
    expect(paymentsTrailPaidViaParts('mpesa_till')).toEqual({
      method: 'mpesa',
      mpesaDestination: 'till',
    });
    expect(paymentsTrailPaidViaParts('mpesa_bank')).toEqual({
      method: 'mpesa',
      mpesaDestination: 'bank',
    });
    expect(paymentsTrailPaidViaParts('mpesa')).toEqual({
      method: 'mpesa',
      mpesaDestination: '',
    });
    expect(paymentsTrailPaidViaParts('bank_transfer')).toEqual({
      method: 'bank_transfer',
      mpesaDestination: '',
    });
    expect(paymentsTrailPaidViaParts('')).toEqual({
      method: '',
      mpesaDestination: '',
    });
    expect(paymentsTrailPaidViaValue('cash', '')).toBe('cash');
    expect(paymentsTrailPaidViaValue('mpesa', 'till')).toBe('mpesa_till');
    expect(paymentsTrailPaidViaValue('mpesa', 'bank')).toBe('mpesa_bank');
    expect(paymentsTrailPaidViaValue('mpesa', '')).toBe('mpesa');
    expect(paymentsTrailPaidViaValue('', 'till')).toBe('mpesa_till');
    expect(paymentsTrailPaidViaValue('bank_transfer', '')).toBe('bank_transfer');
  });

  it('unit: shows Today and Last 30 days quick filters', async () => {
    render(<PaymentsTrailPage />);
    await waitFor(() => expect(customersAPI.paymentsTrail).toHaveBeenCalled());
    expect(screen.getByTestId('payments-trail-today')).toHaveTextContent('Today');
    expect(screen.getByTestId('payments-trail-last-30')).toHaveTextContent('Last 30 days');
  });

  it('integration: Paid via cash / till / bank send the matching API filters', async () => {
    render(<PaymentsTrailPage />);
    await waitFor(() => expect(customersAPI.paymentsTrail).toHaveBeenCalled());
    const select = screen.getByLabelText('All channels');

    customersAPI.paymentsTrail.mockClear();
    fireEvent.change(select, { target: { value: 'cash' } });
    await waitFor(() => {
      expect(customersAPI.paymentsTrail).toHaveBeenCalledWith(
        expect.objectContaining({ payment_method: 'cash' })
      );
    });
    expect(customersAPI.paymentsTrail.mock.calls.at(-1)[0].mpesa_destination).toBeUndefined();

    customersAPI.paymentsTrail.mockClear();
    fireEvent.change(select, { target: { value: 'mpesa_till' } });
    await waitFor(() => {
      expect(customersAPI.paymentsTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          payment_method: 'mpesa',
          mpesa_destination: 'till',
        })
      );
    });
    expect(customersAPI.paymentsTrail.mock.calls.at(-1)[0].kind).toBeUndefined();

    customersAPI.paymentsTrail.mockClear();
    fireEvent.change(select, { target: { value: 'mpesa_bank' } });
    await waitFor(() => {
      expect(customersAPI.paymentsTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          payment_method: 'mpesa',
          mpesa_destination: 'bank',
        })
      );
    });

    customersAPI.paymentsTrail.mockClear();
    fireEvent.change(select, { target: { value: 'bank_transfer' } });
    await waitFor(() => {
      expect(customersAPI.paymentsTrail).toHaveBeenCalledWith(
        expect.objectContaining({ payment_method: 'bank_transfer' })
      );
    });
  });

  it('integration: Today sends date_from and date_to as today', async () => {
    render(<PaymentsTrailPage />);
    await waitFor(() => expect(customersAPI.paymentsTrail).toHaveBeenCalled());
    customersAPI.paymentsTrail.mockClear();

    fireEvent.click(screen.getByTestId('payments-trail-today'));

    const today = getTodayDateString();
    await waitFor(() => {
      expect(customersAPI.paymentsTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          date_from: today,
          date_to: today,
        })
      );
    });
    expect(screen.getByTestId('payments-trail-today')).toHaveAttribute('aria-pressed', 'true');
  });

  it('module: Last 30 days restores the default window', async () => {
    render(<PaymentsTrailPage />);
    await waitFor(() => expect(customersAPI.paymentsTrail).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId('payments-trail-today'));
    await waitFor(() =>
      expect(screen.getByTestId('payments-trail-today')).toHaveAttribute('aria-pressed', 'true')
    );
    customersAPI.paymentsTrail.mockClear();

    fireEvent.click(screen.getByTestId('payments-trail-last-30'));
    const expected = paymentsTrailLast30DaysRange();
    await waitFor(() => {
      expect(customersAPI.paymentsTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          date_from: expected.dateFrom,
          date_to: expected.dateTo,
        })
      );
    });
    expect(screen.getByTestId('payments-trail-today')).toHaveAttribute('aria-pressed', 'false');
  });

  it('corrected functionality: Today then summary uses the same today bounds', async () => {
    render(<PaymentsTrailPage />);
    await waitFor(() => expect(customersAPI.paymentsTrail).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId('payments-trail-today'));
    const today = paymentsTrailTodayRange();
    await waitFor(() =>
      expect(customersAPI.paymentsTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          date_from: today.dateFrom,
          date_to: today.dateTo,
        })
      )
    );

    fireEvent.click(screen.getByRole('button', { name: /show total/i }));
    await waitFor(() => {
      expect(customersAPI.paymentsTrailSummary).toHaveBeenCalledWith(
        expect.objectContaining({
          date_from: today.dateFrom,
          date_to: today.dateTo,
        })
      );
    });
  });

  it('stress: rapid Today / Last 30 clicks still request valid date pairs', async () => {
    render(<PaymentsTrailPage />);
    await waitFor(() => expect(customersAPI.paymentsTrail).toHaveBeenCalled());
    customersAPI.paymentsTrail.mockClear();

    const todayBtn = screen.getByTestId('payments-trail-today');
    const last30Btn = screen.getByTestId('payments-trail-last-30');
    for (let i = 0; i < 12; i += 1) {
      fireEvent.click(i % 2 === 0 ? todayBtn : last30Btn);
    }

    await waitFor(() => expect(customersAPI.paymentsTrail.mock.calls.length).toBeGreaterThan(0));
    customersAPI.paymentsTrail.mock.calls.forEach(([params]) => {
      expect(params.date_from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(params.date_to).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(params.date_from <= params.date_to).toBe(true);
    });
  });

  it('integration: each type tab can open the cash or M-Pesa card', async () => {
    customersAPI.paymentsTrailSummary.mockResolvedValue({
      data: {
        total_amount: '165200.00',
        included_count: 18,
        date_from: '2026-11-17',
        date_to: '2026-11-17',
        by_method: [
          { payment_method: 'cash', payment_method_label: 'Cash', count: 7, total: '8000.00' },
          { payment_method: 'mpesa', payment_method_label: 'M-PESA', count: 11, total: '157200.00' },
        ],
      },
    });
    render(<PaymentsTrailPage />);
    await waitFor(() => expect(customersAPI.paymentsTrail).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /show total/i }));
    expect(await screen.findByTestId('payments-trail-method-cash')).toBeInTheDocument();
    expect(screen.getByTestId('payments-trail-method-mpesa')).toBeInTheDocument();
    expect(screen.getByTestId('payments-trail-total')).toHaveAttribute('aria-pressed', 'true');

    customersAPI.paymentsTrail.mockClear();
    customersAPI.paymentsTrailSummary.mockClear();
    fireEvent.click(screen.getByTestId('payments-trail-method-cash'));
    await waitFor(() => {
      expect(customersAPI.paymentsTrail).toHaveBeenCalledWith(
        expect.objectContaining({ payment_method: 'cash' })
      );
    });
    expect(customersAPI.paymentsTrailSummary).not.toHaveBeenCalled();
    expect(screen.getByTestId('payments-trail-method-cash')).toHaveAttribute('aria-pressed', 'true');

    for (const tab of ['debt_settlement', 'invoice_payment', 'sale_payment', 'all']) {
      customersAPI.paymentsTrail.mockClear();
      fireEvent.click(screen.getByTestId(`payments-trail-tab-${tab}`));
      await waitFor(() => {
        const params = customersAPI.paymentsTrail.mock.calls.at(-1)[0];
        expect(params.payment_method).toBe('cash');
        if (tab === 'all') {
          expect(params.kind).toBeUndefined();
        } else {
          expect(params.kind).toBe(tab);
        }
      });
    }

    fireEvent.click(screen.getByRole('button', { name: /show total/i }));
    expect(await screen.findByTestId('payments-trail-total')).toBeInTheDocument();
    customersAPI.paymentsTrail.mockClear();
    fireEvent.click(screen.getByTestId('payments-trail-total'));
    await waitFor(() => expect(customersAPI.paymentsTrail).toHaveBeenCalled());
    const cleared = customersAPI.paymentsTrail.mock.calls.at(-1)[0];
    expect(cleared.payment_method).toBeUndefined();
  });

  it('security: without payments_trail permission, Today filter is not shown and API is not called', async () => {
    denyTrailAccess();
    render(<PaymentsTrailPage />);
    await waitFor(() =>
      expect(screen.getByText(/Payments trail is restricted/i)).toBeInTheDocument()
    );
    expect(screen.queryByTestId('payments-trail-today')).not.toBeInTheDocument();
    expect(customersAPI.paymentsTrail).not.toHaveBeenCalled();
  });

  it('security: managers with trail access still cannot Show total', async () => {
    grantTrailAccess({ canViewTotals: false });
    render(<PaymentsTrailPage />);
    await waitFor(() => expect(customersAPI.paymentsTrail).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /show total for selected range/i })).not.toBeInTheDocument();
  });
});
