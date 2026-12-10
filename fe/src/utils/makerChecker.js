/**
 * Maker-checker UX helpers (align with be/approvals).
 */

import { hasPermission, getPersonaFromStorage, PERSONA } from './roleAccess';

export const STOCK_REASON_MIN_LENGTH = 5;

export const PENDING_APPROVALS_NAV = 'Reports → Pending approvals';

export const PENDING_APPROVAL_MESSAGE =
  'Submitted for approval — the change is not active yet. A manager will review it shortly.';

const REASON_CONTEXT_COPY = {
  default: {
    label: 'Reason for this change',
    placeholder: 'e.g. Supplier price list update, cycle count correction',
    summary:
      'This change will be sent to a manager for approval and will not take effect until it is approved.',
  },
  role_permissions: {
    label: 'Reason for permission changes',
    placeholder: 'e.g. Sales team needs invoice access for credit customers',
    summary:
      'These permission updates require manager approval. Users will not receive the new access until the change is approved.',
  },
  catalog: {
    label: 'Reason for this catalog change',
    placeholder: 'e.g. New supplier price list, seasonal deactivation',
    summary:
      'This catalog change will be submitted for approval and will not appear in POS or reports until it is approved.',
  },
  stock: {
    label: 'Reason for this stock change',
    placeholder: 'e.g. Count, damaged (min 5 characters)',
    summary:
      'This stock change will be submitted for approval. Stock quantities stay unchanged until a manager approves it. A short reason of at least 5 characters is enough.',
  },
  settings: {
    label: 'Reason for this settings change',
    placeholder: 'e.g. Enable M-Pesa at checkout for month-end promotion',
    summary:
      'This settings change will be submitted for approval and will not apply to the store until it is approved.',
  },
  financial: {
    label: 'Reason for this entry',
    placeholder: 'e.g. Monthly rent payment, supplier invoice #1042',
    summary:
      'This entry will be submitted for approval and will not affect accounts until a manager approves it.',
  },
  sale_refund: {
    label: 'Reason for void / refund',
    placeholder: 'Why is this sale being voided or refunded?',
    summary:
      'Use Void / refund for a customer return. Needs the Void/refund permission. Unvoid (separate permission) restores stock and customer debt for a mistaken void.',
  },
  sale_rollback: {
    label: 'Reason for sale rollback',
    placeholder: 'e.g. Wrong customer, duplicate checkout, cashier error',
    summary:
      'Use Roll back only when this sale should never have been recorded (duplicate till, wrong customer). Needs the Roll back permission. Restore a mistaken rollback with Unvoid if that permission is granted.',
  },
  sale_backfill: {
    label: 'Reason for late entry',
    placeholder: 'Why is this sale being entered now? (e.g. busy day, paper receipt only)',
    summary:
      'This past sale will be submitted for manager approval. Stock and accounts stay unchanged until it is approved.',
  },
  sale_complete: {
    label: 'Reason for completing this sale',
    placeholder: 'Approve this recorded sale so stock and books can post',
    summary:
      'The salesperson already recorded payment and any remaining debt. After you approve, stock, books, and the receipt go live.',
  },
};

/** True when the signed-in user can open the pending-approvals queue. */
export function userMayReviewPendingApprovals(permissions = getPermissionsFromStorage()) {
  const persona = getPersonaFromStorage();
  if (persona === PERSONA.SUPER_ADMIN || persona === PERSONA.MANAGER) {
    return true;
  }
  if (hasPermission(permissions, 'settings', 'approve')) {
    return true;
  }
  const approveModules = [
    'products',
    'categories',
    'inventory',
    'invoicing',
    'roles',
    'settings',
    'sales',
    'debt_management',
  ];
  return approveModules.some((module) => hasPermission(permissions, module, 'approve'));
}

/**
 * Friendly copy for maker-checker reason fields and prompts.
 * @param {'default'|'role_permissions'|'catalog'|'stock'|'settings'|'financial'} context
 */
const ADMIN_ONLY_REASON_CONTEXTS = new Set(['sale_refund', 'sale_rollback']);

