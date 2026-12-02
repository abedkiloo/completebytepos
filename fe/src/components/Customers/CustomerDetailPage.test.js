import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { customersAPI, salesAPI } from '../../services/api';
import { userHasAdminSaleOverride } from '../../utils/saleCompletionApproval';
import { hasPermission } from '../../utils/roleAccess';

const mockNavigate = jest.fn();

let mockSearchParams = new URLSearchParams();

jest.mock('react-router-dom', () => {
  const React = require('react');
  return {
    useNavigate: () => mockNavigate,
    useParams: () => ({ customerId: '7' }),
    useSearchParams: () => {
      const [params, setParams] = React.useState(() => mockSearchParams);
      return [
        params,
        (updater) => {
          setParams((prev) => {
            const next = typeof updater === 'function' ? updater(prev) : updater;
            mockSearchParams = next;
            return next;
          });
        },
      ];
    },
    Link: ({ to, children, ...props }) => (
      <a href={typeof to === 'string' ? to : '#'} {...props}>
        {children}
      </a>
    ),
  };
});

jest.mock('../../services/api', () => ({
  customersAPI: {
    detail: jest.fn(),
    update: jest.fn(),
    get: jest.fn(),
  },
  salesAPI: {
    get: jest.fn(),
    refund: jest.fn(),
    rollback: jest.fn(),
  },
}));

jest.mock('../../utils/saleCompletionApproval', () => ({
  userHasAdminSaleOverride: jest.fn(() => true),
}));

jest.mock('../../utils/roleAccess', () => ({
  getStoredAuth: () => ({
    permissions: [
      { module: 'customers', action: 'view', name: 'customers.view' },
      { module: 'customers', action: 'update', name: 'customers.update' },
      { module: 'debt_management', action: 'view', name: 'debt_management.view' },
      { module: 'debt_management', action: 'update', name: 'debt_management.update' },
    ],
  }),
  hasPermission: jest.fn(() => true),
  isManagerOrAdminFromStorage: () => true,
}));

jest.mock('../../hooks/useModuleSettings', () => ({
  useModuleSettings: () => ({ settings: {} }),
}));

jest.mock('../../hooks/useStoreSettings', () => ({
  useStoreSettings: () => ({ settings: {} }),
}));

jest.mock('../Shared/CommitConfirm', () => ({
  __esModule: true,
  default: ({ open, title, onConfirm }) =>
    open ? (
      <div>
        <p>{title}</p>
        <button type="button" onClick={onConfirm}>
          Confirm & update
        </button>
      </div>
    ) : null,
}));

jest.mock('../../utils/toast', () => ({
  toast: { error: jest.fn(), success: jest.fn(), warning: jest.fn() },
}));

jest.mock('../../utils/navBadges', () => ({
  dispatchNavBadgesRefresh: jest.fn(),
}));

jest.mock('../../utils/saleRefund', () => ({
  userCanRefundSales: () => true,
  userCanRollbackSales: () => false,
  userCanUnvoidSales: () => false,
  handleSaleRefundResponse: jest.fn(),
}));

jest.mock('./ReceiveWalletPaymentDialog', () => () => null);
jest.mock('./TransferCollectionCustomerDialog', () => ({
  __esModule: true,
  default: ({ open, collection }) =>
    open ? <div data-testid="move-payment-dialog">{collection?.id}</div> : null,
}));
jest.mock('../Sales/SaleDetailDialog', () => () => null);
jest.mock('../Sales/RefundSaleDialog', () => () => null);
jest.mock('../Sales/SaleRollbackDialog', () => () => null);

jest.mock('lucide-react', () => {
  const React = require('react');
  const Icon = () => React.createElement('span');
  return new Proxy(
    {},
    {
      get: () => Icon,
    }
  );
});

jest.mock('../page', () => ({
  PageShell: ({ children }) => <div>{children}</div>,
  PageHeader: ({ title, children }) => (
    <header>
      <h1>{title}</h1>
      {children}
    </header>
  ),
  PageLoading: () => <div>Loading…</div>,
  EmptyState: ({ title }) => <div>{title}</div>,
  SummaryCard: ({ label, value, onClick, pressed, testId }) =>
    typeof onClick === 'function' ? (
      <button
        type="button"
        onClick={onClick}
        aria-pressed={pressed ? 'true' : 'false'}
        data-testid={testId}
      >
        <span>{label}</span>
        <span>{value}</span>
      </button>
    ) : (
      <div data-testid={testId}>
        <span>{label}</span>
        <span>{value}</span>
      </div>
    ),
  DataTable: ({ children }) => <table>{children}</table>,
  DataTableHeader: ({ children }) => (
    <thead>
      <tr>{children}</tr>
    </thead>
  ),
  DataTableHead: ({ children }) => <th>{children}</th>,
  DataTableBody: ({ children }) => <tbody>{children}</tbody>,
  DataTableRow: ({ children, onClick, className, ...rest }) => (
    <tr onClick={onClick} className={className} {...rest}>
      {children}
    </tr>
  ),
  DataTableCell: ({ children }) => <td>{children}</td>,
  ListPaginationRail: ({ children }) => <div>{children}</div>,
}));

