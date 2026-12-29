from decimal import Decimal

from django.contrib.auth.models import User
from django.core.exceptions import ValidationError
from django.core.validators import MinValueValidator
from django.db import models, transaction
from django.db.models import F, Q

from products.models import Product, ProductVariant


class StockMovement(models.Model):
    """Inventory movements (add/remove stock)"""
    MOVEMENT_TYPES = [
        ('sale', 'Sale'),
        ('purchase', 'Purchase'),
        ('adjustment', 'Adjustment'),
        ('return', 'Return'),
        ('damage', 'Damage'),
        ('transfer', 'Transfer'),
        ('waste', 'Waste'),
        ('expired', 'Expired'),
    ]

    branch = models.ForeignKey(
        'settings.Branch',
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name='stock_movements',
        help_text='Branch where stock movement occurred'
    )
    product = models.ForeignKey(
        Product, 
        on_delete=models.CASCADE,
        related_name='stock_movements'
    )
    variant = models.ForeignKey(
        ProductVariant,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='stock_movements',
        help_text='Product variant if applicable'
    )
    movement_type = models.CharField(max_length=20, choices=MOVEMENT_TYPES)
    quantity = models.IntegerField()  # Positive for add, negative for remove
    unit_cost = models.DecimalField(
        max_digits=10, 
        decimal_places=2, 
        null=True, 
        blank=True,
        help_text='Cost per unit for this movement'
    )
    total_cost = models.DecimalField(
        max_digits=10, 
        decimal_places=2, 
        null=True, 
        blank=True,
        help_text='Total cost for this movement'
    )
    reference = models.CharField(max_length=100, blank=True)  # Sale number, PO number, etc.
    notes = models.TextField(blank=True)
    stock_before = models.IntegerField(
        null=True,
        blank=True,
        help_text='On-hand quantity immediately before this movement was applied',
    )
    stock_after = models.IntegerField(
        null=True,
        blank=True,
        help_text='On-hand quantity immediately after this movement was applied',
    )
    user = models.ForeignKey(
        User, 
        on_delete=models.SET_NULL, 
        null=True,
        related_name='stock_movements'
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['product', 'created_at']),
            models.Index(fields=['movement_type', 'created_at']),
            models.Index(fields=['created_at']),
        ]

    def __str__(self):
        sign = '+' if self.quantity > 0 else ''
        return f"{self.product.name} - {self.movement_type} - {sign}{self.quantity}"

    # Fields whose updates must NOT re-apply a stock side-effect.
    # When `model.save(update_fields=...)` is called with a subset of these,
    # we treat the save as pure metadata and skip stock mutation.
    METADATA_ONLY_FIELDS = frozenset({'notes', 'reference'})

    def save(self, *args, **kwargs):
        # Calculate total cost if unit_cost is provided
        if self.unit_cost and not self.total_cost:
            self.total_cost = abs(self.quantity) * self.unit_cost

        # Stock side-effect runs on CREATE only. Later saves (notes, reference,
        # created_at backfills, undo markers) must not re-apply the delta —
        # that made historical After values look frozen and could double-count.
        is_create = self._state.adding
        update_fields = kwargs.get('update_fields')
        skip_stock_update = bool(
            update_fields
            and set(update_fields).issubset(self.METADATA_ONLY_FIELDS)
        )

        super().save(*args, **kwargs)

        if skip_stock_update or not is_create:
            return

        self._apply_stock_effect()

    def _stock_delta(self) -> int:
        """
        Signed change this movement applies to the target stock_quantity.
        Positive = adds stock, negative = removes stock.
        """
        mt = self.movement_type
        if mt in ('sale', 'damage', 'waste', 'expired'):
            return -abs(self.quantity)
        if mt in ('purchase', 'return'):
            return abs(self.quantity)
        if mt in ('adjustment', 'transfer'):
            # Caller-controlled sign: positive adds, negative removes.
            return int(self.quantity)
        # Unknown movement types default to a stock-removing effect to be safe.
        return -abs(self.quantity)

    def _allow_negative_stock_for_sale(self) -> bool:
        """When sales stock validation is off, sale movements may drive qty below zero."""
        if self.movement_type != 'sale':
            return False
        from sales.module_settings import sales_validate_stock_before_sale

        return not sales_validate_stock_before_sale()

    def _apply_stock_effect(self):
        """
        Atomically apply this movement's effect to the target Product or
        ProductVariant row.

        Uses ``select_for_update()`` so concurrent sales of the same SKU
        serialise on that row (real row-level locks on PostgreSQL; a no-op on
        SQLite, which already serialises writes at the DB level).

        Raises ``ValidationError`` if the result would leave stock negative
        — the caller's surrounding ``@transaction.atomic`` rolls back, so the
        ledger row that was just inserted is undone along with any other work
        done in the same transaction (e.g. the parent Sale).

        This is the single source of truth for stock_quantity mutations.
        No other code path should write to Product.stock_quantity or
        ProductVariant.stock_quantity directly.
        """
        delta = self._stock_delta()

        # Run the locked read + checked write in a savepoint so a negative-stock
        # ValidationError rolls back cleanly inside an outer atomic block.
        with transaction.atomic():
            if self.variant_id:
                locked = ProductVariant.objects.select_for_update().get(pk=self.variant_id)
                before = int(locked.stock_quantity or 0)
                if not locked.product.track_stock or delta == 0:
                    self._persist_snapshot(before, before)
                    return
                if not self._allow_negative_stock_for_sale():
                    self._guard_negative(before, delta, str(locked))
                update_kwargs = {'stock_quantity': F('stock_quantity') + delta}
                if (
                    self.movement_type in ('purchase', 'adjustment')
                    and self.unit_cost
                    and delta > 0
                    and not self._layers_enabled()
                ):
                    update_kwargs['cost'] = self._weighted_average_cost(
                        old_qty=before,
                        old_cost=locked.cost if locked.cost is not None else locked.product.cost,
                        added_qty=delta,
                        added_unit_cost=self.unit_cost,
                    )
                ProductVariant.objects.filter(pk=self.variant_id).update(**update_kwargs)
                self._persist_snapshot(before, before + delta)
                if before + delta == 0:
                    from inventory.price_hold import apply_queued_prices_if_empty

                    apply_queued_prices_if_empty(
                        product_id=self.product_id,
                        variant_id=self.variant_id,
                    )
                product = locked.product
                if product.has_variants and product.track_stock:
                    from products.stock_utils import sync_product_stock_from_variants

                    sync_product_stock_from_variants(product)
            else:
                locked = Product.objects.select_for_update().get(pk=self.product_id)
                before = int(locked.stock_quantity or 0)
                if not locked.track_stock or delta == 0:
                    self._persist_snapshot(before, before)
                    return
                if not self._allow_negative_stock_for_sale():
                    self._guard_negative(before, delta, locked.name)
                update_kwargs = {'stock_quantity': F('stock_quantity') + delta}
                if (
                    self.movement_type in ('purchase', 'adjustment')
                    and self.unit_cost
                    and delta > 0
                    and not self._layers_enabled()
                ):
                    update_kwargs['cost'] = self._weighted_average_cost(
                        old_qty=before,
                        old_cost=locked.cost,
                        added_qty=delta,
                        added_unit_cost=self.unit_cost,
                    )
                Product.objects.filter(pk=self.product_id).update(**update_kwargs)
                self._persist_snapshot(before, before + delta)
                if before + delta == 0:
                    from inventory.price_hold import apply_queued_prices_if_empty

                    apply_queued_prices_if_empty(product_id=self.product_id)

    def _persist_snapshot(self, before: int, after: int) -> None:
        """Store running-balance snapshots without re-entering ``save()``."""
        self.stock_before = before
        self.stock_after = after
        if self.pk:
            type(self).objects.filter(pk=self.pk).update(
                stock_before=before,
                stock_after=after,
            )

    @staticmethod
    def _guard_negative(current_qty: int, delta: int, target_label: str) -> None:
        """Raise if applying ``delta`` to ``current_qty`` would go below zero."""
        if current_qty + delta < 0:
            raise ValidationError(
                f"Insufficient stock for {target_label}. "
                f"Available: {current_qty}, requested change: {delta}."
            )

    @staticmethod
    def _layers_enabled() -> bool:
        from inventory.module_settings import inventory_enable_stock_layers

        return inventory_enable_stock_layers()

    @staticmethod
    def _weighted_average_cost(*, old_qty, old_cost, added_qty, added_unit_cost):
        """Compute a weighted-average cost basis after adding stock at a new unit cost."""
        old_cost = Decimal(str(old_cost or 0))
        unit_cost = Decimal(str(added_unit_cost))
        old_qty = Decimal(str(old_qty))
        added_qty = Decimal(str(added_qty))
        total_qty = old_qty + added_qty
        if total_qty == 0:
            return unit_cost
        return ((old_qty * old_cost) + (added_qty * unit_cost)) / total_qty


