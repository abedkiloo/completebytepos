"""Stock helpers when selling products with or without the variants feature.

Variant products store quantity on variant rows; parent ``stock_quantity`` is
kept in sync as the sum of active variants. Catalogue surfaces must use
``sellable_stock_quantity`` or ``apply_catalog_variant_representation``.
"""

from decimal import Decimal
from typing import Any, Dict, Optional

from django.db.models import Min, Sum

from settings.feature_flags import is_product_variants_enabled


def active_variant_stock_sum(product) -> int:
    """Total on-hand quantity across active variant rows."""
    if not product.has_variants:
        return 0
    total = product.variants.filter(is_active=True).aggregate(
        total=Sum('stock_quantity')
    )['total']
    return int(total or 0)


def sync_product_stock_from_variants(product) -> int:
    """
    Keep parent ``stock_quantity`` equal to the sum of active variant rows.
    Variant products never hold separate parent-only stock in reports/POS.
    """
    from products.models import Product

    if not product.has_variants or not product.track_stock:
        return int(product.stock_quantity or 0)
    total = active_variant_stock_sum(product)
    if int(product.stock_quantity or 0) != total:
        Product.objects.filter(pk=product.pk).update(stock_quantity=total)
        product.stock_quantity = total
    return total


def variants_sold_as_simple(product) -> bool:
    """True when the product has variants in DB but the feature is turned off."""
    return bool(product.has_variants and not is_product_variants_enabled())


def apply_catalog_variant_representation(product, data: Dict[str, Any]) -> Dict[str, Any]:
    """
    When variants exist in DB but the feature is off, expose a simple sellable row:
    ``has_variants=False``, sellable stock, and min variant price when parent price is empty.
    """
    if not product.has_variants:
        return data
    variants = product.variants.filter(is_active=True)
    if not variants.exists() or is_product_variants_enabled():
        return data
    data = dict(data)
    data['has_variants'] = False
    data['stock_quantity'] = sellable_stock_quantity(product)
    agg = variants.aggregate(min_price=Min('price'))
    if (not data.get('price') or float(data.get('price') or 0) == 0) and agg.get('min_price'):
        # Ensure two-decimal string formatting for prices (match API expectations)
        data['price'] = f"{agg['min_price']:.2f}"
        if 'selling_price' in data or data.get('selling_price') is not None:
            data['selling_price'] = data['price']
    return data


def sellable_stock_quantity(product, variant=None) -> int:
    if variant is not None:
        return int(variant.stock_quantity or 0)
    if product.has_variants:
        return active_variant_stock_sum(product)
    return int(product.stock_quantity or 0)


def sellable_unit_price(product, variant=None, override=None) -> Decimal:
    """Wholesale selling price — never MRP. Floor for sale line overrides.

    Matches POS / normal-sale wholesale: variant ``effective_price`` (variant
    catalog price, else parent product price). Catalog fields stay in sync
    with the oldest open stock layer on purchase/sale. Sale checkout plans
    FIFO via ``plan_fifo_allocations`` — do not query layers here or POS/list
    paths become N+1.

    Args:
        product: Product with a catalog ``price`` (0 or more).
        variant: Optional size/color row. When set, its effective selling
            price wins over the parent.
        override: Optional charged unit price already validated by the caller.

    Returns:
        Decimal: Wholesale selling price in major currency units, never negative.
    """
    if override is not None:
        return Decimal(str(override))
    if variant is not None:
        # Same rule as ProductVariant.effective_price / POS VariantSelector.
        effective = getattr(variant, 'effective_price', None)
        if effective is None and getattr(variant, 'price', None) is not None:
            effective = variant.price
        if effective is None:
            effective = product.price
        if effective is not None:
            return Decimal(str(effective))
    if product.price:
        return Decimal(str(product.price))
    if product.has_variants:
        min_price = product.variants.filter(is_active=True).aggregate(
            min_price=Min('price')
        )['min_price']
        if min_price is not None:
            return Decimal(str(min_price))
    return Decimal('0')


def retail_unit_price(product, variant=None) -> Decimal:
    """
    Retail (MRP) charge default for a sale line.

    Prefers variant ``effective_mrp`` / ``mrp``, then product ``mrp``. When MRP
    is missing or zero, falls back to wholesale ``sellable_unit_price`` so a
    sale can still proceed. Never returns a negative amount.

    Args:
        product: Product with optional ``mrp`` (0 or more).
        variant: Optional size/color row with optional MRP.

    Returns:
        Decimal: Retail unit price in major currency units (≥ wholesale when
        catalog rules are followed).
    """
    mrp = None
    if variant is not None:
        mrp = getattr(variant, 'effective_mrp', None)
        if mrp is None and getattr(variant, 'mrp', None) is not None:
            mrp = variant.mrp
    if mrp is None:
        mrp = getattr(product, 'mrp', None)
    try:
        retail = Decimal(str(mrp)) if mrp is not None else Decimal('0')
    except Exception:
        retail = Decimal('0')
    if retail > 0:
        return retail
    return sellable_unit_price(product, variant)


def default_sale_unit_price(product, variant=None) -> Decimal:
    """
    Price charged when the seller does not type an override.

    Retail (MRP) by default; wholesale when MRP is unset.

    Args:
        product: Product row.
        variant: Optional variant row.

    Returns:
        Decimal: Same as ``retail_unit_price``.
    """
    return retail_unit_price(product, variant)


def sellable_unit_cost(product, variant=None) -> Decimal:
    """Catalog unit cost (synced from oldest open layer). No per-call layer query."""
    from decimal import Decimal

    if variant is not None and variant.cost is not None:
        return Decimal(str(variant.cost))
    # Size not picked: do not pretend parent cost 0 is real when variants have costs.
    if getattr(product, 'has_variants', False):
        costs = [
            Decimal(str(v.cost))
            for v in product.variants.filter(is_active=True).only('cost')
            if v.cost is not None and Decimal(str(v.cost)) > 0
        ]
        if costs:
            return min(costs)
    return Decimal(str(getattr(product, 'cost', 0) or 0))


def sync_product_cost_from_variants(product) -> Decimal:
    """
    Compute and persist a weighted-average cost for a product when it has
    active variants. Weighted by each variant's `stock_quantity` and
    `effective_cost` (falls back to product.cost when variant.cost is None).

    Returns the computed Decimal cost.
    """
    from decimal import Decimal
    from products.models import Product

    if not product.has_variants or not product.track_stock:
        return Decimal(str(product.cost or 0))

    variants = product.variants.filter(is_active=True)
    total_qty = 0
    total_cost = Decimal('0')
    for v in variants:
        qty = int(v.stock_quantity or 0)
        if qty <= 0:
            continue
        cost = v.cost if v.cost is not None else (product.cost or 0)
        total_qty += qty
        total_cost += Decimal(str(cost)) * Decimal(str(qty))

    if total_qty == 0:
        return Decimal(str(product.cost or 0))

    avg = (total_cost / Decimal(str(total_qty))).quantize(Decimal('0.01'))
    # Persist to DB when different
    if Decimal(str(product.cost or 0)).quantize(Decimal('0.01')) != avg:
        Product.objects.filter(pk=product.pk).update(cost=avg)
        product.cost = avg
    return avg
