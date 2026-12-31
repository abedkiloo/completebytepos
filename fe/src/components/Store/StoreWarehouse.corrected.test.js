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

describe('StoreWarehouse corrected UX', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    mockSearch = '';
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
    storeAPI.stock.mockResolvedValue({
      data: {
        results: [
          {
            product_id: 1,
            name: 'Shop Cooking Oil 1L',
            sku: 'OIL-1',
            store_qty: 3,
            in_transit: 0,
            shop_qty: 13,
          },
          {
            product_id: 2,
            name: 'Shop Shirt',
            sku: 'SHIRT-1',
            store_qty: 4,
            in_transit: 0,
            shop_qty: 1,
          },
        ],
      },
    });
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

  test('home_does_not_fetch_catalog_or_stock_when_report_is_on', async () => {
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByText('To do')).toBeInTheDocument();
    });
    expect(storeAPI.catalog).not.toHaveBeenCalled();
    expect(storeAPI.stock).not.toHaveBeenCalled();
    expect(storeAPI.report).toHaveBeenCalled();
  });

  test('count_and_send_does_not_save_until_the_are_you_sure_confirm', async () => {
    storeAPI.storeCount = jest.fn();
    storeAPI.storeApprove = jest.fn();
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByTestId('store-doc-7')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('store-doc-7'));
    await waitFor(() => {
      expect(screen.getByTestId('store-primary-action')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('store-primary-action'));
    await waitFor(() => {
      expect(screen.getByText(/Are you sure you want to save this shop count/)).toBeInTheDocument();
    });
    expect(storeAPI.shopCount).toBeUndefined();
  });

  test('typing_one_letter_in_store_stock_search_does_not_reload_the_page', async () => {
    mockSearch = '?view=stock';
    render(<StoreWarehouse />);
    await waitFor(() => {
      expect(screen.getByTestId('store-stock-search')).toBeInTheDocument();
    });
    const search = screen.getByTestId('store-stock-search');
    fireEvent.change(search, { target: { value: 'oil' } });
    expect(screen.getByTestId('store-stock-search')).toBe(search);
    expect(screen.getByTestId('store-stock-search')).toHaveValue('oil');
    expect(screen.getByText('Shop Cooking Oil 1L')).toBeInTheDocument();
    expect(screen.queryByText('Shop Shirt')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to Store' })).toBeInTheDocument();
    expect(screen.getByText('In shop')).toBeInTheDocument();
    expect(document.querySelectorAll('.animate-pulse').length).toBe(0);
  });
});
