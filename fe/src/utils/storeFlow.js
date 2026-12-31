/**
 * Store warehouse UI helpers: views, plain-language labels, and the single
 * next action for a transfer document.
 *
 * Store holds goods. Shop sells goods. A document always has one next step
 * for the person who can do it. Quantity bounds follow the Store API:
 * receive/request 1–1_000_000; counts 0–1_000_000.
 */

export const STORE_QTY_MIN = 1;
export const STORE_QTY_MAX = 1000000;
export const STORE_COUNT_MIN = 0;
export const STORE_COUNT_MAX = 1000000;

export const STORE_SHOP_VIEWS = new Set([
  'requests',
  'send',
  'transit',
  'shop-receive',
  'returns',
]);

export const STORE_VIEWS = new Set([
  'home',
  'stock',
  'receive',
  'requests',
  'send',
  'transit',
  'shop-receive',
  'returns',
  'reports',
]);

const STATUS_LABELS = {
  requested: 'Shop asked for goods',
  draft: 'Ready to count and send',
  store_counted: 'Counted at Store, not sent yet',
  in_transit: 'On the way to the shop',
  shop_counted: 'Shop counted, not confirmed yet',
  return_draft: 'Shop is returning goods',
  shop_counted_out: 'Shop counted the return',
  return_in_transit: 'Return is on the way to Store',
  store_counted_in: 'Store counted the return',
  confirmed: 'Done',
  variance_open: 'Counts do not match',
  closed: 'Done',
};

const KIND_LABELS = {
  request: 'Shop request',
  send: 'Send to shop',
  return: 'Return to Store',
};

const OPEN_STATUSES = new Set([
  'requested',
  'draft',
  'store_counted',
  'in_transit',
  'shop_counted',
  'return_draft',
  'shop_counted_out',
  'return_in_transit',
  'store_counted_in',
  'variance_open',
]);

/**
 * Read the Store screen from a URL search string.
 *
 * ``/store`` with no view is the to-do home. Unknown values fall back to home.
 *
 * @param {string} search - Location search, with or without ``?``.
 * @returns {string} One of {@link STORE_VIEWS}.
 */
export function storeViewFromSearch(search) {
  const raw = String(search || '');
  const query = raw.startsWith('?') ? raw.slice(1) : raw;
  const view = new URLSearchParams(query).get('view') || 'home';
  return STORE_VIEWS.has(view) ? view : 'home';
}

/**
 * Plain-language status for a Store transfer.
 *
 * @param {string} status - Backend status key.
 * @returns {string} Shop-floor label. Unknown keys return the raw key or
 *   ``Waiting`` when blank.
 */
export function storeStatusLabel(status) {
  const key = String(status || '').trim();
  if (!key) return 'Waiting';
  return STATUS_LABELS[key] || key;
}

/**
 * Plain-language kind for a Store transfer.
 *
 * @param {string} kind - ``request``, ``send``, or ``return``.
 * @returns {string} Shop-floor label.
 */
export function storeKindLabel(kind) {
  const key = String(kind || '').trim();
  return KIND_LABELS[key] || key || 'Store document';
}

/**
 * True when a transfer still needs someone to act.
 *
 * @param {object} doc - Transfer payload with ``status``.
 * @returns {boolean}
 */
export function storeDocumentIsOpen(doc) {
  return OPEN_STATUSES.has(String(doc?.status || ''));
}

/**
 * Short product summary for a transfer row.
 *
 * @param {object} doc - Transfer with ``lines``.
 * @returns {string} One product and qty, or ``N products``. Empty lines
 *   return ``No products``.
 */
export function storeLineSummary(doc) {
  const lines = Array.isArray(doc?.lines) ? doc.lines : [];
  if (lines.length === 0) return 'No products';
  if (lines.length === 1) {
    const line = lines[0] || {};
    const name = line.product_name || line.name || 'Product';
    const qty = Number(line.requested_qty || line.store_counted_qty || 0);
    return `${name} × ${qty}`;
  }
  return `${lines.length} products`;
}

/**
 * Clamp a typed quantity into an inclusive integer range.
 *
 * @param {unknown} value - Raw input.
 * @param {number} min - Inclusive minimum.
 * @param {number} max - Inclusive maximum.
 * @returns {number|null} Integer in range, or null when empty/invalid.
 */
export function storeParseQty(value, min, max) {
  if (value === '' || value == null) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const qty = Math.trunc(n);
  if (qty < min || qty > max) return null;
  return qty;
}

/**
 * Default counted quantity for one line at the current step.
 *
 * @param {object} line - Transfer line.
 * @param {string} status - Document status.
 * @returns {number} Non-negative integer.
 */
export function storeDefaultCount(line, status) {
  const requested = Number(line?.requested_qty || 0);
  const storeCounted = Number(line?.store_counted_qty || 0);
  const shopCounted = Number(line?.shop_counted_qty || 0);
  if (status === 'in_transit' || status === 'shop_counted') {
    return shopCounted || storeCounted || requested || 0;
  }
  if (status === 'return_draft' || status === 'shop_counted_out') {
    return shopCounted || requested || 0;
  }
  if (status === 'return_in_transit' || status === 'store_counted_in') {
    return storeCounted || shopCounted || requested || 0;
  }
  return storeCounted || requested || 0;
}

/**
 * One next action for a Store document.
 *
 * ``canAct`` is true only when the signed-in person has the permission for
 * that step. View-only users still see the document.
 *
 * @param {object} doc - Transfer payload.
 * @param {object} access - Permission flags.
 * @param {boolean} [access.canCount] - ``store.count``.
 * @param {boolean} [access.canConfirm] - ``store.confirm``.
 * @param {boolean} [access.canManage] - ``store.manage``.
 * @returns {{
 *   key: string,
 *   label: string,
 *   hint: string,
 *   canAct: boolean,
 *   needsCount: boolean,
 *   needsDamaged: boolean,
 *   open: boolean,
 * }} Next step. ``open`` is false for finished documents.
 */
