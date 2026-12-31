import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import StoreWarehouse from './StoreWarehouse';
import { storeAPI } from '../../services/api';

jest.mock('react-router-dom', () => ({
  useNavigate: () => jest.fn(),
  useLocation: () => ({ search: '', pathname: '/store' }),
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

describe('StoreWarehouse corrected UX', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(
      'permissions',
      JSON.stringify([
        { module: 'store', action: 'view', name: 'store.view' },
        { module: 'store', action: 'count', name: 'store.count' },
        { module: 'store', action: 'confirm', name: 'store.confirm' },
      ])
    );
    localStorage.setItem(
      'enabled_modules',
      JSON.stringify({
        store: {
          is_enabled: true,
          features: {
            store_stock: { is_enabled: true },
            store_receive: { is_enabled: true },
            store_requests: { is_enabled: true },
            store_dispatch: { is_enabled: true },
            store_returns: { is_enabled: true },
            store_reports: { is_enabled: true },
          },
        },
        sales: { is_enabled: true, features: {} },
      })
    );
    storeAPI.stock.mockResolvedValue({ data: { results: [] } });
    storeAPI.catalog.mockResolvedValue({ data: { results: [] } });
    storeAPI.transfers.mockResolvedValue({
      data: [
        {
          id: 7,
          number: 'ST-7',
          kind: 'send',
          status: 'in_transit',
          lines: [{ id: 3, product_name: 'Shirt', requested_qty: 2, store_counted_qty: 2, store_qty: 4, shop_qty: 1 }],
        },
      ],
    });
    storeAPI.report.mockResolvedValue({
      data: { store_qty: 0, shop_qty: 0, in_transit: 0, requests_waiting: 0, variance_open: 0, slow_shop_stock: [] },
    });
  });

  test('raw backend status is not shown on the to-do or document', async () => {
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByText(/On the way to the shop/)).toBeInTheDocument();
    });
    expect(screen.queryByText('in_transit')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('store-doc-7'));
    await waitFor(() => {
      expect(screen.getByTestId('store-primary-action')).toHaveTextContent('Count and add to shop');
    });
    expect(screen.queryByText('Save shop count')).not.toBeInTheDocument();
    expect(screen.queryByText('Confirm shop receive')).not.toBeInTheDocument();
    expect(screen.getByTestId('store-doc-7')).toBeDisabled();
  });
});
