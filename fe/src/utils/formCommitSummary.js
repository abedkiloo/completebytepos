/**
 * Summary rows for web pre-commit dialogs (create/update/send/toggle).
 */

/**
 * True when two money amounts differ by more than half a cent.
 *
 * Empty or non-numeric values fall back to a string compare. Null and
 * undefined are treated as empty.
 *
 * @param {string|number|null|undefined} next - Proposed amount.
 * @param {string|number|null|undefined} current - Live catalog amount.
 * @returns {boolean}
 */
export function moneyAmountChanged(next, current) {
  const left = Number(next);
  const right = Number(current);
  if (!Number.isFinite(left) || !Number.isFinite(right)) {
    return String(next ?? '') !== String(current ?? '');
  }
  return Math.abs(left - right) > 0.001;
}

/**
 * Confirm-dialog note for whether a price or cost edit rewrites remaining stock.
 *
 * Returns an empty string when this is a create, the product has variants, or
 * neither selling price nor cost changed. Stock below 0 is treated as 0.
 * Quantity 0 applies immediately. When the hold setting is on, pieces already
 * in stock keep the current amounts until they finish. When it is off, the new
 * amounts apply to every remaining piece at once. Completed sales stay unchanged.
 *
 * @param {object} [options]
 * @param {boolean} [options.isEdit=false] - True when updating an existing product.
 * @param {boolean} [options.hasVariants=false] - Variant parents price each size.
 * @param {boolean} [options.holdOldPrice=true] - Inventory hold setting. Missing is on.
 * @param {number|string} [options.stockQuantity=0] - Current shop quantity.
 * @param {string|number} [options.nextPrice] - Selling price about to be saved.
 * @param {string|number} [options.livePrice] - Selling price remaining stock still uses.
 * @param {string|number} [options.nextCost] - Cost about to be saved.
 * @param {string|number} [options.liveCost] - Cost remaining stock still uses.
 * @param {boolean} [options.includeCost=true] - False when the role cannot see cost.
 * @returns {string} Empty when no price or cost change needs a stock-effect note.
 */
export function productPriceHoldCommitNote({
  isEdit = false,
  hasVariants = false,
  holdOldPrice = true,
  stockQuantity = 0,
  nextPrice,
  livePrice,
  nextCost,
  liveCost,
  includeCost = true,
} = {}) {
  if (!isEdit || hasVariants) return '';
  const priceChanged = moneyAmountChanged(nextPrice, livePrice);
  const costChanged = includeCost && moneyAmountChanged(nextCost, liveCost);
  if (!priceChanged && !costChanged) return '';

  let amounts = 'selling price';
  if (priceChanged && costChanged) amounts = 'selling price and cost';
  else if (costChanged) amounts = 'cost';

  const qty = Math.max(0, Number(stockQuantity) || 0);
  if (qty === 0) {
    return `Quantity is 0, so the new ${amounts} apply immediately.`;
  }
  if (holdOldPrice !== false) {
    return (
      `Pieces already in stock keep the current ${amounts} until they finish. ` +
      'The new amounts apply after that quantity is gone, and to any new quantity added.'
    );
  }
  return (
    `The new ${amounts} apply to every remaining piece at once. ` +
    'Completed sales stay unchanged.'
  );
}

export function compactCommitRows(rows = []) {
  return (Array.isArray(rows) ? rows : []).filter(
    (row) => row && row.label != null && row.value != null && row.value !== '',
  );
}

export function userCommitRows(form = {}, { isEdit = false } = {}) {
  const name = `${form.first_name || ''} ${form.last_name || ''}`.trim();
  return compactCommitRows([
    { label: 'Username', value: form.username || '—', emphasis: true },
    name ? { label: 'Name', value: name } : null,
    form.email ? { label: 'Email', value: form.email } : null,
    { label: 'Role', value: form.role || '—' },
    { label: 'Action', value: isEdit ? 'Update user' : 'Create user' },
  ]);
}

export function assignRoleRows(user = {}, roleLabel = '') {
  return compactCommitRows([
    { label: 'User', value: user.username || '—', emphasis: true },
    { label: 'New role', value: roleLabel || '—', emphasis: true, tone: 'warning' },
  ]);
}

export function invoiceCommitRows(form = {}, { isEdit = false, formatMoney } = {}) {
  const money = typeof formatMoney === 'function' ? formatMoney : String;
  const itemCount = (form.items || []).filter((item) => item?.product_id).length;
  return compactCommitRows([
    { label: 'Customer', value: form.customer_name || 'Walk-in' },
    { label: 'Items', value: String(itemCount) },
    { label: 'Total', value: money(form.total), emphasis: true },
    { label: 'Action', value: isEdit ? 'Update invoice' : 'Create invoice' },
  ]);
}

