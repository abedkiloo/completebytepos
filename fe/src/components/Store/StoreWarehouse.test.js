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
    receive: jest.fn(),
    adjust: jest.fn(),
    requestGoods: jest.fn(),
    send: jest.fn(),
    startReturn: jest.fn(),
  },
}));

jest.mock('../../utils/toast', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

function seedAuth({ storeOn = true, salesOn = true } = {}) {
  localStorage.setItem(
    'permissions',
    JSON.stringify([
      { module: 'store', action: 'view', name: 'store.view' },
      { module: 'store', action: 'receive', name: 'store.receive' },
      { module: 'store', action: 'count', name: 'store.count' },
      { module: 'store', action: 'confirm', name: 'store.confirm' },
      { module: 'store', action: 'request', name: 'store.request' },
      { module: 'store', action: 'adjust', name: 'store.adjust' },
      { module: 'store', action: 'manage', name: 'store.manage' },
    ])
  );
  localStorage.setItem(
    'enabled_modules',
    JSON.stringify({
      store: {
        is_enabled: storeOn,
        features: {
          store_stock: { is_enabled: true },
          store_receive: { is_enabled: true },
          store_requests: { is_enabled: true },
          store_dispatch: { is_enabled: true },
          store_returns: { is_enabled: true },
          store_reports: { is_enabled: true },
        },
      },
      sales: { is_enabled: salesOn, features: {} },
    })
  );
}

describe('StoreWarehouse', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    mockSearch = '';
    seedAuth();
    storeAPI.stock.mockResolvedValue({
      data: {
        results: [
          {
            product_id: 1,
            variant_id: null,
            name: 'Shop Shirt (Large / Blue)',
            sku: 'SHOP-SHIRT-1',
            store_qty: 6,
            in_transit: 2,
            shop_qty: 4,
            low_store: false,
          },
        ],
      },
    });
    storeAPI.catalog.mockResolvedValue({
      data: {
        results: [
          {
            product_id: 1,
            variant_id: 9,
            name: 'Shop Shirt (Large / Blue)',
            sku: 'SHOP-SHIRT-1',
          },
        ],
      },
    });
    storeAPI.transfers.mockResolvedValue({ data: [] });
    storeAPI.report.mockResolvedValue({
      data: {
        store_qty: 6,
        shop_qty: 4,
        in_transit: 2,
        requests_waiting: 0,
        variance_open: 0,
        slow_shop_stock: [],
      },
    });
  });

  test('shows store, in transit, and shop qty on the same line', async () => {
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getAllByText('Shop Shirt (Large / Blue)').length).toBeGreaterThan(0);
    });
    expect(screen.getByText('SHOP-SHIRT-1')).toBeInTheDocument();
    expect(screen.getAllByText('6').length).toBeGreaterThan(0);
    expect(screen.getAllByText('4').length).toBeGreaterThan(0);
    expect(screen.getAllByText('2').length).toBeGreaterThan(0);
  });

  test('hides shop request tab when sales module is off', async () => {
    seedAuth({ salesOn: false });
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByText('Store stock')).toBeInTheDocument();
    });
    expect(screen.queryByText('Requests')).not.toBeInTheDocument();
    expect(screen.queryByText('Shop receive')).not.toBeInTheDocument();
  });

  test('receive picker lists shop variant names from the catalog', async () => {
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByText('Receive')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('Receive'));
    await waitFor(() => {
      expect(screen.getByText('Choose shop product')).toBeInTheDocument();
    });
    expect(screen.getAllByText('Shop Shirt (Large / Blue)').length).toBeGreaterThan(0);
    expect(screen.queryByText('Warehouse Soap')).not.toBeInTheDocument();
  });
});
