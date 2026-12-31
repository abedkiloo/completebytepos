import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { installLocalStorageMock } from '../../test-utils';

jest.mock(
  'react-router-dom',
  () => ({
    Link: ({ children, ...props }) => <a {...props}>{children}</a>,
  }),
  { virtual: true }
);

jest.mock('../../utils/moduleFeatures', () => ({
  ...jest.requireActual('../../utils/moduleFeatures'),
  isProductVariantsEnabled: jest.fn(() => true),
}));

jest.mock('../../hooks/useProductVariantsEnabled', () => ({
  __esModule: true,
  useProductVariantsEnabled: jest.fn(),
}));

jest.mock('../../services/api', () => ({
  productsAPI: {
    create: jest.fn(),
    update: jest.fn(),
    checkDuplicate: jest.fn(),
    units: {
      options: jest.fn().mockResolvedValue({ data: { results: [] } }),
    },
  },
  categoriesAPI: { list: jest.fn() },
  sizesAPI: { list: jest.fn() },
  colorsAPI: { list: jest.fn() },
  suppliersAPI: { list: jest.fn() },
  modulesAPI: {
    list: jest.fn().mockResolvedValue({ data: {} }),
  },
}));

jest.mock('../../utils/variantDrafts', () => ({
  applyVariantDraftsAfterProductSave: jest.fn(),
}));

