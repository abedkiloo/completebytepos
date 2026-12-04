import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import Sales from './Sales';
import { reportsAPI, salesAPI } from '../../services/api';

jest.mock('react-router-dom', () => ({
  Link: ({ children, to, ...props }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));

jest.mock('../../utils/roleAccess', () => ({
  getStoredAuth: () => ({ permissions: [{ module: 'sales', action: 'refund' }] }),
  hasPermission: (permissions, module, action) =>
    permissions.some((permission) =>
      permission.module === module && permission.action === action
    ),
  isManagerOrAdminFromStorage: () => true,
  userSeesAllSalesFromStorage: () => mockSeesAllSales(),
  userCanViewPeriodTotalsFromStorage: () => mockCanViewPeriodTotals(),
}));

const mockSeesAllSales = jest.fn(() => false);
const mockCanViewPeriodTotals = jest.fn(() => false);

jest.mock('../../utils/saleRefund', () => ({
  userCanRefundSales: () => false,
  userCanRollbackSales: () => false,
  userCanUnvoidSales: () => false,
  saleIsRefundable: () => false,
  saleIsRollbackable: () => false,
  saleIsUnvoidable: () => false,
  handleSaleRefundResponse: jest.fn(),
}));

jest.mock('../../services/api', () => ({
  salesAPI: {
    list: jest.fn(),
    sellers: jest.fn(),
    historySummary: jest.fn(),
    get: jest.fn(),
    refund: jest.fn(),
    rollback: jest.fn(),
  },
  reportsAPI: {
    exportFile: jest.fn(),
  },
}));

jest.mock('../../utils/toast', () => ({
  toast: { error: jest.fn(), success: jest.fn(), info: jest.fn() },
}));

jest.mock('./RefundSaleDialog', () => () => null);
jest.mock('./SaleDetailDialog', () => () => null);

describe('Sales history export', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    salesAPI.list.mockResolvedValue({
      data: {
        count: 1,
        results: [
          {
            id: 1,
            sale_number: 'S-100',
            created_at: '2026-08-18T10:00:00Z',
            cashier_name: 'Ada',
            total: 150,
            payment_method: 'cash',
            status: 'completed',
            items: [{ quantity: 2 }],
          },
        ],
      },
    });
    reportsAPI.exportFile.mockResolvedValue('sales-history.pdf');
    salesAPI.sellers.mockResolvedValue({
      data: [
        { id: 7, username: 'ada', display_name: 'Ada Lovelace' },
        { id: 8, username: 'bob', display_name: 'Bob' },
      ],
    });
    mockSeesAllSales.mockReturnValue(false);
    mockCanViewPeriodTotals.mockReturnValue(false);
  });

  it('hides the Sold by filter from staff who only see their own sales', async () => {
    render(<Sales />);
    await waitFor(() => expect(screen.getByText('S-100')).toBeInTheDocument());
    expect(screen.queryByText('Sold by')).not.toBeInTheDocument();
    expect(salesAPI.sellers).not.toHaveBeenCalled();
    expect(
      screen.getByText(/Your sales only/i)
    ).toBeInTheDocument();
  });

  it('lets admins and managers filter history by seller', async () => {
    mockSeesAllSales.mockReturnValue(true);
    render(<Sales />);
    await waitFor(() => expect(screen.getByText('S-100')).toBeInTheDocument());
    expect(screen.getByText('Sold by')).toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector('select[name="cashier_id"] option[value="8"]')).not.toBeNull();
    });

    fireEvent.change(document.querySelector('select[name="cashier_id"]'), {
      target: { name: 'cashier_id', value: '8' },
    });

    await waitFor(() => {
      expect(salesAPI.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ cashier_id: '8' })
      );
    });
  });

  it('shows PDF and Excel downloads and uses the current filters', async () => {
    render(<Sales />);

    await waitFor(() => {
      expect(screen.getByText('S-100')).toBeInTheDocument();
    });

    expect(screen.getByRole('button', { name: /Download PDF/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Download Excel/i })).toBeInTheDocument();

    fireEvent.change(document.querySelector('input[name="date_from"]'), {
      target: { name: 'date_from', value: '2026-08-01' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Download PDF/i }));

    await waitFor(() => {
      expect(reportsAPI.exportFile).toHaveBeenCalledWith(
        'sales-history',
        { date_from: '2026-08-01', status: 'completed' },
        'pdf'
      );
    });
  });

  it('status tabs filter the list and export with the matching status', async () => {
    render(<Sales />);
    await waitFor(() => expect(screen.getByText('S-100')).toBeInTheDocument());
    salesAPI.list.mockClear();

    fireEvent.click(screen.getByTestId('sales-history-tab-pending'));
    await waitFor(() => {
      expect(salesAPI.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'pending_approval', page: 1 })
      );
    });
    expect(screen.getByTestId('sales-history-tab-pending')).toHaveAttribute(
      'aria-selected',
      'true'
    );

    fireEvent.click(screen.getByTestId('sales-history-tab-voided'));
    await waitFor(() => {
      expect(salesAPI.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'voided' })
      );
    });

    fireEvent.click(screen.getByTestId('sales-history-tab-cancelled'));
    await waitFor(() => {
      expect(salesAPI.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'cancelled' })
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /Download Excel/i }));
    await waitFor(() => {
      expect(reportsAPI.exportFile).toHaveBeenCalledWith(
        'sales-history',
        expect.objectContaining({ status: 'cancelled' }),
        'xlsx'
      );
    });
  });

  it('Today limits completed sales to the current day', async () => {
    render(<Sales />);
    await waitFor(() => expect(screen.getByText('S-100')).toBeInTheDocument());
    salesAPI.list.mockClear();

    fireEvent.click(screen.getByTestId('sales-history-today'));

    const today = new Date();
    const day = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, '0'),
      String(today.getDate()).padStart(2, '0'),
    ].join('-');
    await waitFor(() => {
      expect(salesAPI.list).toHaveBeenCalledWith(
        expect.objectContaining({
          date_from: day,
          date_to: day,
          status: 'completed',
          page: 1,
        })
      );
    });
    expect(screen.getByTestId('sales-history-today')).toHaveAttribute('aria-pressed', 'true');
  });

  it('Today still filters after switching to voided sales', async () => {
    render(<Sales />);
    await waitFor(() => expect(screen.getByText('S-100')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('sales-history-tab-voided'));
    salesAPI.list.mockClear();
    fireEvent.click(screen.getByTestId('sales-history-today'));

    await waitFor(() => {
      const params = salesAPI.list.mock.calls.at(-1)[0];
      expect(params.status).toBe('voided');
      expect(params.date_from).toBe(params.date_to);
      expect(params.date_from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });
  });

  it('hides Show total from staff who only see their own sales', async () => {
    render(<Sales />);
    await waitFor(() => expect(screen.getByText('S-100')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /Show total for selected range/i })).not.toBeInTheDocument();
  });

  it('hides Show total without sales.period_totals', async () => {
    mockSeesAllSales.mockReturnValue(true);
    mockCanViewPeriodTotals.mockReturnValue(false);
    render(<Sales />);
    await waitFor(() => expect(screen.getByText('S-100')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /Show total for selected range/i })).not.toBeInTheDocument();
  });

  it('lets roles with sales.period_totals calculate the selected period total', async () => {
    mockSeesAllSales.mockReturnValue(true);
    mockCanViewPeriodTotals.mockReturnValue(true);
    salesAPI.historySummary.mockResolvedValue({
      data: {
        count: 2,
        total_amount: '350.00',
        by_method: [
          { payment_method: 'cash', payment_method_label: 'Cash', count: 1, total: '100.00' },
          { payment_method: 'mpesa', payment_method_label: 'M-PESA', count: 1, total: '250.00' },
        ],
        date_from: '2026-08-01',
        date_to: '2026-08-18',
      },
    });

    render(<Sales />);
    await waitFor(() => expect(screen.getByText('S-100')).toBeInTheDocument());

    fireEvent.change(document.querySelector('input[name="date_from"]'), {
      target: { name: 'date_from', value: '2026-08-01' },
    });
    fireEvent.change(document.querySelector('input[name="date_to"]'), {
      target: { name: 'date_to', value: '2026-08-18' },
    });

    await waitFor(() => {
      expect(salesAPI.list).toHaveBeenCalledWith(
        expect.objectContaining({
          date_from: '2026-08-01',
          date_to: '2026-08-18',
        })
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /Show total for selected range/i }));

    await waitFor(() => {
      expect(salesAPI.historySummary).toHaveBeenCalledWith(
        expect.objectContaining({
          date_from: '2026-08-01',
          date_to: '2026-08-18',
          status: 'completed',
        })
      );
    });
    await waitFor(() => {
      expect(screen.getByText('Range total')).toBeInTheDocument();
    });
  });
});
