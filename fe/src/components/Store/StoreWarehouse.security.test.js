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
    storeCount: jest.fn(),
    storeApprove: jest.fn(),
  },
}));

jest.mock('../../utils/toast', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

describe('StoreWarehouse security', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(
      'permissions',
      JSON.stringify([{ module: 'store', action: 'view', name: 'store.view' }])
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
          id: 4,
          number: 'ST-4',
          kind: 'send',
          status: 'draft',
          lines: [{ id: 8, product_name: 'Shirt', requested_qty: 2, store_qty: 5, shop_qty: 1 }],
        },
      ],
    });
    storeAPI.report.mockResolvedValue({
      data: { store_qty: 0, shop_qty: 0, in_transit: 0, requests_waiting: 0, variance_open: 0, slow_shop_stock: [] },
    });
  });

  test('view-only staff cannot receive, send, or confirm a count', async () => {
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByText('To do')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('store-action-receive')).not.toBeInTheDocument();
    expect(screen.queryByTestId('store-action-send')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('store-doc-4'));
    await waitFor(() => {
      expect(screen.getByText(/Someone with the next permission finishes it/)).toBeInTheDocument();
    });
    expect(screen.queryByTestId('store-primary-action')).not.toBeInTheDocument();
    expect(storeAPI.storeCount).not.toHaveBeenCalled();
    expect(storeAPI.storeApprove).not.toHaveBeenCalled();
    expect(screen.queryByText(/unit_cost|queued_cost|password/i)).not.toBeInTheDocument();
  });
});