export function makerCheckerReasonCopy(
  context = 'default',
  permissions = getPermissionsFromStorage()
) {
  const base = REASON_CONTEXT_COPY[context] || REASON_CONTEXT_COPY.default;
  const adminOnly = ADMIN_ONLY_REASON_CONTEXTS.has(context);
  let approverHint = null;
  if (adminOnly) {
    approverHint =
      'An Admin or Super Admin must approve this under Reports → Pending approvals before stock and books change.';
  } else if (userMayReviewPendingApprovals(permissions)) {
    approverHint = `You can review and approve this request under ${PENDING_APPROVALS_NAV} in the sidebar.`;
  }
  return {
    label: base.label,
    placeholder: base.placeholder,
    summary: base.summary,
    approverHint,
    approvalTitle: adminOnly ? 'Admin approval required.' : 'Manager approval required.',
  };
}

/** Toast after HTTP 202 — includes approve path when the user is a checker. */
export function pendingApprovalToastMessage(permissions = getPermissionsFromStorage()) {
  if (userMayReviewPendingApprovals(permissions)) {
    return `Submitted for approval — not active yet. Open ${PENDING_APPROVALS_NAV} to approve it.`;
  }
  return PENDING_APPROVAL_MESSAGE;
}

/** Toast after void/rollback is queued — managers cannot self-approve these. */
export function saleCancellationPendingToastMessage() {
  return `${PENDING_APPROVAL_MESSAGE} An Admin or Super Admin must approve it under ${PENDING_APPROVALS_NAV}.`;
}

/** Text for window.prompt when a reason is required (module settings toggles). */
export function makerCheckerPromptMessage(
  context = 'default',
  permissions = getPermissionsFromStorage()
) {
  const copy = makerCheckerReasonCopy(context, permissions);
  const lines = [copy.summary];
  if (copy.approverHint) {
    lines.push('', copy.approverHint);
  }
  lines.push('', 'Enter your reason:');
  return lines.join('\n');
}

/** Align with be/approvals.registry.PRODUCT_SENSITIVE_FIELDS (minus track_stock). */
const SENSITIVE_PRODUCT_KEYS = new Set([
  'price',
  'selling_price',
  'mrp',
  'cost',
  'stock_quantity',
  'is_active',
  'unit',
  'tax_rate',
]);

export function isMakerCheckerEnabled(settings) {
  return Boolean(settings?.maker_checker_enabled);
}

/** Optional P3: post-completion sale metadata edits (off by default). */
export function isSalesMakerCheckerActive(settings) {
  return isMakerCheckerEnabled(settings) && Boolean(settings?.maker_checker_sales_controls);
}

export function completedSaleDirectEditBlocked(settings) {
  return !isSalesMakerCheckerActive(settings);
}

export function isPendingApprovalResponse(status) {
  return status === 202;
}

/** True when a module-settings PATCH was applied immediately (not queued for approval). */
export function isAppliedModuleSettingsResponse(status) {
  return status >= 200 && status < 300 && status !== 202;
}

export function extractPendingChange(responseData) {
  if (!responseData) return null;
  return responseData.pending_change || responseData.pending_changes?.[0] || null;
}

const SENSITIVE_VARIANT_KEYS = new Set([
  'price',
  'selling_price',
  'mrp',
  'cost',
  'stock_quantity',
  'is_active',
]);

export function isUnsetFinancialValue(val) {
  if (val == null || val === '') return true;
  const n = parseFloat(val);
  return Number.isFinite(n) && n === 0;
}

function parseSensitiveNumber(val) {
  if (val == null || val === '') return null;
  const n = parseFloat(val);
  return Number.isFinite(n) ? n : null;
}

function sensitiveNumericValuesEqual(prev, next) {
  if (isUnsetFinancialValue(prev) && isUnsetFinancialValue(next)) return true;
  const a = parseSensitiveNumber(prev);
  const b = parseSensitiveNumber(next);
  if (a != null && b != null) return a === b;
  return String(prev ?? '') === String(next ?? '');
}

/** True when setting a first non-zero price/stock value (not changing an existing one). */
function isInitialSensitiveSet(key, prev, next) {
  if (key === 'is_active') return false;
  const numericKeys = [
    'price',
    'selling_price',
    'mrp',
    'cost',
    'stock_quantity',
  ];
  if (!numericKeys.includes(key)) return false;
  return isUnsetFinancialValue(prev) && !isUnsetFinancialValue(next);
}