export function invoiceSendRows(invoice = {}, formatMoney) {
  const money = typeof formatMoney === 'function' ? formatMoney : String;
  return compactCommitRows([
    {
      label: 'Invoice',
      value: invoice.invoice_number || (invoice.id != null ? `#${invoice.id}` : '—'),
      emphasis: true,
    },
    { label: 'Customer', value: invoice.customer_name || '—' },
    invoice.total != null ? { label: 'Total', value: money(invoice.total) } : null,
    { label: 'After confirm', value: 'Sent — receivable recorded' },
  ]);
}

export function settingsCommitRows(dirtyPayload = {}, { hasLogo = false, clearingLogo = false } = {}) {
  if (clearingLogo) {
    return compactCommitRows([
      { label: 'Action', value: 'Remove receipt logo', emphasis: true, tone: 'warning' },
    ]);
  }
  const keys = Object.keys(dirtyPayload || {});
  return compactCommitRows([
    { label: 'Changes', value: keys.length ? keys.join(', ') : 'No field changes', emphasis: true },
    hasLogo ? { label: 'Receipt logo', value: 'New file will be uploaded' } : null,
  ]);
}

export function roleCommitRows(form = {}, { isEdit = false } = {}) {
  return compactCommitRows([
    { label: 'Role', value: form.name || '—', emphasis: true },
    { label: 'Permissions', value: String((form.permission_ids || []).length) },
    { label: 'Action', value: isEdit ? 'Update role' : 'Create role' },
  ]);
}

export function branchCommitRows(form = {}, { isEdit = false } = {}) {
  return compactCommitRows([
    { label: 'Branch', value: form.name || '—', emphasis: true },
    form.branch_code ? { label: 'Code', value: form.branch_code } : null,
    form.city ? { label: 'City', value: form.city } : null,
    { label: 'Action', value: isEdit ? 'Update branch' : 'Create branch' },
  ]);
}

export function employeeCommitRows(form = {}, { isEdit = false } = {}) {
  const name = `${form.first_name || ''} ${form.last_name || ''}`.trim();
  return compactCommitRows([
    { label: 'Employee', value: name || '—', emphasis: true },
    { label: 'Staff code', value: form.employee_id || '—' },
    form.id_number ? { label: 'ID number', value: form.id_number } : null,
    form.email ? { label: 'Personal email', value: form.email } : null,
    { label: 'Position', value: form.position || '—' },
    { label: 'Action', value: isEdit ? 'Update employee' : 'Create employee' },
  ]);
}

export function customerCommitRows(form = {}, { isEdit = false } = {}) {
  const genderLabel =
    form.gender === 'male' ? 'Male' : form.gender === 'female' ? 'Female' : '';
  return compactCommitRows([
    { label: 'Duka', value: form.name || '—', emphasis: true },
    form.owner_name ? { label: "Owner's name", value: form.owner_name } : null,
    genderLabel ? { label: 'Gender', value: genderLabel } : null,
    form.phone ? { label: 'Phone', value: form.phone } : null,
    form.email ? { label: 'Email', value: form.email } : null,
    form.city ? { label: 'City', value: form.city } : null,
    { label: 'Action', value: isEdit ? 'Update duka' : 'Register duka' },
  ]);
}

export function supplierCommitRows(form = {}, { isEdit = false } = {}) {
  return compactCommitRows([
    { label: 'Supplier', value: form.name || '—', emphasis: true },
    form.phone ? { label: 'Phone', value: form.phone } : null,
    { label: 'Action', value: isEdit ? 'Update supplier' : 'Create supplier' },
  ]);
}

/**
 * Summary rows for the product create/update confirm dialog.
 *
 * @param {object} [form] - Product form values.
 * @param {object} [options]
 * @param {boolean} [options.isEdit=false] - True when updating an existing product.
 * @param {boolean} [options.includeCost=true] - False omits cost so hidden-cost roles cannot see it.
 * @returns {Array<{label: string, value: string, emphasis?: boolean}>}
 */