jest.mock('../../utils/toast', () => ({
  toast: {
    warning: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock('../../hooks/useStoreSettings', () => ({
  useStoreSettings: jest.fn(() => ({
    settings: { maker_checker_enabled: false },
  })),
}));

jest.mock('../../hooks/useModuleSettings', () => ({
  useModuleSettings: jest.fn(() => ({
    settings: { hold_old_price_until_stock_finishes: true },
  })),
}));

jest.mock('../../hooks/useDebouncedValue', () => ({
  useDebouncedValue: (value) => value,
}));

jest.mock('../Shared/SearchableSelect', () => (props) => (
  <select
    data-testid={`select-${props.name}`}
    name={props.name}
    value={props.value}
    onChange={props.onChange}
  >
    <option value="">—</option>
    {(props.options || []).map((opt) => (
      <option key={opt.id} value={String(opt.id)}>
        {opt.name}
      </option>
    ))}
  </select>
));

jest.mock('./CategoryForm', () => () => null);
jest.mock('../Suppliers/SupplierForm', () => () => null);
jest.mock('../Approvals/PendingApprovalBadges', () => () => null);
jest.mock('../Approvals/ChangeReasonField', () => (props) => (
  <textarea
    aria-label="change-reason"
    value={props.value}
    onChange={(e) => props.onChange(e.target.value)}
  />
));
jest.mock('./VariantDraftSummary', () => () => null);

let mockVariantSetup = {
  keys: ['1-10'],
  drafts: { '1-10': { price: '100', stock_quantity: '5', mrp: '120' } },
};

jest.mock('./ProductVariantsPanel', () => {
  const React = require('react');
  return function MockProductVariantsPanel({ onDraftsChange, onCombinationKeysChange }) {
    React.useEffect(() => {
      onCombinationKeysChange?.(mockVariantSetup.keys);
      onDraftsChange?.(mockVariantSetup.drafts);
    }, [onDraftsChange, onCombinationKeysChange]);
    return <div data-testid="variants-panel" />;
  };
});

import { productsAPI, categoriesAPI, sizesAPI, colorsAPI, suppliersAPI } from '../../services/api';
import { applyVariantDraftsAfterProductSave } from '../../utils/variantDrafts';
import { toast } from '../../utils/toast';
import { useStoreSettings } from '../../hooks/useStoreSettings';
import { useModuleSettings } from '../../hooks/useModuleSettings';
import { useProductVariantsEnabled } from '../../hooks/useProductVariantsEnabled';
import ProductForm from './ProductForm';

const categories = [{ id: 1, name: 'Apparel', parent: null }];

describe('ProductForm integration', () => {
  beforeEach(() => {
    installLocalStorageMock();
    localStorage.setItem(
      'enabled_modules',
      JSON.stringify({
        products: {
          is_enabled: true,
          features: { product_variants: { is_enabled: true } },
        },
      })
    );

    mockVariantSetup = {
      keys: ['1-10'],
      drafts: { '1-10': { price: '100', stock_quantity: '5', mrp: '120' } },
    };
    useStoreSettings.mockReturnValue({
      settings: { maker_checker_enabled: false },
    });
    useModuleSettings.mockReturnValue({
      settings: { hold_old_price_until_stock_finishes: true },
    });
    useProductVariantsEnabled.mockReturnValue(true);
    productsAPI.create.mockClear();
    productsAPI.update.mockClear();
    applyVariantDraftsAfterProductSave.mockClear();
    toast.warning.mockClear();
    toast.success.mockClear();
    toast.error.mockClear();
    categoriesAPI.list.mockResolvedValue({ data: categories });
    sizesAPI.list.mockResolvedValue({ data: [{ id: 1, name: 'Large', code: 'L' }] });
    colorsAPI.list.mockResolvedValue({ data: [{ id: 10, name: 'Blue' }] });
    suppliersAPI.list.mockResolvedValue({ data: [] });
    productsAPI.create.mockResolvedValue({ status: 201, data: { id: 99 } });
    productsAPI.update.mockResolvedValue({ status: 200, data: { id: 1, name: 'Updated' } });
    applyVariantDraftsAfterProductSave.mockResolvedValue({ applied: 1 });
    productsAPI.checkDuplicate.mockReset();
    productsAPI.checkDuplicate.mockResolvedValue({ data: { duplicate: null } });
  });

  const duplicateMessage =
    '"Sugar 2kg" already exists (SKU SUG-1). Open that product and update it instead of adding it again.';

  test('warns while typing that the product already exists and blocks saving', async () => {
    useProductVariantsEnabled.mockReturnValue(false);
    productsAPI.checkDuplicate.mockResolvedValue({
      data: { duplicate: { id: 7, name: 'Sugar 2kg', sku: 'SUG-1' }, message: duplicateMessage },
    });
    render(<ProductForm categories={categories} onClose={jest.fn()} onSave={jest.fn()} />);
    fireEvent.change(document.querySelector('input[name="name"]'), {
      target: { value: 'sugar 2KG', name: 'name' },
    });

    expect(await screen.findByText(duplicateMessage)).toBeInTheDocument();
    expect(productsAPI.checkDuplicate).toHaveBeenLastCalledWith('sugar 2KG', undefined);

    fireEvent.click(screen.getByRole('button', { name: /create/i }));
    expect(screen.queryByTestId('commit-confirm-ok')).not.toBeInTheDocument();
    expect(productsAPI.create).not.toHaveBeenCalled();
  });

  test('does not flag a product as a duplicate of itself when editing', async () => {
    render(
      <ProductForm
        product={{ id: 7, name: 'Sugar 2kg', category: 1, price: '50', selling_price: '50' }}
        categories={categories}
        onClose={jest.fn()}
        onSave={jest.fn()}
      />
    );
    await waitFor(() =>
      expect(document.querySelector('input[name="name"]').value).toBe('Sugar 2kg')
    );
    expect(productsAPI.checkDuplicate).not.toHaveBeenCalled();

    fireEvent.change(document.querySelector('input[name="name"]'), {
      target: { value: 'Sugar 1kg', name: 'name' },
    });
    await waitFor(() =>
      expect(productsAPI.checkDuplicate).toHaveBeenLastCalledWith('Sugar 1kg', 7)
    );
  });

  test('shows the server duplicate message if it slips past the live check', async () => {
    useProductVariantsEnabled.mockReturnValue(false);
    productsAPI.create.mockRejectedValue({
      response: { status: 400, data: { name: [duplicateMessage] } },
    });
    render(<ProductForm categories={categories} onClose={jest.fn()} onSave={jest.fn()} />);
    fireEvent.change(document.querySelector('input[name="name"]'), {
      target: { value: 'Sugar 2kg', name: 'name' },
    });
    fireEvent.change(document.querySelector('input[name="selling_price"]'), {
      target: { value: '50', name: 'selling_price' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create/i }));
    fireEvent.click(await screen.findByTestId('commit-confirm-ok'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(duplicateMessage));
    expect(screen.getAllByText(duplicateMessage).length).toBeGreaterThan(0);
  });

  const fillNameAndEnableVariants = async () => {
    fireEvent.change(document.querySelector('input[name="name"]'), {
      target: { value: 'Variant Tee', name: 'name' },
    });
    await waitFor(() => {
      expect(document.querySelector('input[name="has_variants"]')).toBeTruthy();
    });
    fireEvent.click(document.querySelector('input[name="has_variants"]'));
    await waitFor(() => {
      expect(screen.getByTestId('variants-panel')).toBeInTheDocument();
    });
  };

  test('create with variants applies drafts including stock', async () => {
    const onSave = jest.fn();
    render(
      <ProductForm categories={categories} onClose={jest.fn()} onSave={onSave} />
    );

    await fillNameAndEnableVariants();
    fireEvent.click(screen.getByRole('button', { name: /create/i }));
    fireEvent.click(await screen.findByTestId('commit-confirm-ok'));

    await waitFor(() => {
      expect(productsAPI.create).toHaveBeenCalled();
    });

    expect(applyVariantDraftsAfterProductSave).toHaveBeenCalledWith(
      99,
      mockVariantSetup.drafts,
      { includeStock: true, reason: '' }
    );

    await waitFor(() => {
      expect(onSave).toHaveBeenCalled();
    }, { timeout: 1000 });
  });

  test('create with variants keeps low stock threshold and reorder quantity', async () => {
    render(<ProductForm categories={categories} onClose={jest.fn()} onSave={jest.fn()} />);

    await fillNameAndEnableVariants();

    expect(screen.getByLabelText(/Low Stock Threshold/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Reorder Quantity/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Opening stock/i)).not.toBeInTheDocument();

    fireEvent.change(document.querySelector('input[name="low_stock_threshold"]'), {
      target: { name: 'low_stock_threshold', value: '4' },
    });
    fireEvent.change(document.querySelector('input[name="reorder_quantity"]'), {
      target: { name: 'reorder_quantity', value: '24' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create/i }));
    fireEvent.click(await screen.findByTestId('commit-confirm-ok'));

    await waitFor(() => {
      expect(productsAPI.create).toHaveBeenCalled();
    });

    const body = productsAPI.create.mock.calls[0][0];
    expect(body.get('low_stock_threshold')).toBe('4');
    expect(body.get('reorder_quantity')).toBe('24');
    expect(body.get('stock_quantity')).toBeNull();
  });

  test('edit with variants applies drafts without stock', async () => {
    const product = {
      id: 1,
      name: 'Variant Tee',
      category: 1,
      has_variants: true,
      available_sizes: [1],
      available_colors: [10],
      price: '100',
      selling_price: '100',
      is_active: true,
      track_stock: true,
    };

    render(
      <ProductForm
        product={product}
        categories={categories}
        onClose={jest.fn()}
        onSave={jest.fn()}
      />
    );

    await screen.findByTestId('variants-panel');
    fireEvent.click(screen.getByRole('button', { name: /update/i }));
    fireEvent.click(await screen.findByTestId('commit-confirm-ok'));

    await waitFor(() => {
      expect(productsAPI.update).toHaveBeenCalled();
    });

    expect(applyVariantDraftsAfterProductSave).toHaveBeenCalledWith(
      1,
      mockVariantSetup.drafts,
      { includeStock: false, reason: '' }
    );
  });

  test('edit simple product does not show stock field', async () => {
    const product = {
      id: 3,
      name: 'Simple Widget',
      category: 1,
      has_variants: false,
      price: '50',
      selling_price: '50',
      stock_quantity: 12,
      is_active: true,
      track_stock: true,
    };

    render(
      <ProductForm
        product={product}
        categories={categories}
        onClose={jest.fn()}
        onSave={jest.fn()}
      />
    );

    expect(screen.queryByLabelText(/Stock on hand/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Opening stock/i)).not.toBeInTheDocument();
  });

  test('edit product can upload an image', async () => {
    const product = {
      id: 3,
      name: 'Simple Widget',
      category: 1,
      has_variants: false,
      price: '50',
      selling_price: '50',
      cost: '20',
      stock_quantity: 12,
      is_active: true,
      track_stock: true,
    };

    render(
      <ProductForm
        product={product}
        categories={categories}
        onClose={jest.fn()}
        onSave={jest.fn()}
      />
    );

    const file = new File(['photo'], 'shelf.png', { type: 'image/png' });
    fireEvent.change(screen.getByTestId('product-image-input'), {
      target: { files: [file] },
    });
    fireEvent.click(screen.getByRole('button', { name: /update/i }));
    fireEvent.click(await screen.findByTestId('commit-confirm-ok'));

    await waitFor(() => {
      expect(productsAPI.update).toHaveBeenCalled();
    });
    const body = productsAPI.update.mock.calls[0][1];
    expect(body).toBeInstanceOf(FormData);
    expect(body.get('image')).toBe(file);
    expect(body.get('featured_slot')).toBe('1');
    expect(body.get('photo_2')).toBeNull();
    expect(body.get('clear_photos')).toBeNull();
    expect(screen.getByTestId('product-image-2')).toBeInTheDocument();
    expect(screen.getByTestId('product-image-4')).toBeInTheDocument();
  });

  test('editing one photo does not upload the other saved photos', async () => {
    const product = {
      id: 8,
      name: 'PVC Gold',
      category: 13,
      has_variants: false,
      price: '1900',
      selling_price: '1900',
      cost: '1100',
      mrp: '2000',
      is_active: true,
      track_stock: true,
      featured_slot: 1,
      photos: [1, 2, 3, 4].map((slot) => ({
        slot,
        url: `/media/products/view-${slot}.jpg`,
        is_featured: slot === 1,
      })),
    };
    render(
      <ProductForm product={product} categories={categories} onClose={jest.fn()} onSave={jest.fn()} />
    );
    const replacement = new File(['new'], 'view-2.png', { type: 'image/png' });
    fireEvent.change(screen.getByTestId('product-image-2'), {
      target: { files: [replacement] },
    });
    fireEvent.click(screen.getByRole('button', { name: /update/i }));
    fireEvent.click(await screen.findByTestId('commit-confirm-ok'));
    await waitFor(() => expect(productsAPI.update).toHaveBeenCalled());
    const body = productsAPI.update.mock.calls[0][1];
    expect(body.get('photo_2')).toBe(replacement);
    expect(body.get('image')).toBeNull();
    expect(body.get('photo_3')).toBeNull();
    expect(body.get('photo_4')).toBeNull();
    expect(body.get('clear_photos')).toBeNull();
  });

  test('blocks save when variants enabled but no combinations', async () => {
    mockVariantSetup = { keys: [], drafts: {} };

    render(<ProductForm categories={categories} onClose={jest.fn()} onSave={jest.fn()} />);

    await fillNameAndEnableVariants();
    fireEvent.click(screen.getByRole('button', { name: /create/i }));

    expect(toast.warning).toHaveBeenCalledWith(
      'Add at least one variant combination (size and/or color) before saving.'
    );
    expect(productsAPI.create).not.toHaveBeenCalled();
  });

  test('requires reason for sensitive edit when maker-checker is on', async () => {
    useStoreSettings.mockReturnValue({
      settings: { maker_checker_enabled: true },
    });

    const product = {
      id: 2,
      name: 'Simple Item',
      category: 1,
      has_variants: false,
      price: '100',
      selling_price: '100',
      mrp: '200',
      cost: '40',
      is_active: true,
      track_stock: true,
    };

    render(
      <ProductForm
        product={product}
        categories={categories}
        onClose={jest.fn()}
        onSave={jest.fn()}
      />
    );

    const priceInput = document.querySelector('input[name="selling_price"]');
    fireEvent.change(priceInput, { target: { value: '150', name: 'selling_price' } });
    await waitFor(() => {
      expect(priceInput.value).toBe('150');
    });
    fireEvent.click(screen.getByRole('button', { name: /update/i }));

    await waitFor(() => {
      expect(toast.warning).toHaveBeenCalled();
    });
    expect(toast.warning.mock.calls[0][0]).toMatch(/reason below/i);
    expect(productsAPI.update).not.toHaveBeenCalled();
  });

  test('warns when variant draft apply fails but still completes save', async () => {
    applyVariantDraftsAfterProductSave.mockRejectedValue(new Error('variant API down'));
    const onSave = jest.fn();

    render(
      <ProductForm categories={categories} onClose={jest.fn()} onSave={onSave} />
    );

    await fillNameAndEnableVariants();
    fireEvent.click(screen.getByRole('button', { name: /create/i }));
    fireEvent.click(await screen.findByTestId('commit-confirm-ok'));

    await waitFor(() => {
      expect(productsAPI.create).toHaveBeenCalled();
    });

    await waitFor(() => {
      expect(toast.warning).toHaveBeenCalledWith(
        'Product saved, but some variant price or stock values could not be applied. variant API down'
      );
    });

    await waitFor(() => {
      expect(onSave).toHaveBeenCalled();
    }, { timeout: 1000 });
  });

  test('loads the full size catalog so newly added sizes can be selected', async () => {
    render(<ProductForm categories={categories} onClose={jest.fn()} onSave={jest.fn()} />);
    await waitFor(() => {
      expect(sizesAPI.list).toHaveBeenCalledWith({
        is_active: 'true',
        page_size: 200,
      });
    });
    expect(colorsAPI.list).toHaveBeenCalledWith({
      is_active: 'true',
      page_size: 200,
    });
  });

  test('shows the hold note and loads the waiting selling price', async () => {
    useProductVariantsEnabled.mockReturnValue(false);
    render(
      <ProductForm
        product={{
          id: 11,
          name: 'Cooking Oil 1L',
          category: 1,
          price: '100.00',
          selling_price: '100.00',
          cost: '40.00',
          queued_price: '180.00',
          queued_cost: '90.00',
          stock_quantity: 10,
          has_variants: false,
        }}
        categories={categories}
        onClose={jest.fn()}
        onSave={jest.fn()}
      />
    );
    expect(
      await screen.findByText(/Pieces already in stock keep the current selling price and cost/i)
    ).toBeInTheDocument();
    expect(document.querySelector('input[name="selling_price"]').value).toBe('180.00');
    expect(screen.getByText(/Shop still sells at/i)).toBeInTheDocument();
  });

  test('confirm dialog says remaining stock keeps the current price when hold is on', async () => {
    useProductVariantsEnabled.mockReturnValue(false);
    render(
      <ProductForm
        product={{
          id: 12,
          name: 'Cooking Oil 1L',
          category: 1,
          price: '100.00',
          selling_price: '100.00',
          mrp: '200.00',
          cost: '40.00',
          stock_quantity: 10,
          has_variants: false,
        }}
        categories={categories}
        onClose={jest.fn()}
        onSave={jest.fn()}
      />
    );
    fireEvent.change(document.querySelector('input[name="selling_price"]'), {
      target: { name: 'selling_price', value: '180.00' },
    });
    fireEvent.click(screen.getByRole('button', { name: /update/i }));
    expect(
      await screen.findByText(/Pieces already in stock keep the current selling price until they finish/i)
    ).toBeInTheDocument();
    expect(productsAPI.update).not.toHaveBeenCalled();
  });

  test('confirm dialog says every remaining piece takes the new price when hold is off', async () => {
    useProductVariantsEnabled.mockReturnValue(false);
    useModuleSettings.mockReturnValue({
      settings: { hold_old_price_until_stock_finishes: false },
    });
    render(
      <ProductForm
        product={{
          id: 13,
          name: 'Cooking Oil 1L',
          category: 1,
          price: '100.00',
          selling_price: '100.00',
          mrp: '200.00',
          cost: '40.00',
          stock_quantity: 10,
          has_variants: false,
        }}
        categories={categories}
        onClose={jest.fn()}
        onSave={jest.fn()}
      />
    );
    fireEvent.change(document.querySelector('input[name="selling_price"]'), {
      target: { name: 'selling_price', value: '180.00' },
    });
    fireEvent.click(screen.getByRole('button', { name: /update/i }));
    expect(
      await screen.findByText(/every remaining piece at once/i)
    ).toBeInTheDocument();
  });
});