function sensitiveFieldNeedsReason(key, prev, next) {
  if (key === 'is_active') {
    return Boolean(prev) !== Boolean(next);
  }
  if (isInitialSensitiveSet(key, prev, next)) {
    return false;
  }
  const numericKeys = [
    'price',
    'selling_price',
    'mrp',
    'cost',
    'stock_quantity',
  ];
  if (numericKeys.includes(key)) {
    return !sensitiveNumericValuesEqual(prev, next);
  }
  return String(next ?? '') !== String(prev ?? '');
}

/** Extract maker-checker reason error from an API error body. */
export function extractApiReasonError(data) {
  if (!data || typeof data !== 'object') return '';
  const reason = data.reason;
  if (Array.isArray(reason)) return reason[0] || '';
  if (typeof reason === 'string') return reason;
  return '';
}

/** Empty or shorter than 5 characters is rejected; 5+ is allowed. */
export function stockReasonValidationMessage(reason) {
  const text = String(reason || '').trim();
  if (!text) return 'A reason is required for stock changes.';
  if (text.length < STOCK_REASON_MIN_LENGTH) {
    return `Enter a reason of at least ${STOCK_REASON_MIN_LENGTH} characters.`;
  }
  return '';
}

export function variantEditNeedsReason(formData, variant) {
  if (!formData || variant == null) return false;
  for (const key of SENSITIVE_VARIANT_KEYS) {
    if (!(key in formData)) continue;
    const next = formData[key];
    const prev =
      key === 'selling_price'
        ? variant.price ?? variant.selling_price
        : variant[key];
    if (sensitiveFieldNeedsReason(key, prev, next)) return true;
  }
  return false;
}

export function categoryEditNeedsReason(formData, category) {
  if (!category || !formData) return false;
  if ('is_active' in formData && formData.is_active === false && category.is_active !== false) {
    return true;
  }
  return false;
}

export function categoryDeactivateNeedsReason(category) {
  return Boolean(category?.is_active);
}

const STORE_SETTINGS_IMMEDIATE_KEYS = [
  'maker_checker_enabled',
  'maker_checker_sales_controls',
  'emergency_stock_mode',
  'backfill_max_days',
  'backfill_maker_checker_enabled',
];

const STORE_SETTINGS_PATCH_KEYS = [
  ...STORE_SETTINGS_IMMEDIATE_KEYS,
  'store_name',
  'enabled_payment_methods',
  'receipt_footer_text',
  'receipt_header_text',
  'allow_sales_add_products',
  'sales_catalog_skip_pricing',
  'hide_entity_status_toggles',
  'receipt_show_logo',
  'receipt_show_sku',
  'receipt_auto_print',
];

export function storeSettingsValuesEqual(key, next, prev) {
  if (key === 'enabled_payment_methods') {
    return JSON.stringify(next || []) === JSON.stringify(prev || []);
  }
  if (key === 'backfill_max_days') {
    return Number(next ?? 0) === Number(prev ?? 0);
  }
  if (typeof next === 'boolean' || typeof prev === 'boolean') {
    return Boolean(next) === Boolean(prev);
  }
  return String(next ?? '') === String(prev ?? '');
}

export function normalizeStoreSettingValue(key, value) {
  if (key === 'backfill_max_days') {
    const parsed = parseInt(value, 10);
    return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
  }
  if (key === 'enabled_payment_methods') {
    return Array.isArray(value) ? value : [];
  }
  if (key === 'store_name') {
    return String(value ?? '').trim();
  }
  return value;
}

/** Only the fields the operator actually changed — other keys stay off the PATCH. */
export function buildStoreSettingsUpdatePayload(form, baseline) {
  if (!form) return {};
  const payload = {};
  STORE_SETTINGS_PATCH_KEYS.forEach((key) => {
    const next = normalizeStoreSettingValue(key, form[key]);
    const prev = normalizeStoreSettingValue(key, baseline?.[key]);
    if (!storeSettingsValuesEqual(key, next, prev)) {
      payload[key] = next;
    }
  });
  return payload;
}

export function storeSettingsEditNeedsReason(form, baseline) {
  const payload = buildStoreSettingsUpdatePayload(form, baseline);
  return Object.keys(payload).some((key) => !STORE_SETTINGS_IMMEDIATE_KEYS.includes(key));
}

