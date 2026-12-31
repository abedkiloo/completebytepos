import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import StoreWarehouse from './StoreWarehouse';
import { storeAPI } from '../../services/api';

let mockSearch = '';
const mockNavigate = jest.fn();

jest.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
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
    storeCount: jest.fn(),
    storeApprove: jest.fn(),
    shopCount: jest.fn(),
    shopConfirm: jest.fn(),
    shopCountOut: jest.fn(),
    shopConfirmOut: jest.fn(),
    storeCountIn: jest.fn(),
    storeConfirmIn: jest.fn(),
    settle: jest.fn(),
  },
}));

jest.mock('../../utils/toast', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

function seedAuth({ storeOn = true, salesOn = true, actions } = {}) {
  const storeActions = actions || ['view', 'receive', 'count', 'confirm', 'request', 'adjust', 'manage'];
  localStorage.setItem(
    'permissions',
    JSON.stringify(storeActions.map((action) => ({ module: 'store', action, name: `store.${action}` })))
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

const waitingSend = {
  id: 11,
  number: 'ST-11',
  kind: 'send',
  status: 'draft',
  lines: [
    {
      id: 21,
      product_name: 'Shop Shirt (Large / Blue)',
      requested_qty: 3,
      store_counted_qty: 0,
      shop_counted_qty: 0,
      damaged_qty: 0,
      store_qty: 6,
      shop_qty: 4,
    },
  ],
};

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
    storeAPI.transfers.mockResolvedValue({ data: [waitingSend] });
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
    storeAPI.storeCount.mockResolvedValue({ data: waitingSend });
    storeAPI.storeApprove.mockResolvedValue({ data: { ...waitingSend, status: 'in_transit' } });
  });

  test('home shows one-job actions and a to-do, not eight tabs', async () => {
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByTestId('store-action-receive')).toBeInTheDocument();
    });
    expect(screen.getByText('Send to shop')).toBeInTheDocument();
    expect(screen.getByText('To do')).toBeInTheDocument();
    expect(screen.queryByText('Shop receive')).not.toBeInTheDocument();
    expect(screen.getByText('Count and send to shop')).toBeInTheDocument();
  });

  test('stock view still shows store, on the way, and shop qty', async () => {
    mockSearch = '?view=stock';
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getAllByText('Shop Shirt (Large / Blue)').length).toBeGreaterThan(0);
    });
    expect(screen.getByText('SHOP-SHIRT-1')).toBeInTheDocument();
    expect(screen.getAllByText('In Store').length).toBeGreaterThan(0);
    expect(screen.getAllByText('On the way').length).toBeGreaterThan(0);
    expect(screen.getByText('In shop')).toBeInTheDocument();
  });

  test('hides shop actions when sales module is off', async () => {
    seedAuth({ salesOn: false });
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByTestId('store-action-receive')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('store-action-send')).not.toBeInTheDocument();
    expect(screen.queryByText('Ask Store for goods')).not.toBeInTheDocument();
  });

  test('receive picker lists shop variant names from the catalog', async () => {
    mockSearch = '?view=receive';
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByText('Receive into Store')).toBeInTheDocument();
    });
    expect(screen.getAllByText('Search shop product').length).toBeGreaterThan(0);
    expect(screen.getByText('Shop Shirt (Large / Blue)')).toBeInTheDocument();
    expect(screen.queryByText('Warehouse Soap')).not.toBeInTheDocument();
  });

  test('send screen puts waiting counts above starting another send', async () => {
    mockSearch = '?view=send';
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByTestId('store-doc-11')).toBeInTheDocument();
    });
    const waiting = screen.getByTestId('store-doc-11');
    const start = screen.getByText('Start send');
    expect(waiting.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('Start another send')).toBeInTheDocument();
  });

  test('reports screen talks about stock comparison, not counting', async () => {
    mockSearch = '?view=reports';
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByText('See how much is in Store, on the way, and in the shop.')).toBeInTheDocument();
    });
    expect(screen.queryByText('Do the next step for this job. One confirm finishes the count.')).not.toBeInTheDocument();
  });

  test('count and send is one confirm that saves then approves', async () => {
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByTestId('store-doc-11')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('store-doc-11'));
    await waitFor(() => {
      expect(screen.getByTestId('store-primary-action')).toHaveTextContent('Count and send to shop');
    });
    expect(screen.queryByText('Save store count')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('store-primary-action'));
    await waitFor(() => {
      expect(storeAPI.storeCount).toHaveBeenCalled();
      expect(storeAPI.storeApprove).toHaveBeenCalledWith(11);
    });
  });
});
