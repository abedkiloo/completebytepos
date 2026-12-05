import { getSellableStock } from './productStock';
import { isProductVariantsEnabled } from './moduleFeatures';
import { variantDisplayLabel } from './variantCombinations';

/** Normalize FK ids from API (number, string, or nested object). */
export function normalizeFkId(value) {
  if (value == null) return null;
  if (typeof value === 'object' && value.id != null) return Number(value.id);
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function variantMatchesSize(variant, sizeId) {
  const target = normalizeFkId(sizeId);
  if (target == null) return false;
  return (
    normalizeFkId(variant.size) === target ||
    normalizeFkId(variant.size_id) === target
  );
}

export function variantMatchesColor(variant, colorId) {
  const target = normalizeFkId(colorId);
  if (target == null) return false;
  return (
    normalizeFkId(variant.color) === target ||
    normalizeFkId(variant.color_id) === target
  );
}

export function getActiveVariants(variants) {
  return (Array.isArray(variants) ? variants : []).filter((v) => v.is_active !== false);
}

export function variantUsesSize(variant) {
  return (
    normalizeFkId(variant?.size) != null ||
    normalizeFkId(variant?.size_id) != null
  );
}

export function variantUsesColor(variant) {
  return (
    normalizeFkId(variant?.color) != null ||
    normalizeFkId(variant?.color_id) != null
  );
}

/**
 * True when variant rows use size/color inconsistently (e.g. one size+color row
 * plus several color-only rows). Matrix pickers cannot represent every row.
 */
export function hasHeterogeneousVariantAttributes(activeVariants) {
  if (!activeVariants?.length) return false;

  const withSize = activeVariants.filter(variantUsesSize);
  const withColor = activeVariants.filter(variantUsesColor);
  const withBoth = activeVariants.filter(
    (v) => variantUsesSize(v) && variantUsesColor(v)
  );
  const withColorOnly = activeVariants.filter(
    (v) => !variantUsesSize(v) && variantUsesColor(v)
  );
  const withSizeOnly = activeVariants.filter(
    (v) => variantUsesSize(v) && !variantUsesColor(v)
  );
  const withNeither = activeVariants.filter(
    (v) => !variantUsesSize(v) && !variantUsesColor(v)
  );

  if (
    withBoth.length > 0 &&
    (withColorOnly.length > 0 || withSizeOnly.length > 0)
  ) {
    return true;
  }
  if (withSize.length > 0 && withSize.length < activeVariants.length) {
    return true;
  }
  if (withColor.length > 0 && withColor.length < activeVariants.length) {
    return true;
  }
  if (withNeither.length > 0 && withNeither.length < activeVariants.length) {
    return true;
  }
  return false;
}

/**
 * Picker layout based on actual variant rows (not the full size × color matrix).
 * - size-color: pick size, then color (only combinations that exist)
 * - size-only / color-only: single attribute axis
 * - list: pick a variant row directly (mixed attributes or no size/color on rows)
 */
export function getVariantPickerMode(activeVariants) {
  if (!activeVariants?.length) return 'none';
  if (hasHeterogeneousVariantAttributes(activeVariants)) return 'list';

  const anySize = activeVariants.some(variantUsesSize);
  const anyColor = activeVariants.some(variantUsesColor);
  const anyBoth = activeVariants.some(
    (v) => variantUsesSize(v) && variantUsesColor(v)
  );
  if (anyBoth || (anySize && anyColor)) return 'size-color';
  if (anySize) return 'size-only';
  if (anyColor) return 'color-only';
  return 'list';
}

function collectAttributeOptions(activeVariants, attr, detailList = []) {
  const idField = attr === 'size' ? 'size' : 'color';
  const idAlt = `${attr}_id`;
  const nameField = `${attr}_name`;
  const byId = new Map();
  const details = Array.isArray(detailList) ? detailList : [];

  for (const variant of activeVariants) {
    const id = normalizeFkId(variant[idField]) ?? normalizeFkId(variant[idAlt]);
    if (id == null || byId.has(id)) continue;
    const fromDetail = details.find((row) => Number(row.id) === id);
    byId.set(id, {
      id,
      name: variant[nameField] || fromDetail?.name || `${attr} #${id}`,
      code: fromDetail?.code,
      hex_code: fromDetail?.hex_code,
    });
  }

  return [...byId.values()];
}

/** Sizes that appear on at least one active variant row. */
export function getPickerSizes(activeVariants, availableSizes = []) {
  return collectAttributeOptions(activeVariants, 'size', availableSizes);
}

/**
 * Colors available for the current size (or all variant colors when size not chosen).
 * Only returns colors that have a matching variant row.
 */
export function getPickerColors(activeVariants, availableColors = [], selectedSize = null) {
  let pool = activeVariants;
  if (selectedSize != null) {
    pool = pool.filter((v) => variantMatchesSize(v, selectedSize));
  }
  return collectAttributeOptions(pool, 'color', availableColors);
}

export function getVariantRowLabel(variant) {
  return variantDisplayLabel(variant);
}

/** Open the POS variant picker whenever the product is variant-backed. */
export function shouldOpenVariantPicker(product) {
  return Boolean(isProductVariantsEnabled() && product?.has_variants);
}

/**
 * Field loads must pick a variant whenever the product has sizes/colours.
 *
 * The field-load API rejects parent-only lines when variant rows exist, so
 * this does **not** wait on the product_variants feature flag (unlike POS).
 *
 * @param {object|null|undefined} product Catalogue product row.
 * @returns {boolean} True when the variant picker must open before add.
 */
export function shouldOpenFieldLoadVariantPicker(product) {
  return Boolean(product?.has_variants);
}

/**
 * Resolve the variant row for the current size/color picks.
 */
export function findVariantForSelection(
  variants,
  selectedSize,
  selectedColor,
  availableSizes,
  availableColors
) {
  const list = Array.isArray(variants) ? variants : [];
  const sizes = Array.isArray(availableSizes) ? availableSizes : [];
  const colors = Array.isArray(availableColors) ? availableColors : [];

  if (list.length === 0) return null;

  if (sizes.length > 0 && colors.length > 0) {
    if (selectedSize == null || selectedColor == null) return null;
    return (
      list.find(
        (v) =>
          variantMatchesSize(v, selectedSize) &&
          variantMatchesColor(v, selectedColor)
      ) || null
    );
  }

  if (sizes.length > 0 && colors.length === 0) {
    if (selectedSize == null) return null;
    return (
      list.find(
        (v) =>
          variantMatchesSize(v, selectedSize) &&
          normalizeFkId(v.color) == null &&
          normalizeFkId(v.color_id) == null
      ) || null
    );
  }

  if (colors.length > 0 && sizes.length === 0) {
    if (selectedColor == null) return null;
    return (
      list.find(
        (v) =>
          variantMatchesColor(v, selectedColor) &&
          normalizeFkId(v.size) == null &&
          normalizeFkId(v.size_id) == null
      ) || null
    );
  }

  return null;
}

/**
 * Effective sellable quantity for the picker (mirrors backend sellable_stock_quantity).
 * Returns null when stock is not tracked.
 */
export function getSellableStockForVariant(
  product,
  selectedVariant,
  variantsList = null
) {
  if (!product || product.track_stock === false) return null;

  if (!selectedVariant) {
    const base = getSellableStock(product);
    return base === null ? null : Math.max(0, base);
  }

  const variantStock = parseInt(selectedVariant.stock_quantity, 10);
  return Number.isFinite(variantStock) ? Math.max(0, variantStock) : 0;
}

/**
 * Wholesale (selling) price for a selected variant / product.
 */
export function getVariantWholesalePrice(product, selectedVariant) {
  if (selectedVariant) {
    return (
      selectedVariant.effective_price ??
      selectedVariant.selling_price ??
      selectedVariant.price ??
      product?.selling_price ??
      product?.price ??
      0
    );
  }
  return product?.selling_price ?? product?.price ?? 0;
}

/**
 * Retail (MRP) for display / default charge; falls back to wholesale.
 */
export function getVariantRetailPrice(product, selectedVariant) {
  const wholesale = getVariantWholesalePrice(product, selectedVariant);
  if (selectedVariant) {
    const retail =
      selectedVariant.effective_mrp ??
      selectedVariant.mrp ??
      product?.mrp;
    const n = parseFloat(retail);
    if (Number.isFinite(n) && n > 0) return n;
    return wholesale;
  }
  const retail = parseFloat(product?.mrp);
  if (Number.isFinite(retail) && retail > 0) return retail;
  return wholesale;
}

/** Default charged amount in the variant picker summary (Retail / MRP). */
export function getVariantDisplayPrice(product, selectedVariant) {
  return getVariantRetailPrice(product, selectedVariant);
}

/**
 * Whether size/color (and matching variant row) are ready to add.
 */
export function canAddVariantToCart({
  product,
  variants,
  selectedSize,
  selectedColor,
  selectedVariant,
  availableSizes,
  availableColors,
  pickerMode = null,
}) {
  if (!product?.has_variants) return true;
  const list = Array.isArray(variants) ? variants : [];
  if (list.length === 0) return true;

  if (pickerMode === 'list') {
    return selectedVariant != null;
  }

  const sizes = Array.isArray(availableSizes) ? availableSizes : [];
  const colors = Array.isArray(availableColors) ? availableColors : [];

  if (sizes.length > 0 && colors.length > 0) {
    return (
      selectedSize != null &&
      selectedColor != null &&
      selectedVariant != null
    );
  }
  if (sizes.length > 0 && colors.length === 0) {
    return selectedSize != null && selectedVariant != null;
  }
  if (colors.length > 0 && sizes.length === 0) {
    return selectedColor != null && selectedVariant != null;
  }
  if (list.length > 0) {
    return selectedVariant != null;
  }
  return true;
}

/**
 * Block add only when stock validation is on and effective stock is zero.
 */
export function isVariantAddToCartDisabled({
  product,
  selectedVariant,
  canAdd,
  validateStock = true,
  variantsList = null,
}) {
  if (!canAdd) return true;
  if (!validateStock) return false;
  const stock = getSellableStockForVariant(
    product,
    selectedVariant,
    variantsList
  );
  if (stock === null) return false;
  return stock <= 0;
}

export function buildVariantCartPayload(
  product,
  selectedVariant,
  quantity,
  variantsList = null
) {
  const qty = Math.max(1, parseInt(quantity, 10) || 1);
  const stock = getSellableStockForVariant(
    product,
    selectedVariant,
    variantsList
  );

  if (selectedVariant) {
    const wholesale = parseFloat(getVariantWholesalePrice(product, selectedVariant)) || 0;
    const retail = parseFloat(getVariantRetailPrice(product, selectedVariant)) || wholesale;
    return {
      ...product,
      variant_id: selectedVariant.id,
      variant: selectedVariant,
      size: selectedVariant.size_name,
      size_id: normalizeFkId(selectedVariant.size) ?? selectedVariant.size_id,
      color: selectedVariant.color_name,
      color_id: normalizeFkId(selectedVariant.color) ?? selectedVariant.color_id,
      // Charged default = Retail (MRP); wholesale is the editable floor.
      price: retail,
      catalog_price: wholesale,
      selling_price: wholesale,
      wholesale_price: wholesale,
      retail_price: retail,
      mrp: retail,
      stock_quantity: stock === null ? null : stock,
      sku: selectedVariant.sku || product.sku || '',
      quantity: qty,
    };
  }

  const wholesale = parseFloat(getVariantWholesalePrice(product, null)) || 0;
  const retail = parseFloat(getVariantRetailPrice(product, null)) || wholesale;
  return {
    ...product,
    price: retail,
    catalog_price: wholesale,
    selling_price: wholesale,
    wholesale_price: wholesale,
    retail_price: retail,
    mrp: retail,
    sku: product.sku || '',
    stock_quantity: stock === null ? null : stock ?? 0,
    quantity: qty,
  };
}
