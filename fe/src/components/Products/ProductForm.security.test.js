import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { installLocalStorageMock } from '../../test-utils';

jest.mock(
  'react-router-dom',
  () => ({
    Link: ({ children, ...props }) => <a {...props}>{children}</a>,
  }),
  { virtual: true }
);

jest.mock('../../hooks/useProductVariantsEnabled', () => ({
  __esModule: true,
  useProductVariantsEnabled: () => false,
}));

jest.mock('../../services/api', () => ({
  productsAPI: {
    create: jest.fn(),
    update: jest.fn(),
    checkDuplicate: jest.fn().mockResolvedValue({ data: { duplicate: null } }),
    units: { options: jest.fn().mockResolvedValue({ data: { results: [] } }) },
  },
  categoriesAPI: { list: jest.fn().mockResolvedValue({ data: [] }) },
  sizesAPI: { list: jest.fn().mockResolvedValue({ data: [] }) },
  colorsAPI: { list: jest.fn().mockResolvedValue({ data: [] }) },
  suppliersAPI: { list: jest.fn().mockResolvedValue({ data: [] }) },
  modulesAPI: { list: jest.fn().mockResolvedValue({ data: {} }) },
}));

jest.mock('../../hooks/useStoreSettings', () => ({
  useStoreSettings: () => ({ settings: { maker_checker_enabled: false } }),
}));

jest.mock('../../hooks/useModuleSettings', () => ({
  useModuleSettings: () => ({ settings: { hold_old_price_until_stock_finishes: true } }),
}));

jest.mock('../../hooks/useDebouncedValue', () => ({
  useDebouncedValue: (value) => value,
}));

jest.mock('../../hooks/useProductUnits', () => ({
  useProductUnits: () => ({ options: [] }),
}));

jest.mock('../Shared/SearchableSelect', () => () => null);
jest.mock('./CategoryForm', () => () => null);
jest.mock('../Suppliers/SupplierForm', () => () => null);
jest.mock('../Approvals/PendingApprovalBadges', () => () => null);
jest.mock('../Approvals/ChangeReasonField', () => () => null);
jest.mock('./VariantDraftSummary', () => () => null);
jest.mock('./ProductVariantsPanel', () => () => null);

import ProductForm from './ProductForm';

describe('ProductForm security', () => {
  beforeEach(() => {
    installLocalStorageMock();
  });

  test('hides cost and queued cost when the role cannot edit cost', () => {
    render(
      <ProductForm
        product={{
          id: 3,
          name: 'Secret Cost Oil',
          category: 1,
          price: '100.00',
          selling_price: '100.00',
          cost: '77.77',
          queued_cost: '88.88',
          stock_quantity: 4,
        }}
        categories={[{ id: 1, name: 'Grocery' }]}
        onClose={jest.fn()}
        onSave={jest.fn()}
        showCost={false}
        fieldAccess={{ catalog: true, pricing: true, cost: false, stock: false }}
      />
    );
    expect(screen.queryByDisplayValue('77.77')).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue('88.88')).not.toBeInTheDocument();
    expect(screen.queryByText(/77\.77/)).not.toBeInTheDocument();
    expect(screen.queryByText(/88\.88/)).not.toBeInTheDocument();
  });

  test('confirm note does not leak cost amounts when the role cannot see cost', async () => {
    render(
      <ProductForm
        product={{
          id: 3,
          name: 'Secret Cost Oil',
          category: 1,
          price: '100.00',
          selling_price: '100.00',
          mrp: '200.00',
          cost: '77.77',
          queued_cost: '88.88',
          stock_quantity: 4,
          has_variants: false,
        }}
        categories={[{ id: 1, name: 'Grocery' }]}
        onClose={jest.fn()}
        onSave={jest.fn()}
        showCost={false}
        fieldAccess={{ catalog: true, pricing: true, cost: false, stock: false }}
      />
    );
    fireEvent.change(document.querySelector('input[name="selling_price"]'), {
      target: { name: 'selling_price', value: '180.00' },
    });
    fireEvent.click(screen.getByRole('button', { name: /update/i }));
    expect(
      await screen.findByText(/keep the current selling price until they finish/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/77\.77/)).not.toBeInTheDocument();
    expect(screen.queryByText(/88\.88/)).not.toBeInTheDocument();
  });
});