class StockLayer(models.Model):
    """
    One intake of stock with its own cost and selling price.

    Sales drain layers FIFO by ``received_at``. Catalog product/variant
    price and cost mirror the oldest open layer.
    """

    product = models.ForeignKey(
        Product,
        on_delete=models.CASCADE,
        related_name='stock_layers',
    )
    variant = models.ForeignKey(
        ProductVariant,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='stock_layers',
    )
    qty_received = models.PositiveIntegerField()
    qty_remaining = models.PositiveIntegerField()
    unit_cost = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        validators=[MinValueValidator(0)],
    )
    unit_sell_price = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        validators=[MinValueValidator(0)],
    )
    unit_mrp = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(0)],
        help_text='MRP for this delivery. Empty keeps the product MRP.',
    )
    sale_price_pending = models.BooleanField(
        default=False,
        help_text='True when this delivery was marked new price and the selling price is not set yet.',
    )
    received_at = models.DateTimeField(db_index=True)
    source_movement = models.ForeignKey(
        StockMovement,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='created_layers',
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['received_at', 'id']
        indexes = [
            models.Index(fields=['product', 'variant', 'received_at']),
            models.Index(fields=['product', 'qty_remaining']),
        ]

    def __str__(self):
        label = self.product.name
        if self.variant_id:
            label = f'{label} / {self.variant_id}'
        return f'{label}: {self.qty_remaining}/{self.qty_received} @ {self.unit_cost}'


class StockCheckpoint(models.Model):
    """
    Repeating stock-at-hand count. When block_sales is True, included SKUs
    cannot be sold until counted. Closing marks a reporting baseline.
    """

    STATUS_OPEN = 'open'
    STATUS_CLOSED = 'closed'
    STATUS_CANCELLED = 'cancelled'
    STATUS_CHOICES = [
        (STATUS_OPEN, 'Open'),
        (STATUS_CLOSED, 'Closed'),
        (STATUS_CANCELLED, 'Cancelled'),
    ]

    title = models.CharField(max_length=200)
    status = models.CharField(
        max_length=20,
        choices=STATUS_CHOICES,
        default=STATUS_OPEN,
        db_index=True,
    )
    block_sales = models.BooleanField(
        default=True,
        help_text='When True, pending lines cannot be sold until counted.',
    )
    notes = models.TextField(blank=True)
    opened_at = models.DateTimeField(auto_now_add=True, db_index=True)
    opened_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='stock_checkpoints_opened',
    )
    closed_at = models.DateTimeField(null=True, blank=True, db_index=True)
    closed_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='stock_checkpoints_closed',
    )

    class Meta:
        ordering = ['-opened_at']
        indexes = [
            models.Index(fields=['status', 'opened_at']),
            models.Index(fields=['status', 'closed_at']),
        ]

    def __str__(self):
        return f'{self.title} ({self.status})'