jest.mock('../ui/button', () => ({
  Button: ({ children, onClick, asChild, ...rest }) =>
    asChild ? <>{children}</> : (
      <button type="button" onClick={onClick} {...rest}>
        {children}
      </button>
    ),
}));

jest.mock('../ui/badge', () => ({
  Badge: ({ children }) => <span>{children}</span>,
}));

jest.mock('./CustomerWalletBalance', () => ({
  CustomerWalletBalance: () => <div data-testid="wallet-balance" />,
}));

import CustomerDetailPage from './CustomerDetailPage';

const DETAIL = {
  customer: {
    id: 7,
    name: 'Jane Doe',
    phone: '0712345678',
    email: 'jane@example.com',
    customer_code: 'C-7',
    wallet_balance: '-300.00',
    wallet_debt: '300.00',
    wallet_credit: '0.00',
    total_outstanding: '0.00',
    standing: 'debt',
    is_active: true,
  },
  standing_summary: {
    standing: 'debt',
    wallet_debt: '300.00',
    wallet_credit: '0.00',
    total_outstanding: '0.00',
    lifetime_orders: 1,
    lifetime_sales_total: '630.00',
    total_debt_incurred: '600.00',
    total_debt_collected: '300.00',
  },
  orders: [
    {
      id: 11,
      sale_number: 'SALE-11',
      occurred_at: '2026-09-10T12:00:00Z',
      total: '630.00',
      paid_amount: '330.00',
      debt_amount: '300.00',
      payment_status: 'partial',
    },
  ],
  orders_pagination: { count: 1, page: 1, page_size: 25 },
  ledger: [
    {
      id: 2,
      source_type: 'debt_settlement',
      amount: '300.00',
      balance_after: '-300.00',
      previous_debt: '600.00',
      payment_amount: '300.00',
      new_debt: '300.00',
      created_at: '2026-09-11T09:00:00Z',
    },
  ],
  ledger_pagination: { count: 1, page: 1, page_size: 50 },
};

