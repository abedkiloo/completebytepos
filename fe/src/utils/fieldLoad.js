/**
 * Field-load screen math. A field-load sale is stock the agent is already
 * carrying. It is not a field order.
 */

/**
 * Units still unaccounted for one product.
 *
 * @param {number} taken Units issued, 1–100000.
 * @param {number} sold Units sold from the load, 0–taken.
 * @param {number|string|null} returned Physical count, or blank before the shop counts.
 * @returns {number|null} `taken - sold - returned`, or null when no count is entered.
 */
export function missingUnits(taken, sold, returned) {
  if (returned === null || returned === undefined || returned === '') return null;
  const back = Number(returned);
  if (!Number.isFinite(back)) return null;
  return Number(taken) - Number(sold) - back;
}

/**
 * Screen status. Shortage is a pending count that does not balance.
 *
 * @param {object} load Load with `status` and `lines`.
 * @returns {string} `open`, `pending_review`, `shortage`, or `accepted`.
 */
export function displayStatus(load) {
  if (!load) return 'open';
  if (load.display_status) return load.display_status;
  if (load.status === 'accepted' || load.status === 'open') return load.status;
  const short = shortageUnits(load.lines || []);
  if (load.status === 'pending_review' && short > 0) return 'shortage';
  return load.status || 'open';
}

/**
 * Positive missing units across a load.
 *
 * @param {Array<object>} lines Load lines. Missing may be null.
 * @returns {number} 0 or more.
 */
export function shortageUnits(lines) {
  return (lines || []).reduce((sum, line) => {
    const missing = Number(line.quantity_missing);
    return sum + (Number.isFinite(missing) && missing > 0 ? missing : 0);
  }, 0);
}

/**
 * Line total for a field-load sale preview (catalog or marked-up unit price).
 *
 * @param {number|string} unitPrice Catalog price, 0 or more.
 * @param {number|string} quantity Whole units, 0–100000.
 * @returns {number} 2 decimal places, or 0 when the inputs are not numbers.
 */
export function saleTotal(unitPrice, quantity) {
  const total = Number(unitPrice) * Number(quantity);
  if (!Number.isFinite(total) || total < 0) return 0;
  return Math.round(total * 100) / 100;
}

/**
 * Preview total for one field-load sale that contains several products.
 *
 * @param {Array<{unitPrice: number|string, quantity: number|string}>|null} rows
 *   At most 40 rows are counted. A blank or zero quantity is left out.
 * @returns {number} Catalog total, 2 decimal places. 0 for an empty list.
 */
export function saleBasketTotal(rows) {
  if (!Array.isArray(rows)) return 0;
  return rows.slice(0, 40).reduce((sum, row) => {
    const qty = Number(row?.quantity);
    if (!Number.isFinite(qty) || qty <= 0) return sum;
    return Math.round((sum + saleTotal(row.unitPrice, qty)) * 100) / 100;
  }, 0);
}

/**
 * Whether one load belongs on the selected tab.
 *
 * `awaiting` is the approval queue: a written load, a return count, or a
 * load sent back. Shortage stays on its own tab.
 *
 * @param {object|null} load Serialized load. Null matches nothing.
 * @param {string} filter `all`, `open`, `awaiting`, `shortage`, or `accepted`.
 * @returns {boolean} True when the load should appear on that tab.
 */
export function loadMatchesFilter(load, filter) {
  if (!load) return false;
  if (!filter || filter === 'all') return true;
  const status = displayStatus(load);
  if (filter === 'awaiting') {
    return status === 'awaiting_issue' || status === 'pending_review' || status === 'issue_rejected';
  }
  return status === filter;
}

/**
 * Counts for the operations tiles, from the loads this user can see.
 *
 * @param {Array<object>} loads At most 100 serialized loads.
 * @returns {{active: number, awaitingApproval: number, shortage: number, accepted: number}}
 */
export function loadBuckets(loads) {
  const buckets = { active: 0, awaitingApproval: 0, shortage: 0, accepted: 0 };
  (loads || []).forEach((load) => {
    const status = displayStatus(load);
    if (status === 'open') buckets.active += 1;
    else if (status === 'shortage') buckets.shortage += 1;
    else if (status === 'pending_review' || status === 'awaiting_issue' || status === 'issue_rejected') {
      buckets.awaitingApproval += 1;
    }
    else if (status === 'accepted') buckets.accepted += 1;
  });
  return buckets;
}

