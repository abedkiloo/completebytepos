/**
 * Daily Sales Tracker page integration tests:
 * date navigation, summary cards, order classification (paid vs debt), receipt and settlement modals.
 */
import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

import {
  shiftDate,
  formatDateLabel,
  getTodayDateString,
  dailySalesPaidDebtMix,
} from './DailySalesPage';

let mockSearchParams = new URLSearchParams();
const mockSetSearchParams = jest.fn((updater) => {
  if (typeof updater === 'function') {
    mockSearchParams = updater(mockSearchParams);
  } else {
    mockSearchParams = new URLSearchParams(updater);
  }
});

jest.mock('react-router-dom', () => ({
  MemoryRouter: ({ children }) => <>{children}</>,
  useNavigate: () => jest.fn(),
  useSearchParams: () => [mockSearchParams, mockSetSearchParams],
  Link: ({ to, children, ...props }) => (
    <a href={typeof to === 'string' ? to : '#'} {...props}>
      {children}
    </a>
  ),
}));

jest.mock('../../hooks/useDebouncedValue', () => ({
  useDebouncedValue: (val) => val,
}));

jest.mock('../../services/api', () => ({
  salesAPI: {
    daily: jest.fn(),
    sellers: jest.fn(),
    get: jest.fn(),
    refund: jest.fn(),
    rollback: jest.fn(),
  },
}));

jest.mock('../../utils/roleAccess', () => ({
  getStoredAuth: () => ({
    permissions: [
      { module: 'sales', action: 'view' },
      { module: 'sales', action: 'daily_sales' },
      { module: 'customers', action: 'update' },
    ],
  }),
  hasPermission: (_perms, mod, act) => {
    if (mod === 'sales' && (act === 'view' || act === 'daily_sales')) return true;
    if (mod === 'customers' && act === 'update') return true;
    return false;
  },
  isManagerOrAdminFromStorage: () => true,
  userSeesAllSalesFromStorage: () => true,
}));

jest.mock('../../utils/dailySalesAccess', () => ({
  canViewDailySalesFromStorage: jest.fn(() => true),
  dailySalesCustomerPath: (id, date) => `/sales/daily/customers/${id}?date=${date}`,
}));

jest.mock('../../utils/saleRefund', () => ({
  userCanRefundSales: () => true,
  userCanRollbackSales: () => false,
  userCanUnvoidSales: () => false,
  saleIsRefundable: () => true,
  saleIsRollbackable: () => false,
  saleIsUnvoidable: () => false,
  handleSaleRefundResponse: () => ({ handled: true }),
}));

jest.mock('../../utils/navBadges', () => ({
  dispatchNavBadgesRefresh: jest.fn(),
}));

jest.mock('../../utils/toast', () => ({
  toast: { error: jest.fn(), success: jest.fn(), warning: jest.fn() },
}));

jest.mock('lucide-react', () => {
  const React = require('react');
  const Icon = (props) => React.createElement('span', { 'data-testid': 'icon', ...props });
  return {
    __esModule: true,
    Calendar: Icon,
    ChevronLeft: Icon,
    ChevronRight: Icon,
    DollarSign: Icon,
    Receipt: Icon,
    RotateCcw: Icon,
    Search: Icon,
    ShoppingCart: Icon,
    TrendingDown: Icon,
    Users: Icon,
    Wallet: Icon,
    CheckCircle2: Icon,
    AlertCircle: Icon,
    ExternalLink: Icon,
    Clock: Icon,
    ArrowLeft: Icon,
    Banknote: Icon,
  };
});

jest.mock('../ui/button', () => ({
  Button: ({
    children,
    onClick,
    type = 'button',
    disabled,
    title,
    role,
    'aria-selected': ariaSelected,
    'data-testid': testId,
  }) => (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      title={title}
      role={role}
      aria-selected={ariaSelected}
      data-testid={testId}
    >
      {children}
    </button>
  ),
}));

jest.mock('../ui/input', () => ({
  Input: (props) => <input {...props} />,
}));

jest.mock('../ui/badge', () => ({
  Badge: ({ children, className }) => <span className={className}>{children}</span>,
}));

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

