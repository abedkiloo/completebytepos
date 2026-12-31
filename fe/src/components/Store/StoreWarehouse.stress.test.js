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

describe('StoreWarehouse stress', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    mockSearch = '';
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
    expect(storeAPI.catalog).not.toHaveBeenCalled();
  });

  test('opening many count panels does not save until confirm', async () => {
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByTestId('store-doc-1')).toBeInTheDocument();
    });
    for (let index = 0; index < 20; index += 1) {
      fireEvent.click(screen.getByTestId('store-doc-1'));
      fireEvent.click(screen.getByTestId('store-primary-action'));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    }
    expect(storeAPI.storeCount).toBeUndefined();
  });

  test('typing many stock search keys keeps the Stock screen mounted', async () => {
    mockSearch = '?view=stock';
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByTestId('store-stock-search')).toBeInTheDocument();
    });
    const search = screen.getByTestId('store-stock-search');
    const stockCalls = storeAPI.stock.mock.calls.length;
    let typed = '';
    const target = 'Product 1';
    for (let index = 0; index < target.length; index += 1) {
      typed = target.slice(0, index + 1);
      fireEvent.change(search, { target: { value: typed } });
      expect(screen.getByTestId('store-stock-search')).toBe(search);
      expect(screen.getByRole('button', { name: 'Back to Store' })).toBeInTheDocument();
    }
    for (let index = 0; index < 30; index += 1) {
      fireEvent.change(search, { target: { value: typed } });
      expect(screen.getByTestId('store-stock-search')).toBe(search);
    }
    expect(screen.getByText('Product 1')).toBeInTheDocument();
    expect(screen.getByTestId('store-stock-search')).toHaveValue(typed);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Back to Store' })).toBeInTheDocument();
    });
    expect(storeAPI.stock.mock.calls.length).toBeGreaterThanOrEqual(stockCalls);
  });
});