/**
 * Staff label for a display status.
 *
 * @param {string} status `open`, `pending_review`, `shortage`, or `accepted`.
 * @param {object} [opts]
 * @param {number} [opts.shortageUnits] Positive missing units for `shortage`.
 * @returns {string} Short label.
 */
export function statusLabel(status, opts = {}) {
  if (status === 'open') return 'In the field';
  if (status === 'shortage') {
    const n = Number(opts.shortageUnits);
    if (Number.isFinite(n) && n > 0) return `Short by ${n}`;
    return 'Shortage';
  }
  if (status === 'accepted') return 'Closed, all counted';
  if (status === 'pending_review') return 'Return to check';
  if (status === 'awaiting_issue') return 'Waiting for count';
  if (status === 'issue_rejected') return 'Sent back';
  return 'Open';
}

/**
 * Carrying summary for a list/table row.
 *
 * @param {Array<object>|null|undefined} lines Load lines (0–100).
 * @returns {string} `1 product` or `N products`.
 */
export function fieldLoadCarryingLabel(lines) {
  const n = fieldLoadItemCount(lines);
  return n === 1 ? '1 product' : `${n} products`;
}

/**
 * Next-step cue for the loads table.
 *
 * @param {string} status Display status from {@link displayStatus}.
 * @returns {string} Short verb (1–20 chars).
 */
export function fieldLoadNextStepLabel(status) {
  if (status === 'awaiting_issue') return 'Count stock';
  if (status === 'pending_review' || status === 'shortage') return 'Check return';
  if (status === 'open') return 'Open load';
  if (status === 'issue_rejected') return 'Correct load';
  if (status === 'accepted') return 'None';
  return 'Open';
}

/**
 * “Since” column for a load row.
 *
 * Prefers `issued_at`, then falls back to empty. Same calendar day shows
 * `Today HH:mm`; older days use a short date.
 *
 * @param {object|null|undefined} load Serialized load.
 * @param {Date} [now] Clock for “Today” (defaults to local now).
 * @returns {string} Display string, or empty when no timestamp.
 */
export function fieldLoadSinceLabel(load, now = new Date()) {
  const raw = load?.issued_at || load?.returned_at || '';
  if (!raw) return '';
  const when = new Date(raw);
  if (Number.isNaN(when.getTime())) return '';
  const sameDay = when.toDateString() === now.toDateString();
  if (sameDay) {
    const hours = String(when.getHours()).padStart(2, '0');
    const minutes = String(when.getMinutes()).padStart(2, '0');
    return `Today ${hours}:${minutes}`;
  }
  return when.toLocaleDateString('en-KE', {
    day: 'numeric',
    month: 'short',
  });
}

/**
 * How many completed sales are on this load.
 *
 * @param {object|null|undefined} load Serialized load with optional `sales`
 *   and `units_sold`.
 * @returns {number} 0 or more. Prefers `sales.length`, else units sold.
 */
export function fieldLoadSaleCount(load) {
  if (!load) return 0;
  if (Array.isArray(load.sales)) return load.sales.length;
  const sold = Number(load.units_sold);
  return Number.isFinite(sold) && sold > 0 ? 1 : 0;
}

/**
 * Whether this load has recorded any field-load sales yet.
 *
 * @param {object|null|undefined} load Serialized load.
 * @returns {boolean} True when at least one sale exists or units were sold.
 */
export function fieldLoadHasSales(load) {
  if (!load) return false;
  if (fieldLoadSaleCount(load) > 0) return true;
  const sold = Number(load.units_sold);
  if (Number.isFinite(sold) && sold > 0) return true;
  const lines = Array.isArray(load.lines) ? load.lines : [];
  return lines.some((line) => Number(line?.quantity_sold) > 0);
}

/**
 * Short empty-state line when a load has no sales.
 *
 * @param {object|null|undefined} load Serialized load.
 * @returns {string} Empty when there are sales. Otherwise a clear sentence.
 */
export function fieldLoadNoSalesLabel(load) {
  if (fieldLoadHasSales(load)) return '';
  if (load?.status === 'open') return 'No sales yet on this load.';
  return 'No sales on this load.';
}

/**
 * Stable draft-line key for product + optional variant.
 *
 * @param {number|string} productId Product id (positive).
 * @param {number|string|null|undefined} variantId Variant id when set; blank means base product.
 * @returns {string} Key of the form `productId:variantId` or `productId:base` (max ~40 chars).
 */
export function draftLineKey(productId, variantId) {
  return `${productId}:${variantId != null && variantId !== '' ? variantId : 'base'}`;
}