export function storeNextStep(doc, access = {}) {
  const status = String(doc?.status || '');
  const kind = String(doc?.kind || '');
  const canCount = Boolean(access.canCount);
  const canConfirm = Boolean(access.canConfirm);
  const canManage = Boolean(access.canManage);

  if (['requested', 'draft', 'store_counted'].includes(status) && kind !== 'return') {
    return {
      key: 'send',
      label: 'Count and send to shop',
      hint: 'Count what is leaving Store, then send it. Shop stock does not rise yet.',
      canAct: canCount,
      needsCount: true,
      needsDamaged: false,
      open: true,
    };
  }
  if (['in_transit', 'shop_counted'].includes(status) && kind !== 'return') {
    return {
      key: 'shop-receive',
      label: 'Count and add to shop',
      hint: 'Count what arrived. Only good units go into shop stock.',
      canAct: canConfirm,
      needsCount: true,
      needsDamaged: true,
      open: true,
    };
  }
  if (['return_draft', 'shop_counted_out'].includes(status)) {
    return {
      key: 'return-out',
      label: 'Count and send back to Store',
      hint: 'Count what is leaving the shop. Shop stock drops after this count.',
      canAct: canConfirm,
      needsCount: true,
      needsDamaged: true,
      open: true,
    };
  }
  if (['return_in_transit', 'store_counted_in'].includes(status)) {
    return {
      key: 'return-in',
      label: 'Count and receive into Store',
      hint: 'Count what arrived back at Store. Store stock rises by the good units.',
      canAct: canCount,
      needsCount: true,
      needsDamaged: true,
      open: true,
    };
  }
  if (status === 'variance_open') {
    return {
      key: 'settle',
      label: 'Close the difference',
      hint: 'A manager closes a short, extra, or damaged count. Stock does not change again.',
      canAct: canManage,
      needsCount: false,
      needsDamaged: false,
      open: true,
    };
  }
  return {
    key: 'view',
    label: 'View',
    hint: 'This document is finished.',
    canAct: false,
    needsCount: false,
    needsDamaged: false,
    open: false,
  };
}

/**
 * Open documents this person should see on the Store home to-do list.
 *
 * @param {object[]} transfers - Transfer list from the API.
 * @param {object} access - Same flags as {@link storeNextStep}.
 * @returns {object[]} Open documents, original order preserved.
 */
export function storeTodoDocuments(transfers, access = {}) {
  const rows = Array.isArray(transfers) ? transfers : [];
  return rows.filter((doc) => storeNextStep(doc, access).open);
}

/**
 * Title and one-line description for a Store screen.
 *
 * Unknown or blank views use the home copy. Descriptions stay in shop
 * language and name the one job for that screen.
 *
 * @param {string} view - Store view key from {@link storeViewFromSearch}.
 * @returns {{ title: string, description: string }} Header copy. Title is
 *   never empty.
 */
export function storeViewCopy(view) {
  const key = STORE_VIEWS.has(view) ? view : 'home';
  const copy = {
    home: {
      title: 'Store',
      description: 'Goods wait here until the shop needs them. The till still sells shop stock only.',
    },
    stock: {
      title: 'Store stock',
      description: 'Store is the warehouse. Shop is the selling floor. On the way means counted and sent, not yet confirmed.',
    },
    receive: {
      title: 'Receive goods',
      description: 'Put new goods into Store. Shop stock stays the same.',
    },
    requests: {
      title: 'Ask Store for goods',
      description: 'Shop asks Store to send stock. Store counts and sends next.',
    },
    send: {
      title: 'Send to shop',
      description: 'Choose products, then count what leaves Store. Shop stock rises only after the shop counts.',
    },
    transit: {
      title: 'On the way',
      description: 'These goods left one side and wait for the other side to count them.',
    },
    'shop-receive': {
      title: 'Count goods at shop',
      description: 'Count what arrived. Only good units go into shop stock.',
    },
    returns: {
      title: 'Return to Store',
      description: 'Count what leaves the shop, then Store counts it back in.',
    },
    reports: {
      title: 'Store vs shop',
      description: 'See how much is in Store, on the way, and in the shop.',
    },
  };
  return copy[key];
}

/**
 * Documents that belong on a focused Store task screen.
 *
 * @param {object[]} transfers - Transfer list.
 * @param {string} view - Store view key.
 * @returns {object[]} Filtered documents.
 */
export function storeDocumentsForView(transfers, view) {
  const rows = Array.isArray(transfers) ? transfers : [];
  if (view === 'requests') {
    return rows.filter((doc) => doc.kind === 'request' && storeDocumentIsOpen(doc));
  }
  if (view === 'send') {
    return rows.filter(
      (doc) => doc.kind !== 'return' && ['requested', 'draft', 'store_counted'].includes(doc.status)
    );
  }
  if (view === 'transit') {
    return rows.filter((doc) =>
      ['in_transit', 'return_in_transit', 'shop_counted', 'store_counted_in'].includes(doc.status)
    );
  }
  if (view === 'shop-receive') {
    return rows.filter(
      (doc) => doc.kind !== 'return' && ['in_transit', 'shop_counted'].includes(doc.status)
    );
  }
  if (view === 'returns') {
    return rows.filter((doc) => doc.kind === 'return' && storeDocumentIsOpen(doc));
  }
  return rows.filter((doc) => storeDocumentIsOpen(doc));
}