class StockCheckpointLine(models.Model):
    STATUS_PENDING = 'pending'
    STATUS_COUNTED = 'counted'
    STATUS_CHOICES = [
        (STATUS_PENDING, 'Pending'),
        (STATUS_COUNTED, 'Counted'),
    ]

    checkpoint = models.ForeignKey(
        StockCheckpoint,
        on_delete=models.CASCADE,
        related_name='lines',
    )
    product = models.ForeignKey(
        Product,
        on_delete=models.CASCADE,
        related_name='stock_checkpoint_lines',
    )
    variant = models.ForeignKey(
        ProductVariant,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='stock_checkpoint_lines',
    )
    system_qty_at_open = models.IntegerField(default=0)
    counted_qty = models.IntegerField(null=True, blank=True)
    unit_cost_snapshot = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=Decimal('0.00'),
    )
    status = models.CharField(
        max_length=20,
        choices=STATUS_CHOICES,
        default=STATUS_PENDING,
        db_index=True,
    )
    counted_at = models.DateTimeField(null=True, blank=True)
    counted_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='stock_checkpoint_lines_counted',
    )
    movement = models.ForeignKey(
        StockMovement,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='checkpoint_lines',
    )

    class Meta:
        ordering = ['product__name', 'id']
        constraints = [
            models.UniqueConstraint(
                fields=['checkpoint', 'product', 'variant'],
                condition=Q(variant__isnull=False),
                name='uniq_checkpoint_product_variant',
            ),
            models.UniqueConstraint(
                fields=['checkpoint', 'product'],
                condition=Q(variant__isnull=True),
                name='uniq_checkpoint_product_no_variant',
            ),
        ]
        indexes = [
            models.Index(fields=['status', 'product']),
            models.Index(fields=['checkpoint', 'status']),
        ]

    def __str__(self):
        label = self.product.name
        if self.variant_id:
            label = f'{label} / {self.variant_id}'
        return f'{label} @ {self.checkpoint_id} ({self.status})'