jest.mock('./SaleDetailDialog', () => ({
  __esModule: true,
  default: ({ open, sale, onOpenChange }) =>
    open && sale ? (
      <div data-testid="sale-detail-dialog">
        <span>Receipt: {sale.sale_number}</span>
        <button type="button" onClick={() => onOpenChange(false)}>
          Close
        </button>
      </div>
    ) : null,
}));

jest.mock('./RefundSaleDialog', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('./SaleRollbackDialog', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('../Customers/ReceiveWalletPaymentDialog', () => ({
  __esModule: true,
  default: ({ open, customer, onSuccess }) =>
    open && customer ? (
      <div data-testid="receive-wallet-dialog">
        <span>Settle for: {customer.name}</span>
        <button type="button" onClick={() => onSuccess?.()}>
          Mock Confirm Settle
        </button>
      </div>
    ) : null,
}));

jest.mock('../Inventory/CheckpointMarkersStrip', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('../page', () => ({
  __esModule: true,
  PageShell: ({ children }) => <div data-testid="page-shell">{children}</div>,
  PageHeader: ({ title, description, children }) => (
    <header>
      <h1>{title}</h1>
      {description && <p>{description}</p>}
      {children}
    </header>
  ),
  PageLoading: () => <div>Loading…</div>,
  EmptyState: ({ title, description }) => (
    <div>
      <h3>{title}</h3>
      <p>{description}</p>
    </div>
  ),
  SummaryCard: ({ label, value, subtext, onClick, pressed, testId }) =>
    onClick ? (
      <button
        type="button"
        onClick={onClick}
        aria-pressed={pressed ? 'true' : 'false'}
        data-testid={testId}
      >
        <span>{label}</span>
        <span>{value}</span>
        {subtext && <span>{subtext}</span>}
      </button>
    ) : (
      <div>
        <span>{label}</span>
        <span>{value}</span>
        {subtext && <span>{subtext}</span>}
      </div>
    ),
  FilterBar: ({ children }) => <div>{children}</div>,
  FilterField: ({ label, children }) => (
    <label>
      {label}
      {children}
    </label>
  ),
  DataTable: ({ children }) => <table>{children}</table>,
  DataTableHeader: ({ children }) => (
    <thead>
      <tr>{children}</tr>
    </thead>
  ),
  DataTableHead: ({ children }) => <th>{children}</th>,
  DataTableBody: ({ children }) => <tbody>{children}</tbody>,
  DataTableRow: ({ children }) => <tr>{children}</tr>,
  DataTableCell: ({ children }) => <td>{children}</td>,
  ListPaginationRail: ({ children }) => <div>{children}</div>,
}));

import { salesAPI } from '../../services/api';
import { canViewDailySalesFromStorage } from '../../utils/dailySalesAccess';
import DailySalesPage from './DailySalesPage';

const MOCK_SUMMARY = {
  total_sales: '5000.00',
  orders_count: 3,
  total_paid: '1500.00',
  paid_orders_count: 1,
  total_debt_incurred: '3500.00',
  debt_orders_count: 2,
  partial_orders_count: 1,
  total_debt_collected: '400.00',
  debt_settlement_count: 1,
  total_collected: '1900.00',
  payment_methods: {
    cash: { count: 1, total: '1000.00' },
    mpesa: { count: 1, total: '500.00' },
  },
};

const MOCK_COLLECTIONS = {
  date: '2026-09-12',
  count: 1,
  total: '400.00',
  results: [
    {
      id: 88,
      customer_id: 7,
      customer_name: 'Eve Payer',
      customer_phone: '0700999888',
      customer_code: 'CUST-007',
      amount: '400.00',
      balance_after: '-2100.00',
      reference: 'SETTLE-TARGET',
      notes: 'Partial settle',
      received_by: 'alice',
      created_at: '2026-09-12T11:00:00Z',
    },
  ],
};

const MOCK_ORDERS = [
  {
    id: 101,
    sale_number: 'SALE-PAID-01',
    occurred_at: '2026-09-12T10:00:00Z',
    customer: null,
    cashier_name: 'alice',
    total: '1000.00',
    amount_paid: '1000.00',
    paid_amount: '1000.00',
    debt_amount: '0.00',
    payment_status: 'paid',
    payment_method: 'cash',
    item_count: 2,
  },
  {
    id: 102,
    sale_number: 'SALE-PARTIAL-02',
    occurred_at: '2026-09-12T10:15:00Z',
    customer: {
      id: 5,
      name: 'Bob Debtor',
      phone: '0711223344',
      customer_code: 'CUST-005',
      wallet_balance: '-2000.00',
    },
    cashier_name: 'alice',
    total: '2500.00',
    amount_paid: '500.00',
    paid_amount: '500.00',
    debt_amount: '2000.00',
    payment_status: 'partial',
    payment_method: 'mpesa',
    item_count: 4,
  },
  {
    id: 103,
    sale_number: 'SALE-DEBT-03',
    occurred_at: '2026-09-12T10:45:00Z',
    customer: {
      id: 6,
      name: 'Charlie Credit',
      phone: '0722334455',
      customer_code: 'CUST-006',
      wallet_balance: '-1500.00',
    },
    cashier_name: 'alice',
    total: '1500.00',
    amount_paid: '0.00',
    paid_amount: '0.00',
    debt_amount: '1500.00',
    payment_status: 'debt',
    payment_method: 'other',
    item_count: 1,
  },
];

describe('DailySales helpers', () => {
  it('shifts date correctly forward and backward', () => {
    expect(shiftDate('2026-09-12', 1)).toBe('2026-09-13');
    expect(shiftDate('2026-09-12', -1)).toBe('2026-09-11');
    expect(shiftDate('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('formats human readable date label', () => {
    const today = getTodayDateString();
    expect(formatDateLabel(today)).toContain('Today');
    const yesterday = shiftDate(today, -1);
    expect(formatDateLabel(yesterday)).toContain('Yesterday');
  });

  it('computes paid vs debt mix percentages', () => {
    expect(
      dailySalesPaidDebtMix({
        total_sales: '5000',
        total_paid: '1500',
        total_debt_incurred: '3500',
      }),
    ).toEqual({
      total: 5000,
      paid: 1500,
      debt: 3500,
      paidPct: 30,
      debtPct: 70,
    });
    expect(dailySalesPaidDebtMix({ total_sales: 0 })).toEqual({
      total: 0,
      paid: 0,
      debt: 0,
      paidPct: 0,
      debtPct: 0,
    });
  });
});

describe('DailySalesPage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSearchParams = new URLSearchParams('date=2026-09-12');
    canViewDailySalesFromStorage.mockReturnValue(true);
    salesAPI.sellers.mockResolvedValue({
      data: [{ id: 42, username: 'wanjiku', display_name: 'Wanjiku' }],
    });
    salesAPI.daily.mockResolvedValue({
      data: {
        date: '2026-09-12',
        summary: MOCK_SUMMARY,
        orders: MOCK_ORDERS,
        collections: MOCK_COLLECTIONS,
        pagination: {
          count: 3,
          page: 1,
          page_size: 25,
          total_pages: 1,
        },
      },
    });
    salesAPI.get.mockImplementation((id) =>
      Promise.resolve({
        data: MOCK_ORDERS.find((o) => o.id === id) || { id, sale_number: `SALE-${id}` },
      })
    );
  });

  it('renders daily sales tracker, summary cards, and orders list', async () => {
    render(<DailySalesPage />);

    expect(await screen.findByRole('heading', { name: /Daily Sales Tracker/i })).toBeInTheDocument();
    expect(screen.getByText('Total Sales')).toBeInTheDocument();
    expect(screen.getByText('Paid at Checkout')).toBeInTheDocument();
    expect(screen.getByText('Taken as Debt')).toBeInTheDocument();
    expect(screen.getByText('Prior Debt Collected')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('SALE-PAID-01')).toBeInTheDocument();
      expect(screen.getByText('Bob Debtor')).toBeInTheDocument();
      expect(screen.getByText('Charlie Credit')).toBeInTheDocument();
    });

    expect(screen.getByText('Paid vs debt on goods sold')).toBeInTheDocument();
    expect(screen.getAllByTestId('daily-paid-debt-bar').length).toBeGreaterThan(0);
    expect(screen.getAllByTestId('daily-paid-segment').length).toBeGreaterThan(0);
    expect(screen.getAllByTestId('daily-debt-segment').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Paid').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Partial').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Debt').length).toBeGreaterThan(0);
  });

  it('navigates to previous day when Previous Day is clicked', async () => {
    render(<DailySalesPage />);
    await screen.findByText('SALE-PAID-01');

    const prevButton = screen.getByTitle('Previous Day');
    fireEvent.click(prevButton);

    await waitFor(() => {
      expect(salesAPI.daily).toHaveBeenCalledWith(
        expect.objectContaining({ date: '2026-09-11' })
      );
    });
  });

  it('filters orders by payment status tab', async () => {
    render(<DailySalesPage />);
    await screen.findByText('SALE-PAID-01');

    fireEvent.click(screen.getByTestId('daily-sales-tab-debt'));

    await waitFor(() => {
      expect(salesAPI.daily).toHaveBeenCalledWith(
        expect.objectContaining({ payment_status: 'debt' })
      );
    });
  });

  it('summary cards open the matching list filter', async () => {
    render(<DailySalesPage />);
    await screen.findByText('SALE-PAID-01');

    fireEvent.click(screen.getByTestId('daily-sales-card-paid'));
    await waitFor(() => {
      expect(salesAPI.daily).toHaveBeenLastCalledWith(
        expect.objectContaining({ payment_status: 'paid' })
      );
    });
    expect(screen.getByTestId('daily-sales-card-paid')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByTestId('daily-sales-tab-paid')).toHaveAttribute(
      'aria-selected',
      'true'
    );

    fireEvent.click(screen.getByTestId('daily-sales-card-all'));
    await waitFor(() => {
      const last = salesAPI.daily.mock.calls.at(-1)[0];
      expect(last.payment_status).toBeUndefined();
    });

    fireEvent.click(screen.getByTestId('daily-sales-card-debt'));
    await waitFor(() => {
      expect(salesAPI.daily).toHaveBeenLastCalledWith(
        expect.objectContaining({ payment_status: 'debt' })
      );
    });
  });

  it('opens receipt dialog when clicking Receipt button', async () => {
    render(<DailySalesPage />);
    await screen.findByText('SALE-PAID-01');

    const receiptButtons = screen.getAllByRole('button', { name: /Receipt/i });
    fireEvent.click(receiptButtons[0]);

    expect(await screen.findByTestId('sale-detail-dialog')).toHaveTextContent('SALE-PAID-01');
  });

  it('opens settle dialog when clicking Settle on a debtor order', async () => {
    render(<DailySalesPage />);
    await screen.findByText('Bob Debtor');

    const settleButtons = screen.getAllByRole('button', { name: /Settle/i });
    fireEvent.click(settleButtons[0]);

    expect(await screen.findByTestId('receive-wallet-dialog')).toHaveTextContent('Bob Debtor');
  });

  it('links customer name to customer day detail', async () => {
    render(<DailySalesPage />);
    await screen.findByText('Bob Debtor');
    const link = screen.getByRole('link', { name: 'Bob Debtor' });
    expect(link).toHaveAttribute('href', '/sales/daily/customers/5?date=2026-09-12');
    expect(screen.getAllByRole('link', { name: /View day/i }).length).toBeGreaterThan(0);
  });

  it('filters the day by seller for store-wide viewers', async () => {
    render(<DailySalesPage />);
    await screen.findByText('Bob Debtor');
    expect(screen.getByText('Sold by')).toBeInTheDocument();
    const select = await waitFor(() => {
      const el = document.querySelector('select option[value="42"]');
      expect(el).not.toBeNull();
      return el.parentElement;
    });
    fireEvent.change(select, { target: { value: '42' } });
    await waitFor(() => {
      expect(salesAPI.daily).toHaveBeenLastCalledWith(
        expect.objectContaining({ cashier_id: '42' })
      );
    });
  });

  it('shows restricted empty state without permission', async () => {
    canViewDailySalesFromStorage.mockReturnValue(false);
    render(<DailySalesPage />);
    expect(await screen.findByText(/Daily Sales is restricted/i)).toBeInTheDocument();
    expect(salesAPI.daily).not.toHaveBeenCalled();
  });

  it('settles debt and refreshes daily report', async () => {
    render(<DailySalesPage />);
    await screen.findByText('Bob Debtor');
    fireEvent.click(screen.getAllByRole('button', { name: /Settle/i })[0]);
    fireEvent.click(screen.getByRole('button', { name: /Mock Confirm Settle/i }));
    await waitFor(() => {
      expect(salesAPI.daily.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
  });

  it('filters by Fully Paid tab', async () => {
    render(<DailySalesPage />);
    await screen.findByText('SALE-PAID-01');
    fireEvent.click(screen.getByTestId('daily-sales-tab-paid'));
    await waitFor(() => {
      expect(salesAPI.daily).toHaveBeenCalledWith(
        expect.objectContaining({ payment_status: 'paid' })
      );
    });
  });

  it('jumps to Today from a past date', async () => {
    render(<DailySalesPage />);
    await screen.findByText('SALE-PAID-01');
    fireEvent.click(screen.getByRole('button', { name: /^Today$/i }));
    await waitFor(() => {
      expect(salesAPI.daily).toHaveBeenCalledWith(
        expect.objectContaining({ date: expect.any(String) })
      );
    });
  });

  it('renders empty state when no orders exist on that date', async () => {
    salesAPI.daily.mockResolvedValueOnce({
      data: {
        date: '2026-09-12',
        summary: { ...MOCK_SUMMARY, orders_count: 0, total_sales: '0.00' },
        orders: [],
        pagination: { count: 0, page: 1, page_size: 25, total_pages: 1 },
      },
    });

    render(<DailySalesPage />);
    expect(await screen.findByText(/No orders found/i)).toBeInTheDocument();
  });

  it('shows sales awaiting approval separately from the totals', async () => {
    salesAPI.daily.mockResolvedValueOnce({
      data: {
        date: '2026-09-12',
        summary: {
          ...MOCK_SUMMARY,
          pending_approval_count: 2,
          pending_approval_total: '350.00',
          pending_approval_paid: '200.00',
        },
        orders: [],
        pagination: { count: 0, page: 1, page_size: 25, total_pages: 1 },
      },
    });
    render(<DailySalesPage />);
    const banner = await screen.findByTestId('daily-pending-approval');
    expect(banner).toHaveTextContent(/2 sales awaiting approval/);
    expect(banner).toHaveTextContent(/already collected/);
  });

  it('hides the awaiting-approval banner when nothing is waiting', async () => {
    render(<DailySalesPage />);
    await screen.findByText('SALE-PAID-01');
    expect(screen.queryByTestId('daily-pending-approval')).not.toBeInTheDocument();
  });

  it('shows who paid and how much on the Debt collected tab', async () => {
    render(<DailySalesPage />);
    await screen.findByText('SALE-PAID-01');

    fireEvent.click(screen.getByTestId('daily-sales-tab-collected'));

    expect(await screen.findByText('Eve Payer')).toBeInTheDocument();
    expect(screen.getByText(/Amount paid/i)).toBeInTheDocument();
    expect(screen.getByText(/Collected by/i)).toBeInTheDocument();
    expect(screen.queryByText('SALE-PAID-01')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Eve Payer' })).toHaveAttribute(
      'href',
      '/sales/daily/customers/7?date=2026-09-12'
    );
  });

  it('opens Debt collected from the Prior Debt Collected card', async () => {
    render(<DailySalesPage />);
    await screen.findByText('SALE-PAID-01');

    fireEvent.click(screen.getByTestId('daily-sales-card-collected'));

    expect(await screen.findByText('Eve Payer')).toBeInTheDocument();
    expect(screen.queryByText('SALE-PAID-01')).not.toBeInTheDocument();
  });

  it('shows empty collections state when nobody paid that day', async () => {
    salesAPI.daily.mockResolvedValue({
      data: {
        date: '2026-09-12',
        summary: { ...MOCK_SUMMARY, total_debt_collected: '0.00', debt_settlement_count: 0 },
        orders: MOCK_ORDERS,
        collections: { date: '2026-09-12', count: 0, total: '0.00', results: [] },
        pagination: { count: 3, page: 1, page_size: 25, total_pages: 1 },
      },
    });

    render(<DailySalesPage />);
    await screen.findByText('SALE-PAID-01');
    fireEvent.click(screen.getByTestId('daily-sales-tab-collected'));
    expect(await screen.findByText(/No collections on this day/i)).toBeInTheDocument();
  });
});