export function moduleSettingsPatchNeedsReason(values, baselineSettings = {}) {
  if (!values || typeof values !== 'object') return false;
  return Object.keys(values).some(
    (key) => String(values[key]) !== String(baselineSettings[key] ?? '')
  );
}

export function rolePermissionsChanged(nextIds, role) {
  const prev = (role?.permissions || []).map((p) => p.id).sort((a, b) => a - b);
  const next = [...(nextIds || [])].map(Number).sort((a, b) => a - b);
  return JSON.stringify(prev) !== JSON.stringify(next);
}

/** Sensitive keys the current user may edit (mirrors catalog field access). */
export function productEditableSensitiveKeys(fieldAccess, variantProduct = false) {
  // Unit lives on the product row for both simple and variant products.
  const keys = ['unit'];
  if (variantProduct) {
    // Price/cost/stock are edited per variant; tax + status stay on the product.
    if (!fieldAccess || fieldAccess.pricing) {
      keys.push('tax_rate');
    }
    if (!fieldAccess || fieldAccess.pricing || fieldAccess.stock) {
      keys.push('is_active');
    }
    return keys;
  }
  if (!fieldAccess) {
    return [...SENSITIVE_PRODUCT_KEYS];
  }
  if (fieldAccess.pricing) {
    keys.push('selling_price', 'mrp', 'tax_rate');
  }
  if (fieldAccess.cost) keys.push('cost');
  if (fieldAccess.stock) keys.push('stock_quantity');
  if (fieldAccess.pricing || fieldAccess.stock) keys.push('is_active');
  return keys;
}

export function proposedPendingCost(pendingApproval) {
  const raw = pendingApproval?.proposed_values?.cost;
  if (raw == null || raw === '') return null;
  const n = parseFloat(raw);
  return Number.isFinite(n) ? n : null;
}

export function productEditNeedsReason(
  formData,
  product,
  { financialFieldsLocked = false, variantProduct = false, fieldAccess = null } = {},
) {
  if (financialFieldsLocked) return false;
  if (!formData) return false;
  // First-time create: setting opening price/stock is not a "change".
  if (product == null) return false;
  const keysToCheck = productEditableSensitiveKeys(fieldAccess, variantProduct);
  for (const key of keysToCheck) {
    if (!(key in formData)) continue;
    const next = formData[key];
    const prev =
      key === 'selling_price'
        ? product.price ?? product.selling_price
        : product[key];
    if (sensitiveFieldNeedsReason(key, prev, next)) return true;
  }
  return false;
}

/** True when proposed price moves more than 50% from the approved price. */
export function priceChangeExceedsFiftyPercent(row) {
  if (!row || row.action_type !== 'product_price') return false;
  const orig = parseFloat(row.original_values?.price);
  const proposed = parseFloat(row.proposed_values?.price);
  if (!Number.isFinite(orig) || !Number.isFinite(proposed) || orig <= 0) {
    return false;
  }
  return Math.abs(proposed - orig) / orig > 0.5;
}

export function needsExtremePriceConfirm(row) {
  return priceChangeExceedsFiftyPercent(row);
}

export function pendingApprovalLabels(pendingApproval) {
  if (!pendingApproval || typeof pendingApproval !== 'object') return [];
  const labels = [];
  if (pendingApproval.pending_price) labels.push('Price');
  if (pendingApproval.pending_stock) labels.push('Stock');
  if (pendingApproval.pending_deactivation) labels.push('Deactivation');
  if (pendingApproval.pending_delete) labels.push('Delete');
  return labels;
}

export function formatPendingApprovalHint(pendingApproval) {
  const parts = pendingApprovalLabels(pendingApproval);
  if (!parts.length) return PENDING_APPROVAL_MESSAGE;
  return `${PENDING_APPROVAL_MESSAGE} (${parts.join(', ')})`;
}

/** Records with own pending/approve status (expense, income, money transfer). */
export function financialRecordNeedsReason() {
  return true;
}

const FINALIZED_FINANCIAL_STATUSES = ['approved', 'completed', 'paid'];

