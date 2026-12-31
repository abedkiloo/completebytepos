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
 * Confirm copy before a Store save or stock update.
 *
 * Quantity bounds match the Store API: receive/adjust 1–1_000_000, counts
 * 0–1_000_000. Unknown actions use a generic save question. Empty names
 * become ``this product``.
 *
 * @param {string} action - ``receive``, ``adjust``, ``request``, ``send``,
 *   ``return``, ``send-count``, ``shop-receive``, ``return-out``,
 *   ``return-in``, or ``settle``.
 * @param {object} [details] - Copy values.
 * @param {string} [details.name] - Product name for a single-line save.
 * @param {number} [details.quantity] - Units being saved.
 * @param {number} [details.itemCount] - Draft or document lines, 0–200.
 * @param {boolean} [details.opening] - True for a first warehouse count.
 * @returns {{ title: string, message: string, confirmText: string, type: string }}
 *   Dialog copy. ``type`` is ``info`` or ``warning``.
 */
export function storeConfirmCopy(action, details = {}) {
  const name = String(details.name || '').trim() || 'this product';
  const qty = Number(details.quantity);
  const qtyText = Number.isFinite(qty) ? String(Math.trunc(qty)) : '';
  const lineCount = Math.max(0, Number(details.itemCount) || 0);
  const items = lineCount === 1 ? '1 product' : `${lineCount} products`;
  const key = String(action || '');

  if (key === 'receive') {
    const opening = Boolean(details.opening);
    return {
      title: opening ? 'Save this first Store count?' : 'Receive into Store?',
      message: opening
        ? `Are you sure you want to enter ${qtyText} of ${name} as goods already in Store? Shop stock stays the same.`
        : `Are you sure you want to receive ${qtyText} of ${name} into Store? Shop stock stays the same.`,
      confirmText: 'Receive into Store',
      type: 'info',
    };
  }
  if (key === 'adjust') {
    return {
      title: 'Correct this Store count?',
      message: `Are you sure you want to change Store quantity for ${name} by ${qtyText}? Shop stock stays the same.`,
      confirmText: 'Save correction',
      type: 'warning',
    };
  }
  if (key === 'request') {
    return {
      title: 'Send this request to Store?',
      message: `Are you sure you want to ask Store for ${items}? Stock does not move yet.`,
      confirmText: 'Send request to Store',
      type: 'info',
    };
  }
  if (key === 'send') {
    return {
      title: 'Start this send?',
      message: `Are you sure you want to start a send of ${items} to the shop? You will count the goods next.`,
      confirmText: 'Start send',
      type: 'info',
    };
  }
  if (key === 'return') {
    return {
      title: 'Start this return?',
      message: `Are you sure you want to return ${items} to Store? You will count what leaves the shop next.`,
      confirmText: 'Start return',
      type: 'info',
    };
  }
  if (key === 'send-count') {
    return {
      title: 'Count and send to the shop?',
      message: 'Are you sure you want to save this Store count and send the goods? Store stock drops. Shop stock stays until the shop counts.',
      confirmText: 'Count and send to shop',
      type: 'warning',
    };
  }
  if (key === 'shop-receive') {
    return {
      title: 'Add counted goods to the shop?',
      message: 'Are you sure you want to save this shop count? Only good units go into shop stock.',
      confirmText: 'Count and add to shop',
      type: 'warning',
    };
  }
  if (key === 'return-out') {
    return {
      title: 'Send this return to Store?',
      message: 'Are you sure you want to save this shop count and send the goods back? Shop stock drops after this count.',
      confirmText: 'Count and send back to Store',
      type: 'warning',
    };
  }
  if (key === 'return-in') {
    return {
      title: 'Receive this return into Store?',
      message: 'Are you sure you want to save this Store count? Store stock rises by the good units.',
      confirmText: 'Count and receive into Store',
      type: 'warning',
    };
  }
  if (key === 'settle') {
    return {
      title: 'Close this count difference?',
      message: 'Are you sure you want to close this difference? Stock does not change again.',
      confirmText: 'Close the difference',
      type: 'warning',
    };
  }
  return {
    title: 'Save this Store change?',
    message: 'Are you sure you want to save this Store update?',
    confirmText: 'Save',
    type: 'info',
  };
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
 * Filter loaded Store stock rows by name, SKU, size, or colour.
 *
 * Matching is a case-insensitive substring. This keeps typing on the Stock
 * screen from reloading the page. Blank search returns every loaded row.
 *
 * @param {object[]} rows - Stock rows already loaded from the Store API.
 *   Missing or non-array input returns an empty list. Length follows the
 *   loaded page (API page size 1–200).
 * @param {string} search - Typed filter. Null/blank keeps every row. There
 *   is no extra length cap beyond the input string.
 * @returns {object[]} Matching rows. Does not mutate ``rows``.
 */
export function storeFilterStock(rows, search) {
  const list = Array.isArray(rows) ? rows : [];
  const term = String(search || '').trim().toLowerCase();
  if (!term) return list;
  return list.filter((row) => {
    const haystack = [
      row?.name,
      row?.product_name,
      row?.sku,
      row?.size_name,
      row?.color_name,
      row?.variant_label,
    ]
      .map((part) => String(part || '').toLowerCase())
      .join(' ');
    return haystack.includes(term);
  });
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
