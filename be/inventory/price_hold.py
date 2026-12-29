"""
Hold or apply selling-price and cost changes without changing stock quantity.

When ``hold_old_price_until_stock_finishes`` is on, pieces already on hand keep
the old selling price and cost until that quantity is gone. When the setting is
off, the new selling price and cost apply to every remaining piece immediately.
Completed sales are never rewritten.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Optional

from django.db import transaction

from inventory.models import StockLayer
from inventory.module_settings import inventory_hold_old_price_until_stock_finishes
from products.models import Product, ProductVariant

PRICE_MAX = Decimal('99999999.99')


def _money(value) -> Optional[Decimal]:
    """Parse a money value, or None when the caller omitted it."""
    if value in (None, ''):
        return None
    amount = Decimal(str(value))
    if amount < 0 or amount > PRICE_MAX:
        from django.core.exceptions import ValidationError

        raise ValidationError('Enter an amount from 0 to 99999999.99.')
    return amount.quantize(Decimal('0.01'))


def _shop_qty(product: Product, variant: Optional[ProductVariant]) -> int:
    """Current shop quantity for the product or one size and colour."""
    if variant is not None:
        return int(variant.stock_quantity or 0)
    return int(product.stock_quantity or 0)


def _open_layers(product_id: int, variant_id: Optional[int]):
    """Open shop layers for one product or variant."""
    qs = StockLayer.objects.filter(product_id=product_id, qty_remaining__gt=0)
    if variant_id:
        return qs.filter(variant_id=variant_id)
    return qs.filter(variant__isnull=True)


@transaction.atomic
def apply_catalog_price_cost_change(
    *,
    product_id: int,
    variant_id: Optional[int] = None,
    selling_price=None,
    cost=None,
) -> dict:
    """
    Apply a selling-price and/or cost edit without changing stock quantity.

    Args:
        product_id: Product PK, 1–2^31-1.
        variant_id: Variant PK when the edit is for one size and colour.
        selling_price: New selling price, 0–99999999.99. None leaves price.
        cost: New cost, 0–99999999.99. None leaves cost.

    Returns:
        Dict with ``held`` (True when old stock kept old prices), ``price``,
        ``cost``, ``queued_price``, and ``queued_cost``.

    Raises:
        ValidationError: Amount outside 0–99999999.99.
    """
    product = Product.objects.select_for_update().get(pk=product_id)
    variant = None
    if variant_id:
        variant = ProductVariant.objects.select_for_update().get(
            pk=variant_id, product=product,
        )
    new_price = _money(selling_price)
    new_cost = _money(cost)
    target = variant if variant is not None else product
    hold = inventory_hold_old_price_until_stock_finishes()
    qty = _shop_qty(product, variant)

    if hold and qty > 0:
        if new_price is not None:
            target.queued_price = new_price
        if new_cost is not None:
            target.queued_cost = new_cost
        target.save(update_fields=_queued_fields(new_price, new_cost))
        _apply_store_cost_change(
            product=product,
            variant=variant,
            cost=new_cost,
            hold=hold,
        )
        return _payload(target, held=True)

    fields = []
    if new_price is not None:
        target.price = new_price
        target.queued_price = None
        fields.extend(['price', 'queued_price'])
    if new_cost is not None:
        target.cost = new_cost
        target.queued_cost = None
        fields.extend(['cost', 'queued_cost'])
    if fields:
        target.save(update_fields=fields)
    layer_updates = {}
    if new_price is not None:
        layer_updates['unit_sell_price'] = new_price
        layer_updates['sale_price_pending'] = False
    if new_cost is not None:
        layer_updates['unit_cost'] = new_cost
    if layer_updates:
        _open_layers(product.id, variant.id if variant is not None else None).update(
            **layer_updates
        )
    _apply_store_cost_change(
        product=product,
        variant=variant,
        cost=new_cost,
        hold=hold,
    )
    return _payload(target, held=False)


def queued_or_live_price(product: Product, variant: Optional[ProductVariant] = None) -> Decimal:
    """
    Selling price for a new shop quantity.

    Args:
        product: Shop product.
        variant: Size and colour, or None.

    Returns:
        Queued selling price when a change is waiting, otherwise the live
        catalog price. Amount is 0–99999999.99.
    """
    target = variant if variant is not None else product
    if target.queued_price is not None:
        return Decimal(str(target.queued_price))
    if variant is not None and variant.price is not None:
        return Decimal(str(variant.price))
    return Decimal(str(product.price or 0))


def queued_or_live_cost(product: Product, variant: Optional[ProductVariant] = None) -> Decimal:
    """
    Cost for a new shop quantity.

    Args:
        product: Shop product.
        variant: Size and colour, or None.

    Returns:
        Queued cost when a change is waiting, otherwise the live catalog cost.
        Amount is 0–99999999.99.
    """
    target = variant if variant is not None else product
    if target.queued_cost is not None:
        return Decimal(str(target.queued_cost))
    if variant is not None and variant.cost is not None:
        return Decimal(str(variant.cost))
    return Decimal(str(product.cost or 0))


def apply_queued_prices_if_empty(*, product_id: int, variant_id: Optional[int] = None) -> None:
    """
    Move queued selling price and cost onto the catalog when shop qty is 0.

    Args:
        product_id: Product PK.
        variant_id: Optional variant PK.

    Returns:
        None. Writes catalog price/cost and clears the queue when on-hand is 0.
    """
    product = Product.objects.filter(pk=product_id).first()
    if product is None:
        return
    variant = None
    if variant_id:
        variant = ProductVariant.objects.filter(pk=variant_id, product=product).first()
        if variant is None:
            return
        variant.refresh_from_db(fields=['stock_quantity', 'price', 'cost', 'queued_price', 'queued_cost'])
    else:
        product.refresh_from_db(fields=['stock_quantity', 'price', 'cost', 'queued_price', 'queued_cost'])
    if _shop_qty(product, variant) > 0:
        return
    target = variant if variant is not None else product
    fields = []
    if target.queued_price is not None:
        target.price = target.queued_price
        target.queued_price = None
        fields.extend(['price', 'queued_price'])
    if target.queued_cost is not None:
        target.cost = target.queued_cost
        target.queued_cost = None
        fields.extend(['cost', 'queued_cost'])
    if fields:
        target.save(update_fields=fields)
    _apply_queued_store_cost_if_empty(product=product, variant=variant)


def _queued_fields(price, cost) -> list[str]:
    """Field names written when a change is queued."""
    fields = []
    if price is not None:
        fields.append('queued_price')
    if cost is not None:
        fields.append('queued_cost')
    return fields


def _payload(target, *, held: bool) -> dict:
    """Read model after a price or cost edit."""
    return {
        'held': held,
        'price': target.price,
        'cost': target.cost,
        'queued_price': target.queued_price,
        'queued_cost': target.queued_cost,
    }


def _store_row(product, variant):
    """Load the Store stock row when the Store app is installed."""
    try:
        from store.models import StoreStock
    except Exception:
        return None
    key = int(variant.id) if variant is not None else 0
    return StoreStock.objects.filter(product=product, variant_key=key).first()


def _apply_store_cost_change(*, product, variant, cost, hold: bool) -> None:
    """Hold or apply a cost change on remaining Store quantity."""
    if cost is None:
        return
    row = _store_row(product, variant)
    if row is None:
        return
    if hold and int(row.quantity or 0) > 0:
        row.queued_cost = cost
        row.save(update_fields=['queued_cost', 'updated_at'])
        return
    row.unit_cost = cost
    row.queued_cost = None
    row.save(update_fields=['unit_cost', 'queued_cost', 'updated_at'])


def _apply_queued_store_cost_if_empty(*, product, variant) -> None:
    """Apply queued Store cost when warehouse quantity is 0."""
    row = _store_row(product, variant)
    if row is None or int(row.quantity or 0) > 0:
        return
    if row.queued_cost is None:
        return
    row.unit_cost = row.queued_cost
    row.queued_cost = None
    row.save(update_fields=['unit_cost', 'queued_cost', 'updated_at'])


def store_cost_for_receive(*, product, variant, incoming_cost):
    """
    Cost to stamp on a Store receive.

    New warehouse quantity picks a waiting cost change. Pieces already in
    Store keep ``StoreStock.unit_cost`` until that quantity finishes.

    Args:
        product: Shop product.
        variant: Optional variant.
        incoming_cost: Cost supplied by the caller, or catalog cost.
            0–99999999.99.

    Returns:
        Queued Store or catalog cost when a change is waiting; otherwise
        ``incoming_cost``.
    """
    row = _store_row(product, variant)
    if row is not None and row.queued_cost is not None:
        return row.queued_cost
    target = variant if variant is not None else product
    if target.queued_cost is not None:
        return target.queued_cost
    if row is not None and int(row.quantity or 0) == 0 and row.unit_cost:
        return row.unit_cost
    return incoming_cost
