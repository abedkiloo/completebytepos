"""
Warehouse Store stock and two-count transfer operations.

Public entry points:
    - StoreService.receive / adjust / list_stock / list_catalog / report
    - ``_store_qty_map`` / ``_in_transit_map`` batch warehouse reads
    - StoreService.create_request / create_send / create_return
    - count, approve, confirm, and settle methods on StoreTransfer

Side effects:
    Store qty changes on ``StoreStock``. Shop ``stock_quantity`` changes only
    on shop confirm (inbound) or shop confirm-out (return), via
    ``StockMovementService.adjust_stock``. POS continues to sell shop qty only.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any, Optional

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Q, Sum
from django.utils import timezone

from inventory.services import StockMovementService, catalog_unit_cost
from products.models import Product, ProductVariant
from store.models import StoreMovement, StoreStock, StoreTransfer, StoreTransferLine
from utils.audit_helpers import log_domain_event

QTY_MIN = 1
QTY_MAX = 1_000_000
LINE_MAX = 200
PAGE_SIZE_DEFAULT = 50
PAGE_SIZE_MAX = 200


def _as_int(value, field: str, *, minimum: int = 0, maximum: int = QTY_MAX) -> int:
    """Parse an integer quantity and enforce inclusive bounds."""
    try:
        qty = int(value)
    except (TypeError, ValueError):
        raise ValidationError(f'{field} must be a whole number.')
    if qty < minimum or qty > maximum:
        raise ValidationError(f'{field} must be between {minimum} and {maximum}.')
    return qty


def _resolve_product_variant(product_id: int, variant_id: Optional[int]):
    """Load a tracked product and optional variant. Raises ValidationError."""
    try:
        product = Product.objects.get(id=product_id)
    except Product.DoesNotExist:
        raise ValidationError('Product not found')
    variant = None
    if variant_id:
        try:
            variant = ProductVariant.objects.get(id=variant_id, product=product)
        except ProductVariant.DoesNotExist:
            raise ValidationError('Variant not found for this product')
    if product.has_variants and variant is None:
        raise ValidationError('Choose a size and colour.')
    if not variant and not product.track_stock:
        raise ValidationError('Product does not track stock')
    return product, variant


def _stock_row(product, variant, *, lock: bool = False) -> StoreStock:
    """Get or create the StoreStock row, optionally locked for update."""
    key = int(variant.id) if variant is not None else 0
    lookup = {'product': product, 'variant_key': key}
    defaults = {'variant': variant, 'quantity': 0}
    if lock:
        row = StoreStock.objects.select_for_update().filter(**lookup).first()
        if row is None:
            StoreStock.objects.get_or_create(**lookup, defaults=defaults)
            row = StoreStock.objects.select_for_update().get(**lookup)
        return row
    row, _ = StoreStock.objects.get_or_create(**lookup, defaults=defaults)
    return row


def _shop_qty(product, variant) -> int:
    """Current sellable shop quantity."""
    if variant is not None:
        return int(variant.stock_quantity or 0)
    return int(product.stock_quantity or 0)


def _variant_label(variant) -> str:
    """
    Shop size/colour label for one variant.

    Args:
        variant: ``ProductVariant`` or ``None``.

    Returns:
        ``Size / Colour`` when those names exist, otherwise the variant SKU.
        Empty string when ``variant`` is ``None``.
    """
    if variant is None:
        return ''
    parts = []
    size = getattr(variant, 'size', None)
    color = getattr(variant, 'color', None)
    if size is not None and getattr(size, 'name', None):
        parts.append(size.name)
    if color is not None and getattr(color, 'name', None):
        parts.append(color.name)
    if parts:
        return ' / '.join(parts)
    return variant.sku or ''


def _catalog_name(product, variant) -> str:
    """
    Display name from the shop catalog.

    Args:
        product: Shop ``Product``.
        variant: Optional ``ProductVariant``.

    Returns:
        Product name, or ``Name (Size / Colour)`` when a variant is set.
    """
    if variant is None:
        return product.name
    label = _variant_label(variant)
    return f'{product.name} ({label})' if label else product.name


def _in_transit_qty(product_id: int, variant_id: Optional[int]) -> int:
    """
    Units that left one side and are not yet confirmed on the other.

    Prefer ``_in_transit_map`` when listing many products. This helper runs
    two aggregates and is for a single line.

    Args:
        product_id: Shop product primary key, ≥ 1.
        variant_id: Variant primary key, or ``None`` for a product with no sizes.

    Returns:
        Non-negative integer. ``0`` when nothing is in transit.
    """
    key = (int(product_id), int(variant_id or 0))
    return int(_in_transit_map().get(key, 0))


def _store_qty_map() -> dict[tuple[int, int], int]:
    """
    Load every warehouse quantity in one query.

    Returns:
        Map of ``(product_id, variant_key)`` to on-hand Store units.
        ``variant_key`` is ``0`` when the product has no sizes. Missing keys
        mean Store quantity is 0. The map is empty when no Store rows exist.
    """
    return {
        (int(row.product_id), int(row.variant_key)): int(row.quantity)
        for row in StoreStock.objects.all().only('product_id', 'variant_key', 'quantity')
    }


def _in_transit_map() -> dict[tuple[int, int], int]:
    """
    Sum in-transit units for every product in two grouped queries.

    Outbound uses store-counted qty while status is in transit or shop
    counted. Returns use shop-counted qty while the return is on the way
    back or counted at Store.

    Returns:
        Map of ``(product_id, variant_key)`` to units on the way.
        ``variant_key`` is ``0`` when ``variant_id`` is null. Empty when
        nothing is in transit.
    """
    totals: dict[tuple[int, int], int] = {}
    outbound = (
        StoreTransferLine.objects.filter(
            transfer__status__in=[
                StoreTransfer.STATUS_IN_TRANSIT,
                StoreTransfer.STATUS_SHOP_COUNTED,
            ],
        )
        .values('product_id', 'variant_id')
        .annotate(total=Sum('store_counted_qty'))
    )
    inbound = (
        StoreTransferLine.objects.filter(
            transfer__status__in=[
                StoreTransfer.STATUS_RETURN_IN_TRANSIT,
                StoreTransfer.STATUS_STORE_COUNTED_IN,
            ],
        )
        .values('product_id', 'variant_id')
        .annotate(total=Sum('shop_counted_qty'))
    )
    for row in list(outbound) + list(inbound):
        key = (int(row['product_id']), int(row['variant_id'] or 0))
        totals[key] = totals.get(key, 0) + int(row['total'] or 0)
    return totals


def _audit(request, event: str, instance, changes: dict) -> None:
    """Write a store-module audit row. Never raises to the caller."""
    try:
        log_domain_event(request, event, instance, module='store', changes=changes)
    except Exception:
        pass


class StoreService:
    """Business operations for warehouse stock and Store↔Shop transfers."""

    def __init__(self):
        self.shop_stock = StockMovementService()

    def _apply_store_delta(
        self,
        *,
        product,
        variant,
        delta: int,
        movement_type: str,
        user=None,
        notes: str = '',
        reference: str = '',
        unit_cost=None,
        request=None,
    ) -> StoreMovement:
        """Change Store qty and write a ledger row. Delta must be non-zero."""
        if delta == 0:
            raise ValidationError('Store quantity change must be non-zero.')
        row = _stock_row(product, variant, lock=True)
        before = int(row.quantity)
        after = before + int(delta)
        if after < 0:
            raise ValidationError('Store stock cannot go below 0.')
        row.quantity = after
        update_fields = ['quantity', 'updated_at']
        if after == 0 and row.queued_cost is not None:
            row.unit_cost = row.queued_cost
            row.queued_cost = None
            update_fields.extend(['unit_cost', 'queued_cost'])
        elif before == 0 and unit_cost not in (None, ''):
            row.unit_cost = unit_cost
            update_fields.append('unit_cost')
        row.save(update_fields=update_fields)
        if unit_cost in (None, '') and row.unit_cost:
            unit_cost = row.unit_cost
        movement = StoreMovement.objects.create(
            product=product,
            variant=variant,
            movement_type=movement_type,
            quantity=int(delta),
            unit_cost=unit_cost,
            stock_before=before,
            stock_after=after,
            reference=reference or '',
            notes=notes or '',
            user=user,
        )
        _audit(
            request,
            f'store_{movement_type}',
            movement,
            {'stock_before': before, 'stock_after': after, 'quantity': int(delta)},
        )
        return movement

    @transaction.atomic
    def receive(
        self,
        *,
        product_id: int,
        variant_id: Optional[int] = None,
        quantity: int,
        unit_cost=None,
        notes: str = '',
        reference: str = '',
        opening: bool = False,
        user=None,
        request=None,
    ) -> StoreMovement:
        """
        Receive a purchase or opening count into Store, not Shop.

        Args:
            product_id: Product PK.
            variant_id: Required when the product has variants.
            quantity: Units received, 1–1_000_000 inclusive.
            unit_cost: Optional batch cost. When omitted, catalog cost is stored.
            notes: Optional note, may be empty.
            reference: Optional PO or opening reference.
            opening: True records an opening count; False records a purchase.
            user: Acting user.
            request: Optional HTTP request for audit.

        Returns:
            The created ``StoreMovement``. Shop ``stock_quantity`` is unchanged.

        Raises:
            ValidationError: Unknown product, missing variant, or bad quantity.
        """
        qty = _as_int(quantity, 'quantity', minimum=QTY_MIN, maximum=QTY_MAX)
        product, variant = _resolve_product_variant(product_id, variant_id)
        cost = unit_cost
        if cost in (None, ''):
            from inventory.price_hold import store_cost_for_receive

            cost = store_cost_for_receive(
                product=product,
                variant=variant,
                incoming_cost=catalog_unit_cost(product, variant),
            )
        else:
            cost = Decimal(str(cost))
        return self._apply_store_delta(
            product=product,
            variant=variant,
            delta=qty,
            movement_type='opening' if opening else 'purchase',
            user=user,
            notes=notes,
            reference=reference,
            unit_cost=cost,
            request=request,
        )

    @transaction.atomic
    def adjust(
        self,
        *,
        product_id: int,
        variant_id: Optional[int] = None,
        quantity: int,
        notes: str = '',
        user=None,
        request=None,
    ) -> StoreMovement:
        """
        Apply a signed Store adjustment.

        Args:
            product_id: Product PK.
            variant_id: Optional variant PK.
            quantity: Signed units. Must be non-zero. Range −1_000_000–1_000_000
                excluding 0. Resulting Store qty cannot go below 0.
            notes: Optional note.
            user: Acting user.
            request: Optional HTTP request for audit.

        Returns:
            The created adjustment ``StoreMovement``.
        """
        qty = _as_int(quantity, 'quantity', minimum=-QTY_MAX, maximum=QTY_MAX)
        if qty == 0:
            raise ValidationError('Adjustment quantity must be non-zero')
        product, variant = _resolve_product_variant(product_id, variant_id)
        return self._apply_store_delta(
            product=product,
            variant=variant,
            delta=qty,
            movement_type='adjustment',
            user=user,
            notes=notes,
            request=request,
        )

    def list_stock(self, *, search: str = '', page: int = 1, page_size: int = PAGE_SIZE_DEFAULT) -> dict:
        """
        List tracked products with Store qty, in transit, and shop qty.

        Args:
            search: Optional name/SKU/size/colour filter. Empty lists all
                tracked shop products. Store never invents dummy products.
            page: 1-based page. Values below 1 become 1.
            page_size: Rows per page, 1–200. Default 50.

        Returns:
            Dict with ``count``, ``page``, ``page_size``, and ``results``.
            Each result has store_qty, in_transit, shop_qty, and low_store.
        """
        page = max(1, int(page or 1))
        page_size = min(PAGE_SIZE_MAX, max(1, int(page_size or PAGE_SIZE_DEFAULT)))
        rows = self._catalog_rows(search=search)
        count = len(rows)
        start = (page - 1) * page_size
        return {
            'count': count,
            'page': page,
            'page_size': page_size,
            'results': rows[start:start + page_size],
        }

    def list_catalog(self, *, search: str = '', page: int = 1, page_size: int = PAGE_SIZE_DEFAULT) -> dict:
        """
        List shop catalog lines that Store can receive, request, or send.

        Store does not keep a separate product list. Names, SKUs, and
        size/colour variants come from the shop ``Product`` / ``ProductVariant``
        rows. Dummy or Store-only products are never created here.

        Args:
            search: Optional name/SKU/size/colour filter. Empty lists all
                active tracked shop products. Max practical length is the
                query string; blank after strip lists everything.
            page: 1-based page. Values below 1 become 1.
            page_size: Rows per page, 1–200. Default 50.

        Returns:
            Dict with ``count``, ``page``, ``page_size``, and ``results``.
            Each result is a shop catalog line with store and shop qty.
        """
        return self.list_stock(search=search, page=page, page_size=page_size)

    def _catalog_rows(self, *, search: str = '') -> list[dict[str, Any]]:
        """
        Build Store lines from the live shop catalog.

        Args:
            search: Optional filter on product name/SKU or variant SKU,
                size, or colour. Blank lists every active tracked product.

        Returns:
            One row per simple product, or per active variant. Inactive
            variants are omitted. Products with sizes and no active
            variants contribute no rows.
        """
        products = (
            Product.objects.filter(is_active=True, track_stock=True)
            .order_by('name')
            .prefetch_related('variants__size', 'variants__color')
        )
        term = (search or '').strip()
        if term:
            products = products.filter(
                Q(name__icontains=term)
                | Q(sku__icontains=term)
                | Q(variants__sku__icontains=term)
                | Q(variants__size__name__icontains=term)
                | Q(variants__color__name__icontains=term)
            ).distinct()
        store_qty = _store_qty_map()
        transit_qty = _in_transit_map()
        rows: list[dict[str, Any]] = []
        for product in products:
            if product.has_variants:
                for variant in product.variants.all():
                    if not variant.is_active:
                        continue
                    rows.append(self._stock_payload(product, variant, store_qty, transit_qty))
            else:
                rows.append(self._stock_payload(product, None, store_qty, transit_qty))
        return rows

    def _stock_payload(self, product, variant, store_qty_map, transit_map) -> dict:
        """
        One shop catalog line with store, transit, and shop quantities.

        Args:
            product: Active tracked shop product.
            variant: Active variant, or ``None`` when the product has no sizes.
            store_qty_map: ``(product_id, variant_key)`` → Store units from
                ``_store_qty_map``. Missing keys are 0.
            transit_map: ``(product_id, variant_key)`` → units on the way from
                ``_in_transit_map``. Missing keys are 0.

        Returns:
            Dict used by stock, catalog, and report. Does not query the
            database.
        """
        key = (int(product.id), int(variant.id) if variant is not None else 0)
        store_qty = int(store_qty_map.get(key, 0))
        shop = _shop_qty(product, variant)
        transit = int(transit_map.get(key, 0))
        threshold = (
            variant.low_stock_threshold
            if variant is not None and variant.low_stock_threshold is not None
            else product.low_stock_threshold
        )
        sku = variant.sku if variant is not None else product.sku
        return {
            'product_id': product.id,
            'variant_id': variant.id if variant is not None else None,
            'name': _catalog_name(product, variant),
            'product_name': product.name,
            'variant_label': _variant_label(variant),
            'size_name': variant.size.name if variant is not None and variant.size_id else '',
            'color_name': variant.color.name if variant is not None and variant.color_id else '',
            'sku': sku,
            'store_qty': store_qty,
            'in_transit': transit,
            'shop_qty': shop,
            'company_qty': store_qty + transit + shop,
            'low_stock_threshold': int(threshold or 0),
            'low_store': store_qty <= int(threshold or 0),
        }

    def _next_number(self) -> str:
        last = StoreTransfer.objects.order_by('-id').values_list('id', flat=True).first()
        return f'ST-{(int(last or 0) + 1):06d}'

    def _create_transfer(self, *, kind: str, status: str, lines: list, notes: str, user) -> StoreTransfer:
        if not lines:
            raise ValidationError('Add at least one product line.')
        if len(lines) > LINE_MAX:
            raise ValidationError(f'A document can have at most {LINE_MAX} lines.')
        transfer = StoreTransfer.objects.create(
            number=self._next_number(),
            kind=kind,
            status=status,
            notes=notes or '',
            created_by=user,
        )
        # Number from the real PK so concurrent creates stay unique.
        transfer.number = f'ST-{transfer.id:06d}'
        transfer.save(update_fields=['number'])
        for raw in lines:
            product, variant = _resolve_product_variant(
                int(raw.get('product_id')),
                raw.get('variant_id'),
            )
            requested = _as_int(raw.get('quantity', raw.get('requested_qty', 0)), 'quantity', minimum=QTY_MIN)
            StoreTransferLine.objects.create(
                transfer=transfer,
                product=product,
                variant=variant,
                requested_qty=requested,
            )
        return transfer

    @transaction.atomic
    def create_request(self, *, lines: list, notes: str = '', user=None, request=None) -> StoreTransfer:
        """Shop asks Store for goods. Store qty does not change yet."""
        transfer = self._create_transfer(
            kind=StoreTransfer.KIND_REQUEST,
            status=StoreTransfer.STATUS_REQUESTED,
            lines=lines,
            notes=notes,
            user=user,
        )
        _audit(request, 'store_request', transfer, {'number': transfer.number})
        return transfer

    @transaction.atomic
    def create_send(self, *, lines: list, notes: str = '', user=None, request=None) -> StoreTransfer:
        """Store starts a send with no shop request."""
        transfer = self._create_transfer(
            kind=StoreTransfer.KIND_SEND,
            status=StoreTransfer.STATUS_DRAFT,
            lines=lines,
            notes=notes,
            user=user,
        )
        _audit(request, 'store_send', transfer, {'number': transfer.number})
        return transfer

    @transaction.atomic
    def create_return(self, *, lines: list, notes: str = '', user=None, request=None) -> StoreTransfer:
        """Shop starts a return of slow stock to Store."""
        transfer = self._create_transfer(
            kind=StoreTransfer.KIND_RETURN,
            status=StoreTransfer.STATUS_RETURN_DRAFT,
            lines=lines,
            notes=notes,
            user=user,
        )
        _audit(request, 'store_return', transfer, {'number': transfer.number})
        return transfer

    def _line_map(self, transfer: StoreTransfer) -> dict:
        return {line.id: line for line in transfer.lines.select_related('product', 'variant')}

    def _apply_counts(self, transfer: StoreTransfer, counts: list, field: str) -> None:
        if not counts:
            raise ValidationError('Count every line.')
        lines = self._line_map(transfer)
        seen = set()
        for raw in counts:
            line_id = int(raw.get('line_id'))
            line = lines.get(line_id)
            if line is None:
                raise ValidationError('Count line does not belong to this document.')
            qty = _as_int(raw.get('quantity', 0), 'quantity', minimum=0)
            damaged = _as_int(raw.get('damaged_qty', 0), 'damaged_qty', minimum=0)
            if damaged > qty:
                raise ValidationError('Damaged quantity cannot exceed counted quantity.')
            setattr(line, field, qty)
            if field == 'shop_counted_qty':
                line.damaged_qty = damaged
            line.save()
            seen.add(line_id)
        missing = set(lines) - seen
        if missing:
            raise ValidationError('Count every line on this document.')

    @transaction.atomic
    def store_count(self, transfer_id: int, *, counts: list, user=None, request=None) -> StoreTransfer:
        """Store counts outbound lines. Does not move stock yet."""
        transfer = StoreTransfer.objects.select_for_update().get(pk=transfer_id)
        if transfer.kind == StoreTransfer.KIND_RETURN:
            raise ValidationError('Use store count-in for a return.')
        if transfer.status not in (
            StoreTransfer.STATUS_REQUESTED,
            StoreTransfer.STATUS_DRAFT,
            StoreTransfer.STATUS_STORE_COUNTED,
        ):
            raise ValidationError('This document is not waiting for a store count.')
        self._apply_counts(transfer, counts, 'store_counted_qty')
        for line in transfer.lines.all():
            on_hand = _stock_row(line.product, line.variant).quantity
            if line.store_counted_qty > on_hand:
                raise ValidationError('Store cannot count more than store on-hand.')
        transfer.status = StoreTransfer.STATUS_STORE_COUNTED
        transfer.store_counted_by = user
        transfer.store_counted_at = timezone.now()
        transfer.save()
        _audit(request, 'store_count', transfer, {'number': transfer.number})
        return transfer

    @transaction.atomic
    def store_approve(self, transfer_id: int, *, user=None, request=None) -> StoreTransfer:
        """
        Approve a store count. Store qty drops. Shop qty stays. Status becomes
        in transit.
        """
        transfer = StoreTransfer.objects.select_for_update().prefetch_related('lines').get(pk=transfer_id)
        if transfer.status != StoreTransfer.STATUS_STORE_COUNTED:
            raise ValidationError('Count the goods at the store before approving.')
        for line in transfer.lines.all():
            qty = int(line.store_counted_qty)
            if qty <= 0:
                raise ValidationError('Each approved line must have a counted quantity of at least 1.')
            self._apply_store_delta(
                product=line.product,
                variant=line.variant,
                delta=-qty,
                movement_type='dispatch',
                user=user,
                notes=f'Dispatch {transfer.number}',
                reference=transfer.number,
                request=request,
            )
        transfer.status = StoreTransfer.STATUS_IN_TRANSIT
        transfer.store_approved_by = user
        transfer.store_approved_at = timezone.now()
        transfer.save()
        _audit(request, 'store_approve', transfer, {'number': transfer.number})
        return transfer

    @transaction.atomic
    def shop_count(self, transfer_id: int, *, counts: list, user=None, request=None) -> StoreTransfer:
        """Shop counts what arrived. Shop stock does not rise yet."""
        transfer = StoreTransfer.objects.select_for_update().get(pk=transfer_id)
        if transfer.status not in (
            StoreTransfer.STATUS_IN_TRANSIT,
            StoreTransfer.STATUS_SHOP_COUNTED,
        ):
            raise ValidationError('This document is not waiting for a shop count.')
        self._apply_counts(transfer, counts, 'shop_counted_qty')
        transfer.status = StoreTransfer.STATUS_SHOP_COUNTED
        transfer.shop_counted_by = user
        transfer.shop_counted_at = timezone.now()
        transfer.save()
        _audit(request, 'store_shop_count', transfer, {'number': transfer.number})
        return transfer

    @transaction.atomic
    def shop_confirm(self, transfer_id: int, *, user=None, request=None) -> StoreTransfer:
        """
        Shop confirms counted good units. Shop stock rises by those units.
        Short, extra, or damaged stays open for a manager.
        """
        transfer = StoreTransfer.objects.select_for_update().prefetch_related(
            'lines__product', 'lines__variant',
        ).get(pk=transfer_id)
        if transfer.status != StoreTransfer.STATUS_SHOP_COUNTED:
            raise ValidationError('Count what arrived before confirming.')
        variance = False
        for line in transfer.lines.all():
            good = line.good_shop_qty()
            if good > 0:
                from inventory.price_hold import queued_or_live_cost

                intake_cost = queued_or_live_cost(line.product, line.variant)
                self.shop_stock.adjust_stock(
                    product_id=line.product_id,
                    variant_id=line.variant_id,
                    quantity=good,
                    notes=f'Store receive {transfer.number}',
                    user=user,
                    unit_cost=intake_cost if intake_cost > 0 else None,
                    use_catalog_cost=intake_cost <= 0,
                    request=request,
                )
            if line.has_variance():
                variance = True
        transfer.shop_confirmed_by = user
        transfer.shop_confirmed_at = timezone.now()
        transfer.status = (
            StoreTransfer.STATUS_VARIANCE_OPEN if variance else StoreTransfer.STATUS_CLOSED
        )
        transfer.save()
        _audit(request, 'store_shop_confirm', transfer, {'number': transfer.number})
        return transfer

    @transaction.atomic
    def shop_count_out(self, transfer_id: int, *, counts: list, user=None, request=None) -> StoreTransfer:
        """Shop counts units leaving for Store. Shop stock does not drop yet."""
        transfer = StoreTransfer.objects.select_for_update().get(pk=transfer_id)
        if transfer.kind != StoreTransfer.KIND_RETURN:
            raise ValidationError('This document is not a return.')
        if transfer.status not in (
            StoreTransfer.STATUS_RETURN_DRAFT,
            StoreTransfer.STATUS_SHOP_COUNTED_OUT,
        ):
            raise ValidationError('This return is not waiting for a shop count.')
        self._apply_counts(transfer, counts, 'shop_counted_qty')
        for line in transfer.lines.select_related('product', 'variant'):
            if line.good_shop_qty() > _shop_qty(line.product, line.variant):
                raise ValidationError('Shop cannot count out more than shop on-hand.')
        transfer.status = StoreTransfer.STATUS_SHOP_COUNTED_OUT
        transfer.shop_counted_by = user
        transfer.shop_counted_at = timezone.now()
        transfer.save()
        _audit(request, 'store_shop_count_out', transfer, {'number': transfer.number})
        return transfer

    @transaction.atomic
    def shop_confirm_out(self, transfer_id: int, *, user=None, request=None) -> StoreTransfer:
        """Shop confirms return count-out. Shop qty drops. Store qty stays."""
        transfer = StoreTransfer.objects.select_for_update().prefetch_related(
            'lines__product', 'lines__variant',
        ).get(pk=transfer_id)
        if transfer.status != StoreTransfer.STATUS_SHOP_COUNTED_OUT:
            raise ValidationError('Count the goods out of the shop before confirming.')
        for line in transfer.lines.all():
            good = line.good_shop_qty()
            if good <= 0:
                raise ValidationError('Each return line must send at least 1 good unit.')
            self.shop_stock.adjust_stock(
                product_id=line.product_id,
                variant_id=line.variant_id,
                quantity=-good,
                notes=f'Store return {transfer.number}',
                user=user,
                request=request,
            )
        transfer.shop_confirmed_by = user
        transfer.shop_confirmed_at = timezone.now()
        transfer.status = StoreTransfer.STATUS_RETURN_IN_TRANSIT
        transfer.save()
        _audit(request, 'store_shop_confirm_out', transfer, {'number': transfer.number})
        return transfer

    @transaction.atomic
    def store_count_in(self, transfer_id: int, *, counts: list, user=None, request=None) -> StoreTransfer:
        """Store counts a return that arrived. Store qty does not rise yet."""
        transfer = StoreTransfer.objects.select_for_update().get(pk=transfer_id)
        if transfer.status not in (
            StoreTransfer.STATUS_RETURN_IN_TRANSIT,
            StoreTransfer.STATUS_STORE_COUNTED_IN,
        ):
            raise ValidationError('This return is not waiting for a store count.')
        self._apply_counts(transfer, counts, 'store_counted_qty')
        transfer.status = StoreTransfer.STATUS_STORE_COUNTED_IN
        transfer.store_counted_by = user
        transfer.store_counted_at = timezone.now()
        transfer.save()
        _audit(request, 'store_count_in', transfer, {'number': transfer.number})
        return transfer

    @transaction.atomic
    def store_confirm_in(self, transfer_id: int, *, user=None, request=None) -> StoreTransfer:
        """Store confirms return count-in. Store qty rises by counted units."""
        transfer = StoreTransfer.objects.select_for_update().prefetch_related(
            'lines__product', 'lines__variant',
        ).get(pk=transfer_id)
        if transfer.status != StoreTransfer.STATUS_STORE_COUNTED_IN:
            raise ValidationError('Count the return at the store before confirming.')
        variance = False
        for line in transfer.lines.all():
            qty = int(line.store_counted_qty)
            if qty > 0:
                self._apply_store_delta(
                    product=line.product,
                    variant=line.variant,
                    delta=qty,
                    movement_type='return_in',
                    user=user,
                    notes=f'Return in {transfer.number}',
                    reference=transfer.number,
                    request=request,
                )
            if line.has_variance():
                variance = True
        transfer.store_approved_by = user
        transfer.store_approved_at = timezone.now()
        transfer.status = (
            StoreTransfer.STATUS_VARIANCE_OPEN if variance else StoreTransfer.STATUS_CLOSED
        )
        transfer.save()
        _audit(request, 'store_confirm_in', transfer, {'number': transfer.number})
        return transfer

    @transaction.atomic
    def settle_variance(self, transfer_id: int, *, notes: str = '', user=None, request=None) -> StoreTransfer:
        """Manager closes an open variance. Stock already moved by counted qty."""
        transfer = StoreTransfer.objects.select_for_update().get(pk=transfer_id)
        if transfer.status != StoreTransfer.STATUS_VARIANCE_OPEN:
            raise ValidationError('This document has no open variance.')
        if notes:
            transfer.notes = (transfer.notes + '\n' + notes).strip()
        transfer.status = StoreTransfer.STATUS_CLOSED
        transfer.settled_by = user
        transfer.settled_at = timezone.now()
        transfer.save()
        _audit(request, 'store_settle', transfer, {'number': transfer.number})
        return transfer

    def report(self) -> dict:
        """
        Store vs shop snapshot.

        Returns:
            Totals for store qty, shop qty, in transit, waiting requests,
            open variance documents, and slow shop stock (shop qty > 0 and
            store qty is 0, or shop above its low-stock threshold while
            store is low). Caps line lists at 200 rows.
        """
        all_rows = self._catalog_rows()
        store_total = sum(r['store_qty'] for r in all_rows)
        shop_total = sum(r['shop_qty'] for r in all_rows)
        transit_total = sum(r['in_transit'] for r in all_rows)
        waiting = StoreTransfer.objects.filter(
            status=StoreTransfer.STATUS_REQUESTED,
        ).count()
        variance = StoreTransfer.objects.filter(
            status=StoreTransfer.STATUS_VARIANCE_OPEN,
        ).count()
        slow = [
            r for r in all_rows
            if r['shop_qty'] > r['low_stock_threshold'] and r['store_qty'] <= r['low_stock_threshold']
        ][:LINE_MAX]
        return {
            'store_qty': store_total,
            'shop_qty': shop_total,
            'in_transit': transit_total,
            'company_qty': store_total + shop_total + transit_total,
            'requests_waiting': waiting,
            'variance_open': variance,
            'slow_shop_stock': slow,
            'lines': all_rows[:LINE_MAX],
        }