describe('CustomerDetailPage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    userHasAdminSaleOverride.mockReturnValue(true);
    hasPermission.mockReturnValue(true);
    mockSearchParams = new URLSearchParams();
    customersAPI.detail.mockResolvedValue({ data: DETAIL });
    customersAPI.get.mockResolvedValue({ data: DETAIL.customer });
  });

  it('loads profile, orders, and debt KPIs', async () => {
    render(<CustomerDetailPage />);

    expect(await screen.findByRole('heading', { name: 'Jane Doe' })).toBeInTheDocument();
    expect(customersAPI.detail).toHaveBeenCalledWith('7', expect.any(Object));
    expect(screen.getByText('SALE-11')).toBeInTheDocument();
    expect(screen.getByText(/Wallet debt/i)).toBeInTheDocument();
    expect(screen.getByText(/Lifetime sales/i)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Edit/i }).length).toBeGreaterThan(0);
    expect(screen.getByText('Customer information')).toBeInTheDocument();
    expect(screen.getAllByText('0712345678').length).toBeGreaterThan(0);
    expect(screen.getByText('No calls recorded yet.')).toBeInTheDocument();
  });

  it('opens the edit form from the customer profile', async () => {
    render(<CustomerDetailPage />);
    await screen.findByRole('heading', { name: 'Jane Doe' });
    fireEvent.click(screen.getAllByRole('button', { name: /Edit/i })[0]);
    expect(await screen.findByRole('heading', { name: /Edit duka/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/Duka name/i)).toHaveValue('Jane Doe');
  });

  it('opens sale detail when an order row is clicked', async () => {
    salesAPI.get.mockResolvedValue({ data: { id: 11, sale_number: 'SALE-11' } });
    render(<CustomerDetailPage />);
    await screen.findByText('SALE-11');
    fireEvent.click(screen.getByText('SALE-11'));
    await waitFor(() => {
      expect(salesAPI.get).toHaveBeenCalledWith(11);
    });
  });

  it('shows not-found empty state when API fails', async () => {
    customersAPI.detail.mockRejectedValue({ response: { data: { error: 'missing' } } });
    render(<CustomerDetailPage />);
    expect(await screen.findByText(/Customer not found/i)).toBeInTheDocument();
  });

  it('shows debt repayments in a darker row', async () => {
    render(<CustomerDetailPage />);
    await screen.findByRole('heading', { name: 'Jane Doe' });
    fireEvent.click(screen.getByRole('button', { name: /Debt & payments/i }));
    expect(await screen.findByTestId('debt-repayment-row-2')).toHaveClass('bg-muted/60');
    expect(screen.queryByTestId('clear-debt-repayment-2')).not.toBeInTheDocument();
    expect(screen.getByTestId('move-debt-payment-2')).toBeInTheDocument();
  });

  it('opens the move dialog for an admin debt payment', async () => {
    render(<CustomerDetailPage />);
    await screen.findByRole('heading', { name: 'Jane Doe' });
    fireEvent.click(screen.getByRole('button', { name: /Debt & payments/i }));
    fireEvent.click(await screen.findByTestId('move-debt-payment-2'));
    expect(screen.getByTestId('move-payment-dialog')).toHaveTextContent('2');
  });

  it('hides the move control from someone who is not an admin', async () => {
    userHasAdminSaleOverride.mockReturnValue(false);
    hasPermission.mockImplementation((_perms, module, action) => {
      if (module === 'debt_management' && action === 'correct') return false;
      return true;
    });
    render(<CustomerDetailPage />);
    await screen.findByRole('heading', { name: 'Jane Doe' });
    fireEvent.click(screen.getByRole('button', { name: /Debt & payments/i }));
    expect(screen.queryByTestId('move-debt-payment-2')).not.toBeInTheDocument();
  });

  it('shows three calls and reveals the rest', async () => {
    customersAPI.detail.mockResolvedValue({
      data: {
        ...DETAIL,
        calls_enabled: true,
        calls_count: 4,
        calls: [
          { id: 1, called_on: '16 November', outcome_label: 'Called', called_by: 'Mercy', request_summary: 'Discussed sofa legs' },
          { id: 2, called_on: '9 November', outcome_label: 'No answer', called_by: 'Brian', request_summary: 'No response' },
          { id: 3, called_on: '2 November', outcome_label: 'Called', called_by: 'Mercy', request_summary: 'Asked about product availability' },
          { id: 4, called_on: '1 October', outcome_label: 'Call later', called_by: 'Mercy', request_summary: 'Older note' },
        ],
      },
    });
    render(<CustomerDetailPage />);
    expect(await screen.findByText(/Discussed sofa legs/)).toBeInTheDocument();
    expect(screen.queryByText(/Older note/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /View complete call history/i }));
    expect(screen.getByText(/Older note/)).toBeInTheDocument();
  });

  it('corrected: standing cards open ledger, orders, and invoices', async () => {
    render(<CustomerDetailPage />);
    await screen.findByTestId('customer-standing-cards');

    fireEvent.click(screen.getByTestId('customer-card-wallet-debt'));
    expect(mockSearchParams.get('tab')).toBe('ledger');
    expect(screen.getByTestId('customer-card-wallet-debt')).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    fireEvent.click(screen.getByTestId('customer-card-lifetime-sales'));
    expect(mockSearchParams.get('tab')).toBeNull();
    expect(screen.getByTestId('customer-card-lifetime-sales')).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    fireEvent.click(screen.getByTestId('customer-card-debt-collected'));
    expect(mockSearchParams.get('tab')).toBe('ledger');

    fireEvent.click(screen.getByTestId('customer-card-invoice-outstanding'));
    expect(mockNavigate).toHaveBeenCalledWith(
      `/invoices?search=${encodeURIComponent('Jane Doe')}`
    );
  });

  it('stress: standing cards stay correct after many tab switches', async () => {
    render(<CustomerDetailPage />);
    await screen.findByTestId('customer-standing-cards');
    for (let i = 0; i < 25; i += 1) {
      fireEvent.click(screen.getByTestId('customer-card-wallet-debt'));
      fireEvent.click(screen.getByTestId('customer-card-lifetime-sales'));
    }
    expect(mockSearchParams.get('tab')).toBeNull();
    expect(screen.getByTestId('customer-card-lifetime-sales')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('security: standing cards stay usable without debt collect permission', async () => {
    hasPermission.mockImplementation((_perms, module, action) => {
      if (module === 'debt_management') return false;
      return true;
    });
    render(<CustomerDetailPage />);
    await screen.findByTestId('customer-card-wallet-debt');
    fireEvent.click(screen.getByTestId('customer-card-wallet-debt'));
    expect(mockSearchParams.get('tab')).toBe('ledger');
    expect(screen.queryByRole('button', { name: /Receive payment/i })).not.toBeInTheDocument();
  });

  it('module: debt board link stays gated while KPI cards remain clickable', async () => {
    hasPermission.mockImplementation((_perms, module, action) => {
      if (module === 'debt_management' && action === 'view') return false;
      if (module === 'debt_management' && action === 'update') return false;
      return true;
    });
    render(<CustomerDetailPage />);
    await screen.findByTestId('customer-card-debt-collected');
    expect(screen.queryByRole('link', { name: /Debt board/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('customer-card-debt-collected'));
    expect(mockSearchParams.get('tab')).toBe('ledger');
  });
});