export function productCommitRows(form = {}, { isEdit = false, includeCost = true } = {}) {
  const selling = String(form.selling_price || form.price || '0');
  const cost = !includeCost || form.cost === '' || form.cost == null ? '' : String(form.cost);
  return compactCommitRows([
    { label: 'Product', value: form.name || '—', emphasis: true },
    form.has_variants
      ? { label: 'Type', value: 'With variants' }
      : { label: 'Selling price', value: selling },
    !form.has_variants && form.mrp !== '' && form.mrp != null
      ? { label: 'MRP', value: String(form.mrp) }
      : null,
    form.sku ? { label: 'SKU', value: String(form.sku) } : null,
    form.barcode ? { label: 'Barcode', value: String(form.barcode) } : null,
    cost ? { label: 'Cost', value: cost } : null,
    { label: 'Opening stock', value: String(form.stock_quantity ?? 0) },
    form.unit ? { label: 'Unit', value: String(form.unit) } : null,
    { label: 'Action', value: isEdit ? 'Update product' : 'Create product' },
  ]);
}

export function categoryCommitRows(form = {}, { isSubcategory = false } = {}) {
  return compactCommitRows([
    { label: isSubcategory ? 'Subcategory' : 'Category', value: form.name || '—', emphasis: true },
    form.description ? { label: 'Description', value: form.description } : null,
    { label: 'Action', value: 'Create' },
  ]);
}

export function moduleToggleRows(module = {}, nextEnabled = false) {
  return compactCommitRows([
    {
      label: 'Module',
      value: module.module_name_display || module.module_name || '—',
      emphasis: true,
    },
    {
      label: 'After confirm',
      value: nextEnabled ? 'Enabled' : 'Disabled',
      tone: nextEnabled ? 'success' : 'danger',
    },
  ]);
}

export function attributeDeleteRows(row = {}, kind = 'sizes') {
  return compactCommitRows([
    { label: kind === 'colors' ? 'Color' : 'Size', value: row.name || '—', emphasis: true },
    { label: 'After confirm', value: 'Deleted', tone: 'danger' },
  ]);
}

export function approvalCommitRows(row = {}) {
  return compactCommitRows([
    { label: 'Change', value: row.action_type || 'Pending change', emphasis: true },
    row.reason ? { label: 'Reason', value: row.reason } : null,
    { label: 'Action', value: 'Approve and make live', tone: 'success' },
  ]);
}

export function installCommitRows({ preset = '', includeTestData = false } = {}) {
  return compactCommitRows([
    {
      label: 'Action',
      value: 'Reset database and install',
      emphasis: true,
      tone: 'danger',
    },
    { label: 'Preset', value: preset || '—' },
    { label: 'Test data', value: includeTestData ? 'Included' : 'Not included' },
  ]);
}

export function expenseCategoryCommitRows(form = {}, { isEdit = false } = {}) {
  return compactCommitRows([
    { label: 'Category', value: form.name || '—', emphasis: true },
    form.description ? { label: 'Description', value: form.description } : null,
    {
      label: 'Trading profit',
      value: form.include_in_trading_profit === false ? 'Excluded' : 'Included',
    },
    { label: 'Action', value: isEdit ? 'Update category' : 'Create category' },
  ]);
}

export function attributeSaveRows(form = {}, { kind = 'sizes', isEdit = false } = {}) {
  return compactCommitRows([
    { label: kind === 'colors' ? 'Color' : 'Size', value: form.name || '—', emphasis: true },
    { label: 'Action', value: isEdit ? 'Update' : 'Create' },
  ]);
}

export function presetApplyRows(preset = {}) {
  return compactCommitRows([
    { label: 'Preset', value: preset.label || preset.id || '—', emphasis: true },
    { label: 'After confirm', value: 'Modules will match this preset', tone: 'warning' },
  ]);
}

export function featureToggleRows(feature = {}, nextEnabled = false) {
  return compactCommitRows([
    { label: 'Feature', value: feature.feature_name || '—', emphasis: true },
    {
      label: 'After confirm',
      value: nextEnabled ? 'On' : 'Off',
      tone: nextEnabled ? 'success' : 'danger',
    },
  ]);
}

export function approvalExpenseRows(expense = {}) {
  return compactCommitRows([
    {
      label: 'Expense',
      value: expense.description || expense.expense_number || '—',
      emphasis: true,
    },
    expense.amount != null ? { label: 'Amount', value: String(expense.amount) } : null,
    { label: 'Action', value: 'Approve expense', tone: 'success' },
  ]);
}

export function saleRollbackRows(sale = {}, reason = '') {
  return compactCommitRows([
    { label: 'Sale', value: sale.sale_number || '—', emphasis: true },
    sale.total != null ? { label: 'Amount', value: String(sale.total) } : null,
    { label: 'After confirm', value: 'Queued for admin approval — books reverse when approved', tone: 'danger' },
    reason ? { label: 'Reason', value: reason } : null,
  ]);
}
