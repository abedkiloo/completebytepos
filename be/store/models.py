"""
Warehouse Store balances, ledger rows, and two-count transfer documents.

Shop sellable quantity stays on ``Product`` / ``ProductVariant.stock_quantity``.
Store quantity lives on ``StoreStock`` and is never mixed into shop stock.
"""

from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models

from products.models import Product, ProductVariant


class StoreStock(models.Model):
    """
    On-hand warehouse quantity for one product or variant.

    Unique per ``(product, variant)``. ``variant`` is null for products with
    no sizes. Quantity is never negative.
    """

    product = models.ForeignKey(
        Product,
        on_delete=models.CASCADE,
        related_name='store_stock_rows',
    )
    variant = models.ForeignKey(
        ProductVariant,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='store_stock_rows',
    )
    quantity = models.IntegerField(default=0, validators=[MinValueValidator(0)])
    unit_cost = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=0,
        validators=[MinValueValidator(0)],
        help_text='Cost of the warehouse pieces currently on hand.',
    )
    queued_cost = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(0)],
        help_text='Cost waiting until current Store quantity finishes.',
    )
    variant_key = models.IntegerField(
        default=0,
        help_text='Variant PK, or 0 when the product has no sizes. Used for uniqueness.',
    )
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=['product', 'variant_key'],
                name='store_stock_product_variant_key_uniq',
            ),
        ]
        indexes = [
            models.Index(fields=['product', 'variant']),
        ]

    def save(self, *args, **kwargs):
        self.variant_key = int(self.variant_id or 0)
        super().save(*args, **kwargs)

    def __str__(self):
        label = self.variant.sku if self.variant_id else self.product.sku
        return f'{label}: {self.quantity}'


class StoreMovement(models.Model):
    """
    Warehouse ledger row. Create-only; do not edit quantity after insert.

    Types: purchase, opening, dispatch, return_in, adjustment.
    """

    MOVEMENT_TYPES = [
        ('purchase', 'Purchase'),
        ('opening', 'Opening'),
        ('dispatch', 'Dispatch'),
        ('return_in', 'Return in'),
        ('adjustment', 'Adjustment'),
    ]

    product = models.ForeignKey(
        Product, on_delete=models.CASCADE, related_name='store_movements',
    )
    variant = models.ForeignKey(
        ProductVariant,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='store_movements',
    )
    movement_type = models.CharField(max_length=20, choices=MOVEMENT_TYPES)
    quantity = models.IntegerField()
    unit_cost = models.DecimalField(
        max_digits=10, decimal_places=2, null=True, blank=True,
    )
    stock_before = models.IntegerField(null=True, blank=True)
    stock_after = models.IntegerField(null=True, blank=True)
    reference = models.CharField(max_length=100, blank=True)
    notes = models.TextField(blank=True)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        related_name='store_movements',
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f'{self.movement_type} {self.quantity}'


class StoreTransfer(models.Model):
    """
    Numbered two-count document: shop request, store send, or shop return.

    In transit means store (or shop) qty already moved and the other side
    has not confirmed yet.
    """

    KIND_REQUEST = 'request'
    KIND_SEND = 'send'
    KIND_RETURN = 'return'
    KIND_CHOICES = [
        (KIND_REQUEST, 'Shop request'),
        (KIND_SEND, 'Store send'),
        (KIND_RETURN, 'Return to store'),
    ]

    STATUS_REQUESTED = 'requested'
    STATUS_DRAFT = 'draft'
    STATUS_STORE_COUNTED = 'store_counted'
    STATUS_IN_TRANSIT = 'in_transit'
    STATUS_SHOP_COUNTED = 'shop_counted'
    STATUS_RETURN_DRAFT = 'return_draft'
    STATUS_SHOP_COUNTED_OUT = 'shop_counted_out'
    STATUS_RETURN_IN_TRANSIT = 'return_in_transit'
    STATUS_STORE_COUNTED_IN = 'store_counted_in'
    STATUS_CONFIRMED = 'confirmed'
    STATUS_VARIANCE_OPEN = 'variance_open'
    STATUS_CLOSED = 'closed'
    STATUS_CHOICES = [
        (STATUS_REQUESTED, 'Requested'),
        (STATUS_DRAFT, 'Draft'),
        (STATUS_STORE_COUNTED, 'Store counted'),
        (STATUS_IN_TRANSIT, 'In transit'),
        (STATUS_SHOP_COUNTED, 'Shop counted'),
        (STATUS_RETURN_DRAFT, 'Return draft'),
        (STATUS_SHOP_COUNTED_OUT, 'Shop counted out'),
        (STATUS_RETURN_IN_TRANSIT, 'Return in transit'),
        (STATUS_STORE_COUNTED_IN, 'Store counted in'),
        (STATUS_CONFIRMED, 'Confirmed'),
        (STATUS_VARIANCE_OPEN, 'Variance open'),
        (STATUS_CLOSED, 'Closed'),
    ]

    number = models.CharField(max_length=20, unique=True, db_index=True)
    kind = models.CharField(max_length=16, choices=KIND_CHOICES)
    status = models.CharField(max_length=24, choices=STATUS_CHOICES, db_index=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        related_name='store_transfers_created',
    )
    store_counted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='store_transfers_store_counted',
    )
    store_counted_at = models.DateTimeField(null=True, blank=True)
    store_approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='store_transfers_store_approved',
    )
    store_approved_at = models.DateTimeField(null=True, blank=True)
    shop_counted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='store_transfers_shop_counted',
    )
    shop_counted_at = models.DateTimeField(null=True, blank=True)
    shop_confirmed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='store_transfers_shop_confirmed',
    )
    shop_confirmed_at = models.DateTimeField(null=True, blank=True)
    settled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='store_transfers_settled',
    )
    settled_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f'{self.number} {self.kind} {self.status}'


class StoreTransferLine(models.Model):
    """
    One product line on a Store transfer.

    Requested, store-counted, shop-counted, and damaged quantities are
    integers ≥ 0. Shop confirm uses counted good units, not sent qty.
    """

    transfer = models.ForeignKey(
        StoreTransfer, on_delete=models.CASCADE, related_name='lines',
    )
    product = models.ForeignKey(
        Product, on_delete=models.CASCADE, related_name='store_transfer_lines',
    )
    variant = models.ForeignKey(
        ProductVariant,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='store_transfer_lines',
    )
    requested_qty = models.IntegerField(default=0, validators=[MinValueValidator(0)])
    store_counted_qty = models.IntegerField(default=0, validators=[MinValueValidator(0)])
    shop_counted_qty = models.IntegerField(default=0, validators=[MinValueValidator(0)])
    damaged_qty = models.IntegerField(default=0, validators=[MinValueValidator(0)])
    notes = models.CharField(max_length=200, blank=True)

    class Meta:
        indexes = [
            models.Index(fields=['transfer', 'product']),
        ]

    def good_shop_qty(self) -> int:
        """
        Counted shop units that may enter or leave shop stock.

        Returns:
            ``shop_counted_qty - damaged_qty``, never below 0.
        """
        return max(0, int(self.shop_counted_qty) - int(self.damaged_qty))

    def has_variance(self) -> bool:
        """
        True when counted good units differ from store counted qty, or any
        units are damaged.
        """
        if self.transfer.kind == StoreTransfer.KIND_RETURN:
            return (
                self.good_shop_qty() != int(self.store_counted_qty)
                or int(self.damaged_qty) > 0
            )
        return (
            self.good_shop_qty() != int(self.store_counted_qty)
            or int(self.damaged_qty) > 0
        )
