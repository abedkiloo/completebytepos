/**
 * Shop catalog helpers for Store pickers.
 *
 * Store does not keep dummy or warehouse-only products. Every picker line
 * comes from the shop Product / ProductVariant catalog, including names and
 * size/colour variants.
 */

/**
 * Stable picker key for one shop catalog line.
 *
 * @param {number|string} productId - Shop product id, integer ≥ 1.
 * @param {number|string|null|undefined} variantId - Variant id, or empty when
 *   the product has no sizes.
 * @returns {string} ``productId`` or ``productId:variantId``.
 */
export function storeCatalogKey(productId, variantId) {
  if (variantId) return `${productId}:${variantId}`;
  return String(productId || '');
}

/**
 * Parse a Store picker key back into product and variant ids.
 *
 * @param {string} key - Value from {@link storeCatalogKey}. Empty is allowed.
 * @returns {{ product_id: number|null, variant_id: number|null }} Ids, or nulls
 *   when the key is blank or not numeric.
 */
export function parseStoreCatalogKey(key) {
  const raw = String(key || '').trim();
  if (!raw) return { product_id: null, variant_id: null };
  const [productPart, variantPart] = raw.split(':');
  const productId = Number(productPart);
  const variantId = variantPart ? Number(variantPart) : null;
  return {
    product_id: Number.isFinite(productId) && productId > 0 ? productId : null,
    variant_id: Number.isFinite(variantId) && variantId > 0 ? variantId : null,
  };
}

/**
 * Label for one shop catalog line in a Store picker.
 *
 * @param {object} row - Catalog or stock row with ``name`` and optional
 *   ``variant_label`` / ``sku``.
 * @returns {string} Display name. Empty string when ``row`` is missing.
 */
export function storeCatalogLabel(row) {
  if (!row) return '';
  if (row.name) return row.name;
  if (row.product_name && row.variant_label) {
    return `${row.product_name} (${row.variant_label})`;
  }
  return row.product_name || row.sku || '';
}

/**
 * Build receive/adjust/request payload ids from a picker key.
 *
 * @param {string} key - Selected catalog key.
 * @returns {{ product_id: number, variant_id?: number }} Payload fragment.
 *   ``variant_id`` is omitted when the product has no sizes.
 */
export function storeCatalogPayload(key) {
  const parsed = parseStoreCatalogKey(key);
  const payload = { product_id: parsed.product_id };
  if (parsed.variant_id) payload.variant_id = parsed.variant_id;
  return payload;
}
