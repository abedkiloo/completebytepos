import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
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

describe('StoreWarehouse stress', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(
      'permissions',
      JSON.stringify([
        { module: 'store', action: 'view', name: 'store.view' },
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
            store_receive: { is_enabled: true },
            store_dispatch: { is_enabled: true },
            store_reports: { is_enabled: true },
          },
        },
        sales: { is_enabled: true, features: {} },
      })
    );
    storeAPI.stock.mockResolvedValue({
      data: {
        results: Array.from({ length: 200 }, (_, index) => ({
          product_id: index + 1,
          name: `Product ${index + 1}`,
          sku: `SKU-${index + 1}`,
          store_qty: 1,
          in_transit: 0,
          shop_qty: 1,
        })),
      },
    });
    storeAPI.catalog.mockResolvedValue({ data: { results: [] } });
    storeAPI.transfers.mockResolvedValue({
      data: Array.from({ length: 120 }, (_, index) => ({
        id: index + 1,
        number: `ST-${index + 1}`,
        kind: 'send',
        status: 'draft',
        lines: [{ id: index + 1, product_name: `Product ${index + 1}`, requested_qty: 1 }],
      })),
    });
    storeAPI.report.mockResolvedValue({
      data: { store_qty: 200, shop_qty: 200, in_transit: 0, requests_waiting: 0, variance_open: 0, slow_shop_stock: [] },
    });
  });

  test('home to-do renders a large waiting list', async () => {
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByTestId('store-doc-1')).toBeInTheDocument();
    });
    expect(screen.getByTestId('store-doc-120')).toBeInTheDocument();
    expect(screen.getAllByText('Count and send to shop').length).toBe(120);
  });
});
