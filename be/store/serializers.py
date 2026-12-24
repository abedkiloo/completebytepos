"""Request and response shapes for the Store warehouse API."""

from rest_framework import serializers

from store.models import StoreMovement, StoreTransfer, StoreTransferLine


class StoreReceiveSerializer(serializers.Serializer):
    """Purchase or opening count into Store. Quantity 1–1_000_000."""

    product_id = serializers.IntegerField(min_value=1)
    variant_id = serializers.IntegerField(min_value=1, required=False, allow_null=True)
    quantity = serializers.IntegerField(min_value=1, max_value=1_000_000)
    unit_cost = serializers.DecimalField(
        max_digits=10, decimal_places=2, required=False, allow_null=True,
    )
    notes = serializers.CharField(required=False, allow_blank=True, default='')
    reference = serializers.CharField(required=False, allow_blank=True, default='')
    opening = serializers.BooleanField(required=False, default=False)


class StoreAdjustSerializer(serializers.Serializer):
    """Signed Store adjustment. Quantity cannot be 0."""

    product_id = serializers.IntegerField(min_value=1)
    variant_id = serializers.IntegerField(min_value=1, required=False, allow_null=True)
    quantity = serializers.IntegerField(min_value=-1_000_000, max_value=1_000_000)
    notes = serializers.CharField(required=False, allow_blank=True, default='')

    def validate_quantity(self, value):
        if value == 0:
            raise serializers.ValidationError('Adjustment quantity must be non-zero')
        return value


class StoreLineInputSerializer(serializers.Serializer):
    """One product line when creating a request, send, or return."""

    product_id = serializers.IntegerField(min_value=1)
    variant_id = serializers.IntegerField(min_value=1, required=False, allow_null=True)
    quantity = serializers.IntegerField(min_value=1, max_value=1_000_000)


class StoreTransferCreateSerializer(serializers.Serializer):
    """Create a request, send, or return. 1–200 lines."""

    notes = serializers.CharField(required=False, allow_blank=True, default='')
    lines = StoreLineInputSerializer(many=True)

    def validate_lines(self, value):
        if not value:
            raise serializers.ValidationError('Add at least one product line.')
        if len(value) > 200:
            raise serializers.ValidationError('A document can have at most 200 lines.')
        return value


class StoreCountLineSerializer(serializers.Serializer):
    """One counted line. Quantity 0–1_000_000. Damaged cannot exceed counted."""

    line_id = serializers.IntegerField(min_value=1)
    quantity = serializers.IntegerField(min_value=0, max_value=1_000_000)
    damaged_qty = serializers.IntegerField(
        min_value=0, max_value=1_000_000, required=False, default=0,
    )


class StoreCountSerializer(serializers.Serializer):
    """Count payload for store or shop."""

    counts = StoreCountLineSerializer(many=True)


class StoreSettleSerializer(serializers.Serializer):
    """Optional note when a manager closes variance."""

    notes = serializers.CharField(required=False, allow_blank=True, default='')


class StoreTransferLineSerializer(serializers.ModelSerializer):
    """Read model for a transfer line, including live store and shop qty."""

    product_name = serializers.SerializerMethodField()
    variant_label = serializers.SerializerMethodField()
    sku = serializers.SerializerMethodField()
    store_qty = serializers.SerializerMethodField()
    shop_qty = serializers.SerializerMethodField()

    class Meta:
        model = StoreTransferLine
        fields = [
            'id', 'product', 'variant', 'product_name', 'variant_label', 'sku',
            'requested_qty', 'store_counted_qty', 'shop_counted_qty',
            'damaged_qty', 'notes', 'store_qty', 'shop_qty',
        ]

    def get_product_name(self, obj):
        """Shop catalog name, including size/colour when the line is a variant."""
        from store.services import _catalog_name

        return _catalog_name(obj.product, obj.variant if obj.variant_id else None)

    def get_variant_label(self, obj):
        """Size/colour label, or empty when the product has no sizes."""
        from store.services import _variant_label

        return _variant_label(obj.variant if obj.variant_id else None)

    def get_sku(self, obj):
        if obj.variant_id:
            return obj.variant.sku
        return obj.product.sku

    def get_store_qty(self, obj):
        from store.models import StoreStock

        key = int(obj.variant_id or 0)
        row = StoreStock.objects.filter(product=obj.product, variant_key=key).first()
        return int(row.quantity) if row else 0

    def get_shop_qty(self, obj):
        if obj.variant_id:
            return int(obj.variant.stock_quantity or 0)
        return int(obj.product.stock_quantity or 0)


class StoreTransferSerializer(serializers.ModelSerializer):
    """Read model for a numbered Store transfer."""

    lines = StoreTransferLineSerializer(many=True, read_only=True)
    created_by_name = serializers.SerializerMethodField()

    class Meta:
        model = StoreTransfer
        fields = [
            'id', 'number', 'kind', 'status', 'notes', 'lines',
            'created_by', 'created_by_name',
            'store_counted_by', 'store_counted_at',
            'store_approved_by', 'store_approved_at',
            'shop_counted_by', 'shop_counted_at',
            'shop_confirmed_by', 'shop_confirmed_at',
            'settled_by', 'settled_at',
            'created_at', 'updated_at',
        ]

    def get_created_by_name(self, obj):
        user = obj.created_by
        if user is None:
            return ''
        return user.get_full_name() or user.username


class StoreMovementSerializer(serializers.ModelSerializer):
    """Read model for a Store ledger row."""

    product_name = serializers.CharField(source='product.name', read_only=True)

    class Meta:
        model = StoreMovement
        fields = [
            'id', 'product', 'variant', 'product_name', 'movement_type',
            'quantity', 'unit_cost', 'stock_before', 'stock_after',
            'reference', 'notes', 'user', 'created_at',
        ]