/** Mirrors the server: voided rows never change; finalized rows are locked under maker-checker. */
export function financialRecordEditable(record, settings, { allowFinalized = false } = {}) {
  const status = record?.status;
  if (status === 'voided') return false;
  if (allowFinalized) return true;
  if (isMakerCheckerEnabled(settings) && FINALIZED_FINANCIAL_STATUSES.includes(status)) {
    return false;
  }
  return true;
}

/**
 * Expense edit: mirrors BE ``CanUpdateExpense``.
 *
 * - ``expenses.update`` may correct any non-voided row (including posted).
 * - ``expenses.create`` owners may edit their own ``pending`` / ``rejected`` rows.
 * - ``expenses.claim`` owners may edit their own pending/rejected claims.
 */
export function canEditExpense(
  record,
  settings,
  permissions = getPermissionsFromStorage(),
  currentUserId = getCurrentUserId(),
) {
  if (!record || record.status === 'voided') return false;
  if (hasPermission(permissions, 'expenses', 'update')) {
    return financialRecordEditable(record, settings, { allowFinalized: true });
  }
  if (!['pending', 'rejected'].includes(record.status)) return false;
  if (!financialRecordEditable(record, settings)) return false;
  if (currentUserId == null || record.created_by == null) return false;
  if (Number(record.created_by) !== Number(currentUserId)) return false;
  if (hasPermission(permissions, 'expenses', 'create')) return true;
  return Boolean(record.is_claim) && hasPermission(permissions, 'expenses', 'claim');
}

export function getPermissionsFromStorage() {
  try {
    const raw = localStorage.getItem('permissions');
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function userMayApproveModule(module, permissions = getPermissionsFromStorage()) {
  return hasPermission(permissions, module, 'approve');
}

export function getCurrentUserId() {
  try {
    const user = JSON.parse(localStorage.getItem('user') || '{}');
    if (user?.id != null) return Number(user.id);
    const profile = JSON.parse(localStorage.getItem('profile') || '{}');
    if (profile?.user != null) return Number(profile.user);
    if (profile?.user_id != null) return Number(profile.user_id);
    return null;
  } catch {
    return null;
  }
}

const ADMIN_CUSTOM_ROLE_NAMES = new Set(['Admin', 'Administrator', 'Super Admin']);

export function isCurrentUserAdmin() {
  try {
    const user = JSON.parse(localStorage.getItem('user') || '{}');
    const profile = JSON.parse(localStorage.getItem('profile') || '{}');
    const role = profile?.role;
    const customName = String(profile?.custom_role?.name || '').trim();
    return (
      Boolean(user?.is_superuser) ||
      Boolean(profile?.is_super_admin) ||
      Boolean(profile?.is_admin) ||
      role === 'admin' ||
      role === 'super_admin' ||
      ADMIN_CUSTOM_ROLE_NAMES.has(customName)
    );
  } catch {
    return false;
  }
}

/** Expenses are approved or returned by an admin only (server enforces the same). */
const ADMIN_ONLY_APPROVAL_MODULES = ['expenses'];

/**
 * @param {'expenses'|'income'|'money_transfer'} module
 */
export function canApproveFinancialRecord(
  record,
  settings,
  currentUserId = getCurrentUserId(),
  module = 'expenses',
  permissions = getPermissionsFromStorage(),
) {
  if (ADMIN_ONLY_APPROVAL_MODULES.includes(module)) {
    return isCurrentUserAdmin();
  }
  if (!userMayApproveModule(module, permissions)) {
    return false;
  }
  if (!isMakerCheckerEnabled(settings)) {
    return true;
  }
  const makerId = record?.created_by;
  if (makerId == null || currentUserId == null) {
    return true;
  }
  if (Number(makerId) === Number(currentUserId)) {
    return isCurrentUserAdmin();
  }
  return true;
}

export function financialSubmitSuccessMessage(settings) {
  return isMakerCheckerEnabled(settings)
    ? 'Submitted for approval — a checker must approve before it takes effect.'
    : null;
}

export function handleWriteResponse(response, { onApplied, onPending } = {}) {
  if (isPendingApprovalResponse(response?.status)) {
    const pending = extractPendingChange(response?.data);
    onPending?.(pending, response.data);
    return 'pending';
  }
  onApplied?.(response?.data);
  return 'applied';
}
