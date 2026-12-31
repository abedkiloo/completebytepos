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

  test('home loads transfers and report without waiting on catalog', async () => {
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByText('To do')).toBeInTheDocument();
    });
    expect(storeAPI.transfers).toHaveBeenCalled();
    expect(storeAPI.report).toHaveBeenCalled();
    expect(storeAPI.catalog).not.toHaveBeenCalled();
    expect(storeAPI.stock).not.toHaveBeenCalled();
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

  test('typing in stock search keeps the Stock screen and filters in place', async () => {
    mockSearch = '?view=stock';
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
          {
            product_id: 2,
            variant_id: null,
            name: 'Shop Cooking Oil 1L',
            sku: 'OIL-1',
            store_qty: 3,
            in_transit: 0,
            shop_qty: 13,
            low_store: false,
          },
        ],
      },
    });
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByTestId('store-stock-search')).toBeInTheDocument();
    });
    const stockCalls = storeAPI.stock.mock.calls.length;
    fireEvent.change(screen.getByTestId('store-stock-search'), { target: { value: 'oil' } });
    expect(screen.getByTestId('store-stock-search')).toHaveValue('oil');
    expect(screen.getByText('Shop Cooking Oil 1L')).toBeInTheDocument();
    expect(screen.queryByText('Shop Shirt (Large / Blue)')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'In Store 6' })).toBeInTheDocument();
    expect(screen.queryByText('Receive goods')).not.toBeInTheDocument();
    expect(storeAPI.stock.mock.calls.length).toBe(stockCalls);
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
      expect(screen.getByText(/Are you sure you want to save this Store count and send the goods/)).toBeInTheDocument();
    });
    expect(storeAPI.storeCount).not.toHaveBeenCalled();
    const confirmButtons = screen.getAllByRole('button', { name: 'Count and send to shop' });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);
    await waitFor(() => {
      expect(storeAPI.storeCount).toHaveBeenCalled();
      expect(storeAPI.storeApprove).toHaveBeenCalledWith(11);
    });
  });

  test('receive asks before saving and cancel leaves Store unchanged', async () => {
    mockSearch = '?view=receive';
    storeAPI.receive.mockResolvedValue({ data: { id: 1 } });
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByText('Receive into Store')).toBeInTheDocument();
    });
    const select = document.querySelector('select');
    fireEvent.change(select, { target: { value: '1:9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Receive into Store' }));
    await waitFor(() => {
      expect(screen.getByText(/Are you sure you want to receive 1 of Shop Shirt/)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(storeAPI.receive).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Receive into Store' }));
    await waitFor(() => {
      expect(screen.getByText('Receive into Store?')).toBeInTheDocument();
    });
    const receiveButtons = screen.getAllByRole('button', { name: 'Receive into Store' });
    fireEvent.click(receiveButtons[receiveButtons.length - 1]);
    await waitFor(() => {
      expect(storeAPI.receive).toHaveBeenCalled();
    });
  });
});
