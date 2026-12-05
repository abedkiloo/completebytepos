/**
 * Sale-line unit price rules (Retail MRP default, Wholesale floor).
 *
 * Matches backend ``validate_sale_unit_price_override`` + ``default_sale_unit_price``.
 *
 * - Retail = MRP (default charged amount)
 * - Wholesale = catalog selling price (floor; may charge this or higher)
 * - Seller may type any amount ≥ wholesale (below or above retail)
 *
 * `mayEditPricing` is kept for call-site compatibility and ignored for the floor.
 */

export function normalizeMoney(value) {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : NaN;
}

/**
 * First finite money amount from candidates (skips null/undefined/'').
 *
 * Args:
 *   ...candidates: Mixed values coercible with parseFloat. Length 0–32.
 *
 * Returns:
 *   number when a finite value is found; otherwise NaN.
 */
export function firstFiniteMoney(...candidates) {
  for (const value of candidates) {
    if (value === null || value === undefined || value === '') continue;
    const n = typeof value === 'number' ? value : parseFloat(value);
    if (Number.isFinite(n)) return n;
  }
  return NaN;
}

/**
 * Wholesale floor (catalog selling price) for a cart/load line.
 *
 * Prefers stamped ``wholesale_price`` / ``catalog_price``, then
 * ``selling_price``, never the charged ``price`` alone when those exist.
 *
 * Args:
 *   item: Cart/holding/load line object (may be null).
 *
 * Returns:
 *   Finite wholesale floor, or NaN when missing.
 */
export function lineCatalogFloor(item) {
  if (!item || typeof item !== 'object') return NaN;
  return firstFiniteMoney(
    item.wholesale_price,
    item.catalog_price,
    item.selling_price,
    item.price
  );
}

/**
 * Retail (MRP) for a product or cart line.
 *
 * Args:
 *   item: Product or line with optional ``mrp`` / ``retail_price`` /
 *     ``effective_mrp``.
 *
 * Returns:
 *   Finite retail amount, or NaN.
 */
export function lineRetailPrice(item) {
  if (!item || typeof item !== 'object') return NaN;
  return firstFiniteMoney(
    item.retail_price,
    item.mrp,
    item.effective_mrp,
    item.variant?.effective_mrp,
    item.variant?.mrp
  );
}

/**
 * Default charged unit price: Retail (MRP), else wholesale.
 *
 * Args:
 *   item: Product or line.
 *
 * Returns:
 *   Finite default charge, or NaN.
 */
export function defaultSaleUnitPrice(item) {
  const retail = lineRetailPrice(item);
  if (Number.isFinite(retail) && retail > 0) return retail;
  return lineCatalogFloor(item);
}

/**
 * Whether a requested unit price is allowed (≥ wholesale floor).
 */
export function isSaleUnitPriceOverrideAllowed({
  catalogPrice,
  requestedPrice,
  mayEditPricing: _mayEditPricing = false,
}) {
  const catalog = normalizeMoney(catalogPrice);
  const requested = normalizeMoney(requestedPrice);
  if (!Number.isFinite(requested) || requested < 0) return false;
  if (!Number.isFinite(catalog)) return false;
  return requested + 1e-9 >= catalog;
}

export function saleUnitPriceOverrideError({
  catalogPrice,
  requestedPrice,
  mayEditPricing: _mayEditPricing = false,
}) {
  const catalog = normalizeMoney(catalogPrice);
  const requested = normalizeMoney(requestedPrice);
  if (!Number.isFinite(requested) || requested < 0) {
    return 'Enter a valid unit price.';
  }
  if (!Number.isFinite(catalog)) {
    return 'Wholesale (selling) price is missing for this item.';
  }
  if (requested + 1e-9 < catalog) {
    return `Unit price cannot be below wholesale (${catalog}).`;
  }
  return null;
}