/**
 * Display name for a load draft line, including variant when present.
 *
 * @param {string} productName Parent product name (1–200 chars).
 * @param {string} [variantLabel] Size/color label (0–80 chars).
 * @returns {string} `Product · Variant` when labeled, otherwise the product name (fallback `Product`).
 */
export function draftLineName(productName, variantLabel) {
  const base = String(productName || 'Product').trim() || 'Product';
  const variant = String(variantLabel || '').trim();
  return variant ? `${base} · ${variant}` : base;
}

/**
 * How many product lines are on a draft or issued load.
 *
 * @param {Array<object>|null|undefined} lines Draft or API lines (0–100).
 * @returns {number} 0 or more.
 */
export function fieldLoadItemCount(lines) {
  return Array.isArray(lines) ? lines.length : 0;
}

/**
 * Whether any return count differs from taken − sold.
 *
 * @param {Array<object>} lines Load lines with `quantity_taken` / `quantity_sold`.
 * @param {Object<string|number, string|number>} returnsMap Line id → returned qty.
 * @returns {boolean} True when at least one line does not add up.
 */
export function returnCountHasMismatch(lines, returnsMap) {
  const map = returnsMap || {};
  return (lines || []).some((line) => {
    const missing = missingUnits(line.quantity_taken, line.quantity_sold, map[line.id]);
    return missing != null && missing !== 0;
  });
}

/**
 * Confirm copy before saving / sending a new field load.
 *
 * @param {number} itemCount Product lines on the draft (0–100).
 * @returns {{title: string, message: string, confirmText: string, type: string}}
 */
export function confirmSaveFieldLoad(itemCount) {
  const n = Math.max(0, Number(itemCount) || 0);
  const items = n === 1 ? '1 item' : `${n} items`;
  return {
    title: 'Save this field load?',
    message: `Are you sure you want to save the field load with ${items}?`,
    confirmText: 'Save field load',
    type: 'info',
  };
}

/**
 * Confirm copy before a manager approves issue quantities.
 *
 * @param {number} itemCount Product lines (0–100).
 * @param {number} [unitCount] Total units asked (0–100000). Optional.
 * @returns {{title: string, message: string, confirmText: string, type: string}}
 */
export function confirmApproveIssue(itemCount, unitCount) {
  const items = Number(itemCount) === 1 ? '1 item' : `${Number(itemCount) || 0} items`;
  const units = Number.isFinite(Number(unitCount)) && Number(unitCount) > 0
    ? ` (${Number(unitCount)} units)`
    : '';
  return {
    title: 'Approve these units?',
    message: `Are you sure you want to approve these units for ${items}${units}? Shop stock will leave for this load.`,
    confirmText: 'Approve quantities',
    type: 'info',
  };
}

/**
 * Confirm copy before submitting a physical return count.
 *
 * @param {number} itemCount Lines being counted (0–100).
 * @param {boolean} hasMismatch True when any line does not add up.
 * @returns {{title: string, message: string, confirmText: string, type: string}}
 */
export function confirmSubmitReturn(itemCount, hasMismatch) {
  const items = Number(itemCount) === 1 ? '1 item' : `${Number(itemCount) || 0} items`;
  if (hasMismatch) {
    return {
      title: 'Return counts do not match',
      message:
        'Are you sure you want to send this field load return? Some counts are not matching with units returned (taken − sold).',
      confirmText: 'Send return anyway',
      type: 'warning',
    };
  }
  return {
    title: 'Send return to manager?',
    message: `Are you sure you want to send the return count for ${items}?`,
    confirmText: 'Send return',
    type: 'info',
  };
}

/**
 * Confirm copy before a manager accepts a return / closes the load.
 *
 * @param {number} itemCount Lines on the load (0–100).
 * @param {boolean} hasMismatchOrShortage True when shortage or count mismatch.
 * @returns {{title: string, message: string, confirmText: string, type: string}}
 */
export function confirmAcceptReturn(itemCount, hasMismatchOrShortage) {
  const items = Number(itemCount) === 1 ? '1 item' : `${Number(itemCount) || 0} items`;
  if (hasMismatchOrShortage) {
    return {
      title: 'Approve mismatched return?',
      message:
        'Are you sure you want to approve this field load which are not matching with unit returned? Missing units will be recorded against the load.',
      confirmText: 'Approve anyway',
      type: 'warning',
    };
  }
  return {
    title: 'Approve this return?',
    message: `Are you sure you want to approve these units and close the field load (${items})? Counted items go back to shop stock.`,
    confirmText: 'Approve reconciliation',
    type: 'info',
  };
}
