import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import StoreWarehouse from './StoreWarehouse';
import { storeAPI } from '../../services/api';

let mockSearch = '';

jest.mock('react-router-dom', () => ({
  useNavigate: () => jest.fn(),
  useLocation: () => ({ search: mockSearch, pathname: '/store' }),
}));

jest.mock('../../services/api', () => ({
  storeAPI: {
    stock: jest.fn(),
    catalog: jest.fn(),
    transfers: jest.fn(),
    report: jest.fn(),
  },
}));

jest.mock('../../utils/toast', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

function seed({ receiveOn = true, reportsOn = true, salesOn = true } = {}) {
  localStorage.setItem(
    'permissions',
    JSON.stringify([
      { module: 'store', action: 'view', name: 'store.view' },
      { module: 'store', action: 'receive', name: 'store.receive' },
      { module: 'store', action: 'count', name: 'store.count' },
    ])
  );
  localStorage.setItem(
    'enabled_modules',
    JSON.stringify({
      store: {
        is_enabled: true,
        features: {
          store_stock: { is_enabled: true },
          store_receive: { is_enabled: receiveOn },
          store_requests: { is_enabled: true },
          store_dispatch: { is_enabled: true },
          store_returns: { is_enabled: true },
          store_reports: { is_enabled: reportsOn },
        },
      },
      sales: { is_enabled: salesOn, features: {} },
    })
  );
}

describe('StoreWarehouse module gates', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    mockSearch = '';
    seed();
    storeAPI.stock.mockResolvedValue({ data: { results: [] } });
    storeAPI.catalog.mockResolvedValue({ data: { results: [] } });
    storeAPI.transfers.mockResolvedValue({ data: [] });
    storeAPI.report.mockResolvedValue({
      data: { store_qty: 0, shop_qty: 0, in_transit: 0, requests_waiting: 0, variance_open: 0, slow_shop_stock: [] },
    });
  });

  test('receive confirm stays hidden when store_receive is off', async () => {
    seed({ receiveOn: false });
    mockSearch = '?view=receive';
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByText('Receive is off')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Receive into Store' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Are you sure you want to receive/)).not.toBeInTheDocument();
  });

  test('receive action hides when store_receive is off', async () => {
    seed({ receiveOn: false });
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByText('To do')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('store-action-receive')).not.toBeInTheDocument();
  });

  test('send job stays available when store_dispatch is on', async () => {
    mockSearch = '?view=send';
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByText('Start send')).toBeInTheDocument();
    });
    expect(screen.getByText('Choose products, then count what leaves Store. Shop stock rises only after the shop counts.')).toBeInTheDocument();
  });

  test('home still loads stock when store_reports is off', async () => {
    seed({ reportsOn: false });
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByText('To do')).toBeInTheDocument();
    });
    expect(storeAPI.stock).toHaveBeenCalled();
    expect(storeAPI.report).not.toHaveBeenCalled();
  });

  test('stock search stays on the Stock screen when store_stock is on', async () => {
    mockSearch = '?view=stock';
    storeAPI.stock.mockResolvedValue({
      data: {
        results: [{ product_id: 1, name: 'Shop Oil', sku: 'OIL-1', store_qty: 2, in_transit: 0, shop_qty: 1 }],
      },
    });
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByTestId('store-stock-search')).toBeInTheDocument();
    });
    fireEvent.change(screen.getByTestId('store-stock-search'), { target: { value: 'oil' } });
    expect(screen.getByText('Shop Oil')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to Store' })).toBeInTheDocument();
  });

  test('reports link hides when store_reports is off', async () => {
    seed({ reportsOn: false });
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByText('See stock')).toBeInTheDocument();
    });
    expect(screen.queryByText('Store vs shop')).not.toBeInTheDocument();
  });
});
