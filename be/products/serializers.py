from rest_framework import serializers
from products.stock_utils import apply_catalog_variant_representation
from .models import Category, Product, Size, Color, ProductVariant, UnitOfMeasure
from utils.field_types import integer_error_messages, money_error_messages
from decimal import Decimal


def _map_selling_price_fields(data):
    """Accept ``selling_price`` from clients; store on ``price`` column."""
    if not hasattr(data, 'copy'):
        data = dict(data)
    else:
        data = data.copy()
    if 'selling_price' in data and data.get('selling_price') not in (None, ''):
        data['price'] = data['selling_price']
    return data


def _coerce_boolish(value):
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in ('true', '1', 'yes')
    return bool(value)


def _price_cost_validation_errors(submitted_keys, price, cost, *, reveal_cost=True):
    """Return field-keyed errors when selling price is below cost."""
    if reveal_cost:
        detail = (
            f'Selling price ({price}) must be greater than or equal to cost ({cost}). '
            'Increase the selling price or reduce the cost.'
        )
    else:
        detail = (
            'Selling price must be at least the cost. '
            'Increase the selling price.'
        )
    cost_changed = 'cost' in submitted_keys
    price_changed = 'price' in submitted_keys or 'selling_price' in submitted_keys
    if cost_changed and not price_changed:
        return {'cost': detail}
    return {'price': detail, 'selling_price': detail}


def _apply_product_financial_defaults(data, *, instance=None):
    """
    ``Product.price`` is NOT NULL — default omitted values on create.
    On partial update, drop explicit nulls so we do not clear existing amounts.
    """
    from decimal import Decimal

    zero = Decimal('0')
    if instance is None:
        for field in ('price', 'mrp', 'cost'):
            if data.get(field) is None:
                data[field] = zero
        return data
    for field in ('price', 'mrp', 'cost'):
        if field in data and data[field] is None:
            data.pop(field)
    return data


class SizeSerializer(serializers.ModelSerializer):
    """Serializer for Size model"""
    class Meta:
        model = Size
        fields = ['id', 'name', 'code', 'display_order', 'is_active']
        read_only_fields = ['created_at', 'updated_at']


class ColorSerializer(serializers.ModelSerializer):
    """Serializer for Color model"""
    class Meta:
        model = Color
        fields = ['id', 'name', 'hex_code', 'is_active']
        read_only_fields = ['created_at', 'updated_at']


class UnitOfMeasureSerializer(serializers.ModelSerializer):
    class Meta:
        model = UnitOfMeasure
        fields = [
            'id', 'code', 'label', 'is_active', 'display_order',
            'created_at', 'updated_at',
        ]
        read_only_fields = ['created_at', 'updated_at']

    def validate_code(self, value):
        from products.units import normalize_unit_code

        code = normalize_unit_code(value)
        if not code:
            raise serializers.ValidationError('Unit code is required.')
        return code

    def create(self, validated_data):
        from products.units import create_unit

        return create_unit(validated_data['code'], validated_data['label'])


class ProductVariantListSerializer(serializers.ListSerializer):
    """Allow partial nested variant dicts (by id) on product create/update."""

    def to_internal_value(self, data):
        if not isinstance(data, list):
            raise serializers.ValidationError('Expected a list of variant objects.')

        ret = []
        errors = []
        for item in data:
            if not isinstance(item, dict):
                errors.append('Each variant entry must be an object.')
                continue
            instance = None
            variant_id = item.get('id')
            if variant_id:
                try:
                    instance = ProductVariant.objects.get(pk=int(variant_id))
                except (ProductVariant.DoesNotExist, ValueError, TypeError):
                    instance = None
            child = ProductVariantSerializer(
                instance=instance,
                data=item,
                partial=instance is not None,
                context=self.context,
            )
            try:
                ret.append(child.run_validation(item))
            except serializers.ValidationError as exc:
                errors.append(exc.detail)

        if errors:
            raise serializers.ValidationError(errors)
        return ret


def _validate_nested_variant_writes(data, context):
    """Accept nested variant dicts on product writes; validated when saved."""
    if data is None:
        return None
    if not isinstance(data, list):
        raise serializers.ValidationError('Expected a list of variant objects.')

    cleaned = []
    for item in data:
        if not isinstance(item, dict):
            raise serializers.ValidationError('Each variant entry must be an object.')
        cleaned.append(dict(item))
    return cleaned


class ProductVariantsField(serializers.Field):
    """Read nested variants; validate writes without requiring parent product on each row."""

    def get_attribute(self, instance):
        return instance.variants.all()

    def to_representation(self, value):
        if value is None:
            return []
        return ProductVariantSerializer(value, many=True, context=self.context).data

    def to_internal_value(self, data):
        return _validate_nested_variant_writes(data, self.context)


class ProductVariantSerializer(serializers.ModelSerializer):
    """Serializer for ProductVariant model"""
    product = serializers.PrimaryKeyRelatedField(
        queryset=Product.objects.all(),
        required=False,
        allow_null=True,
    )
    size_name = serializers.CharField(source='size.name', read_only=True)
    size_code = serializers.CharField(source='size.code', read_only=True)
    color_name = serializers.CharField(source='color.name', read_only=True)
    color_hex = serializers.CharField(source='color.hex_code', read_only=True)
    selling_price = serializers.DecimalField(
        source='price',
        max_digits=10,
        decimal_places=2,
        required=False,
        allow_null=True,
        min_value=Decimal('0'),
        error_messages=money_error_messages(allow_zero=True),
    )
    effective_price = serializers.DecimalField(max_digits=10, decimal_places=2, read_only=True)
    effective_mrp = serializers.DecimalField(max_digits=10, decimal_places=2, read_only=True)
    effective_cost = serializers.DecimalField(max_digits=10, decimal_places=2, read_only=True)
    is_low_stock = serializers.BooleanField(read_only=True)
    
    class Meta:
        model = ProductVariant
        list_serializer_class = ProductVariantListSerializer
        fields = [
            'id', 'product', 'size', 'size_name', 'size_code',
            'color', 'color_name', 'color_hex',
            'sku', 'barcode', 'mrp', 'price', 'selling_price', 'cost',
            'queued_price', 'queued_cost',
            'effective_price', 'effective_mrp', 'effective_cost',
            'stock_quantity', 'low_stock_threshold',
            'is_low_stock', 'is_active',
            'created_at', 'updated_at'
        ]
        # NOTE: ``sku`` is intentionally writable. Clients may supply their
        # own SKU convention (e.g. ``DRINK-COKE-500ML-L``). The model's
        # ``save()`` auto-generates a UUID-based SKU only when none is
        # supplied. Making ``sku`` read-only would silently drop the user's
        # value AND disable the duplicate-SKU validator below.
        read_only_fields = ['created_at', 'updated_at', 'queued_price', 'queued_cost']
        extra_kwargs = {
            'sku': {'required': False, 'allow_blank': True},
            'price': {
                'required': False,
                'allow_null': True,
                'min_value': Decimal('0'),
                'error_messages': money_error_messages(allow_zero=True),
            },
            'product': {'required': False},
            'size': {'required': False},
            'color': {'required': False},
        }

    def _variant_display_label(self):
        if self.instance is None:
            return 'variant'
        parts = []
        if getattr(self.instance.size, 'name', None):
            parts.append(self.instance.size.name)
        if getattr(self.instance.color, 'name', None):
            parts.append(self.instance.color.name)
        if parts:
            return ' / '.join(parts)
        return self.instance.sku or 'variant'

    def validate(self, data):
        request = self.context.get('request')
        user = getattr(request, 'user', None) if request is not None else None
        from products.catalog_access import user_is_super_admin

        if (
            user is not None
            and getattr(user, 'is_authenticated', False)
            and not user_is_super_admin(user)
        ):
            if self.instance is not None:
                data.pop('cost', None)
            else:
                parent = data.get('product') or self.context.get('parent_product')
                data['cost'] = getattr(parent, 'cost', None) or Decimal('0')
        price = data.get('price')
        if price is None and self.instance is not None:
            price = self.instance.price
        cost = data.get('cost')
        if cost is None and self.instance is not None:
            cost = self.instance.cost

        # New variants need a positive cost (or inherit a positive parent cost).
        if self.instance is None:
            from products.module_settings import products_show_cost_price

            if products_show_cost_price():
                product = data.get('product') or self.context.get('parent_product')
                parent_cost = getattr(product, 'cost', None) if product is not None else None
                effective = cost if cost is not None else parent_cost
                if effective is None or Decimal(str(effective)) <= 0:
                    raise serializers.ValidationError({
                        'cost': (
                            'Cost is required and must be greater than zero '
                            'for each size/colour.'
                        ),
                    })

        if price is not None and cost is not None and price < cost:
            from products.cost_access import user_may_see_cost

            submitted = set(getattr(self, 'initial_data', {}) or {})
            cost_changed = 'cost' in submitted
            price_changed = 'price' in submitted or 'selling_price' in submitted
            reveal = user is None or user_may_see_cost(user)
            if reveal:
                detail = (
                    f'Selling price ({price}) must be greater than or equal to cost ({cost}). '
                    'Increase the selling price or reduce the cost.'
                )
            else:
                detail = (
                    'Selling price must be at least the cost. '
                    'Increase the selling price.'
                )
            if cost_changed and not price_changed:
                raise serializers.ValidationError({'cost': detail})
            label = self._variant_display_label()
            raise serializers.ValidationError({
                'price': (
                    f'{detail} (variant {label}).'
                ),
            })
        return data

    def to_internal_value(self, data):
        return super().to_internal_value(_map_selling_price_fields(data))

    def to_representation(self, instance):
        data = super().to_representation(instance)
        from approvals.effective import apply_approved_variant_overlay

        from products.cost_access import redact_operational_secrets

        data = apply_approved_variant_overlay(instance, data)
        return redact_operational_secrets(data, request=self.context.get('request'))

    def create(self, validated_data):
        product = validated_data.pop('product', None) or self.context.get('parent_product')
        if product is None:
            raise serializers.ValidationError({'product': 'Product is required.'})
        variant = super().create({**validated_data, 'product': product})
        # Ensure parent product stock and cost stay in sync when variants change
        try:
            from products.stock_utils import sync_product_stock_from_variants, sync_product_cost_from_variants
            prod = variant.product
            if prod and prod.has_variants and prod.track_stock:
                sync_product_stock_from_variants(prod)
                sync_product_cost_from_variants(prod)
        except Exception:
            # Do not surface sync errors to client; keep create successful
            pass
        return variant

    def update(self, instance, validated_data):
        """
        Save a size and colour, holding price and cost when stock remains.

        Args:
            instance: Existing ``ProductVariant``.
            validated_data: Writable fields. ``price`` and ``cost`` are
                0–99999999.99 when present.

        Returns:
            The saved variant. Live price/cost stay put when the hold
            setting is on and this size still has stock.
        """
        price_changed = 'price' in validated_data
        cost_changed = 'cost' in validated_data
        new_price = validated_data.pop('price', None) if price_changed else None
        new_cost = validated_data.pop('cost', None) if cost_changed else None
        variant = super().update(instance, validated_data)
        if price_changed or cost_changed:
            from inventory.price_hold import apply_catalog_price_cost_change

            apply_catalog_price_cost_change(
                product_id=variant.product_id,
                variant_id=variant.id,
                selling_price=new_price if price_changed else None,
                cost=new_cost if cost_changed else None,
            )
            variant.refresh_from_db()
        try:
            from products.stock_utils import sync_product_stock_from_variants, sync_product_cost_from_variants
            prod = variant.product
            if prod and prod.has_variants and prod.track_stock:
                sync_product_stock_from_variants(prod)
                sync_product_cost_from_variants(prod)
        except Exception:
            pass
        return variant


class CategorySerializer(serializers.ModelSerializer):
    product_count = serializers.SerializerMethodField()
    children_count = serializers.SerializerMethodField()
    linked_product_count = serializers.SerializerMethodField()
    can_move_parent = serializers.SerializerMethodField()
    
    class Meta:
        model = Category
        fields = [
            'id', 'name', 'description', 'parent', 'is_active',
            'product_count', 'children_count', 'linked_product_count',
            'can_move_parent', 'created_at', 'updated_at'
        ]
        read_only_fields = ['created_at', 'updated_at']

    def _attempted_parent_id(self):
        if 'parent' in self.initial_data:
            raw = self.initial_data.get('parent')
            if raw in (None, ''):
                return None
            try:
                return int(raw)
            except (TypeError, ValueError):
                return None
        if self.instance is not None:
            return self.instance.parent_id
        return None

    def validate_name(self, value):
        from products.category_validation import normalize_category_name, find_duplicate_category

        normalized = normalize_category_name(value)
        if not normalized:
            raise serializers.ValidationError('Category name is required.')
        existing = find_duplicate_category(
            normalized,
            exclude_pk=self.instance.pk if self.instance else None,
        )
        if existing:
            from products.category_validation import DuplicateCategoryInfo

            raise serializers.ValidationError(
                DuplicateCategoryInfo(existing).user_message(
                    normalized,
                    attempted_parent_id=self._attempted_parent_id(),
                )
            )
        return normalized
    
    def get_product_count(self, obj):
        # Use prefetched products if available, otherwise query
        if hasattr(obj, 'products'):
            return obj.products.count()
        return obj.products.filter(is_active=True).count()
    
    def get_children_count(self, obj):
        # Use prefetched children if available, otherwise query
        if hasattr(obj, 'children'):
            return obj.children.count()
        return obj.children.all().count()

    def get_linked_product_count(self, obj):
        from products.category_validation import category_linked_product_count

        return category_linked_product_count(obj)

    def get_can_move_parent(self, obj):
        from products.category_validation import subcategory_parent_movable

        return subcategory_parent_movable(obj)

    def validate(self, data):
        parent = data.get('parent', getattr(self.instance, 'parent', None))
        if parent is not None and hasattr(parent, 'parent_id') and parent.parent_id:
            raise serializers.ValidationError({
                'parent': 'Parent must be a top-level category, not another subcategory.',
            })
        if self.instance and self.instance.children.exists():
            new_parent = data.get('parent', self.instance.parent_id)
            if new_parent and new_parent != self.instance.parent_id:
                raise serializers.ValidationError({
                    'parent': 'Cannot change parent on a category that already has subcategories.',
                })
        if self.instance and self.instance.parent_id is not None and 'parent' in data:
            from products.category_validation import subcategory_parent_movable

            new_parent = data.get('parent')
            if new_parent != self.instance.parent_id and not subcategory_parent_movable(
                self.instance
            ):
                raise serializers.ValidationError({
                    'parent': (
                        'Cannot move this subcategory — products are already linked. '
                        'Reassign or remove those products first.'
                    ),
                })
        return data

    def to_representation(self, instance):
        data = super().to_representation(instance)
        from approvals.effective import apply_approved_category_overlay

        return apply_approved_category_overlay(instance, data)


class CategoryListSerializer(serializers.ModelSerializer):
    """Lightweight serializer for category lists"""
    product_count = serializers.SerializerMethodField()
    children_count = serializers.SerializerMethodField()
    linked_product_count = serializers.SerializerMethodField()
    can_move_parent = serializers.SerializerMethodField()

    class Meta:
        model = Category
        fields = [
            'id', 'name', 'description', 'parent', 'is_active',
            'product_count', 'children_count', 'linked_product_count',
            'can_move_parent',
        ]

    def get_product_count(self, obj):
        if hasattr(obj, 'products'):
            return obj.products.count()
        return obj.products.filter(is_active=True).count()

    def get_children_count(self, obj):
        if hasattr(obj, 'children'):
            return obj.children.count()
        return obj.children.all().count()

    def get_linked_product_count(self, obj):
        from products.category_validation import category_linked_product_count

        return category_linked_product_count(obj)

    def get_can_move_parent(self, obj):
        from products.category_validation import subcategory_parent_movable

        return subcategory_parent_movable(obj)

    def to_representation(self, instance):
        data = super().to_representation(instance)
        from approvals.effective import apply_approved_category_overlay

        return apply_approved_category_overlay(instance, data)


class ProductSerializer(serializers.ModelSerializer):
    category_name = serializers.SerializerMethodField()
    category_detail = serializers.SerializerMethodField()
    subcategory_name = serializers.SerializerMethodField()
    subcategory_detail = serializers.SerializerMethodField()
    available_sizes_detail = SizeSerializer(source='available_sizes', many=True, read_only=True)
    available_colors_detail = ColorSerializer(source='available_colors', many=True, read_only=True)
    variants = ProductVariantsField(required=False)
    is_low_stock = serializers.BooleanField(read_only=True)
    profit_margin = serializers.DecimalField(max_digits=5, decimal_places=2, read_only=True)
    profit_amount = serializers.DecimalField(max_digits=10, decimal_places=2, read_only=True)
    total_value = serializers.DecimalField(max_digits=10, decimal_places=2, read_only=True)
    needs_reorder = serializers.BooleanField(read_only=True)
    cost_missing = serializers.SerializerMethodField()
    image_url = serializers.SerializerMethodField()
    photos = serializers.SerializerMethodField()
    supplier_name_display = serializers.SerializerMethodField()
    supplier_detail = serializers.SerializerMethodField()
    selling_price = serializers.DecimalField(
        source='price',
        max_digits=10,
        decimal_places=2,
        required=False,
        min_value=Decimal('0'),
        error_messages=money_error_messages(allow_zero=True),
    )
    variant_combinations = serializers.JSONField(required=False, write_only=True)
    stock_layers = serializers.SerializerMethodField()

    class Meta:
        model = Product
        fields = [
            'id', 'name', 'sku', 'barcode', 
            'category', 'category_name', 'category_detail',
            'subcategory', 'subcategory_name', 'subcategory_detail',
            'has_variants', 'available_sizes', 'available_sizes_detail',
            'available_colors', 'available_colors_detail', 'variant_combinations', 'variants',
            'mrp', 'price', 'selling_price', 'cost', 'queued_price', 'queued_cost',
            'stock_quantity', 'low_stock_threshold', 'reorder_quantity',
            'unit', 'image', 'image_url', 'photos', 'featured_slot', 'description', 
            'supplier', 'supplier_name', 'supplier_name_display', 'supplier_detail', 'supplier_contact',
            'tax_rate', 'is_taxable', 'track_stock', 'is_low_stock', 'needs_reorder', 'cost_missing',
            'profit_margin', 'profit_amount', 'total_value', 'is_active',
            'stock_layers',
            'created_at', 'updated_at'
        ]
        # NOTE: ``sku`` is intentionally writable - see ProductVariantSerializer
        # for the same rationale. Marking it read-only silently discarded
        # client-supplied SKUs and disabled the ``validate_sku`` duplicate
        # check on the same serializer.
        read_only_fields = ['created_at', 'updated_at', 'queued_price', 'queued_cost']
        extra_kwargs = {
            'sku': {'required': False, 'allow_blank': True},
            'price': {
                'required': False,
                'min_value': Decimal('0'),
                'error_messages': money_error_messages(allow_zero=True),
            },
            'mrp': {
                'required': False,
                'min_value': Decimal('0'),
                'error_messages': money_error_messages(allow_zero=True),
            },
            'cost': {
                'required': False,
                'min_value': Decimal('0'),
                'error_messages': money_error_messages(allow_zero=True),
            },
            'stock_quantity': {
                'min_value': 0,
                'error_messages': integer_error_messages(label='stock quantity'),
            },
            'low_stock_threshold': {
                'min_value': 0,
                'error_messages': integer_error_messages(label='low-stock threshold'),
            },
        }
    
    def to_internal_value(self, data):
        """Convert category/subcategory objects to IDs if needed"""
        data = _map_selling_price_fields(data)
        data = data.copy() if hasattr(data, 'copy') else dict(data)
        
        # Handle category field
        if 'category' in data:
            category = data['category']
            if category is not None and category != '' and str(category).strip() != '':
                try:
                    # Check if it's a Category object
                    from .models import Category
                    if isinstance(category, Category):
                        data['category'] = category.id
                    elif hasattr(category, 'id'):  # It's an object with id attribute
                        data['category'] = category.id
                    elif isinstance(category, dict) and 'id' in category:  # It's a dict with id
                        data['category'] = int(category['id'])
                    elif isinstance(category, str) and category.isdigit():  # It's a string number
                        data['category'] = int(category)
                    elif isinstance(category, (int, float)):  # It's already a number
                        data['category'] = int(category)
                    else:
                        # Try to convert to int if possible
                        try:
                            data['category'] = int(category)
                        except (ValueError, TypeError):
                            data['category'] = None
                except (ValueError, TypeError, AttributeError):
                    data['category'] = None
            else:
                data['category'] = None
        
        # Handle subcategory field
        if 'subcategory' in data:
            subcategory = data['subcategory']
            if subcategory is not None and subcategory != '' and str(subcategory).strip() != '':
                try:
                    # Check if it's a Category object
                    from .models import Category
                    if isinstance(subcategory, Category):
                        data['subcategory'] = subcategory.id
                    elif hasattr(subcategory, 'id'):  # It's an object with id attribute
                        data['subcategory'] = subcategory.id
                    elif isinstance(subcategory, dict) and 'id' in subcategory:  # It's a dict with id
                        data['subcategory'] = int(subcategory['id'])
                    elif isinstance(subcategory, str) and subcategory.isdigit():  # It's a string number
                        data['subcategory'] = int(subcategory)
                    elif isinstance(subcategory, (int, float)):  # It's already a number
                        data['subcategory'] = int(subcategory)
                    else:
                        # Try to convert to int if possible
                        try:
                            data['subcategory'] = int(subcategory)
                        except (ValueError, TypeError):
                            data['subcategory'] = None
                except (ValueError, TypeError, AttributeError):
                    data['subcategory'] = None
            else:
                data['subcategory'] = None
        
        # Handle supplier field
        if 'supplier' in data:
            supplier = data['supplier']
            if supplier is not None and supplier != '':
                # Check if it's a Supplier object
                try:
                    from suppliers.models import Supplier
                    if isinstance(supplier, Supplier):
                        data['supplier'] = supplier.id
                    elif hasattr(supplier, 'id'):  # It's an object with id attribute
                        data['supplier'] = supplier.id
                    elif isinstance(supplier, dict) and 'id' in supplier:  # It's a dict with id
                        data['supplier'] = supplier['id']
                    elif isinstance(supplier, str) and supplier.isdigit():  # It's a string number
                        data['supplier'] = int(supplier)
                except ImportError:
                    # Suppliers app might not be available
                    pass
            else:
                data['supplier'] = None
        
        if 'variant_combinations' in data:
            from products.variant_combinations import normalize_variant_combinations

            self._variant_combinations = normalize_variant_combinations(
                data.get('variant_combinations')
            )
            data = data.copy() if hasattr(data, 'copy') else dict(data)
            data.pop('variant_combinations', None)
        elif not hasattr(self, '_variant_combinations'):
            self._variant_combinations = None

        return super().to_internal_value(data)
    
    def get_category_name(self, obj):
        return obj.category.name if obj.category else None
    
    def get_category_detail(self, obj):
        if obj.category:
            return CategoryListSerializer(obj.category).data
        return None
    
    def get_subcategory_name(self, obj):
        return obj.subcategory.name if obj.subcategory else None
    
    def get_subcategory_detail(self, obj):
        if obj.subcategory:
            return CategoryListSerializer(obj.subcategory).data
        return None
    
    def get_supplier_name_display(self, obj):
        """Get supplier name - from FK if available, otherwise from legacy field"""
        if obj.supplier:
            return obj.supplier.name
        return obj.supplier_name or ''
    
    def get_supplier_detail(self, obj):
        """Get full supplier details if supplier FK is set"""
        if obj.supplier:
            from suppliers.serializers import SupplierListSerializer
            return SupplierListSerializer(obj.supplier, context=self.context).data
        return None
    
    def get_image_url(self, obj):
        from products.gallery import featured_image_url

        return featured_image_url(obj, self.context.get('request'))

    def get_photos(self, obj):
        """
        Up to four product views.

        Args:
            obj: Product.

        Returns:
            list: 0–4 dicts with slot, url, and is_featured. No writes.
        """
        from products.gallery import photo_rows

        return photo_rows(obj, self.context.get('request'))

    def get_cost_missing(self, obj):
        """True when tracked stock has catalog cost 0/null (product or any active variant)."""
        if not getattr(obj, 'track_stock', True):
            return False
        cost = getattr(obj, 'cost', None)
        if cost is None or cost <= 0:
            return True
        if not getattr(obj, 'has_variants', False):
            return False
        variants = getattr(obj, 'variants', None)
        if variants is None:
            return False
        try:
            rows = variants.all() if hasattr(variants, 'all') else variants
        except Exception:
            return False
        for v in rows:
            if not getattr(v, 'is_active', True):
                continue
            vc = getattr(v, 'cost', None)
            if vc is None or vc <= 0:
                return True
        return False

    def get_stock_layers(self, obj):
        """Open FIFO layers on hand (remaining qty, cost, sell, received).

        Prefer prefetched ``open_stock_layers`` from product retrieve.
        """
        try:
            from inventory.stock_layers import layers_enabled
        except Exception:
            return []
        if not layers_enabled():
            return []

        layers = getattr(obj, 'open_stock_layers', None)
        if layers is None:
            from inventory.models import StockLayer

            layers = (
                StockLayer.objects.filter(product_id=obj.id, qty_remaining__gt=0)
                .select_related('variant', 'variant__size', 'variant__color')
                .order_by('received_at', 'id')
            )

        rows = []
        for layer in layers:
            variant_label = ''
            if layer.variant_id:
                parts = []
                if layer.variant.size_id and getattr(layer.variant, 'size', None):
                    parts.append(layer.variant.size.name)
                if layer.variant.color_id and getattr(layer.variant, 'color', None):
                    parts.append(layer.variant.color.name)
                variant_label = ' / '.join(parts)
            rows.append({
                'id': layer.id,
                'variant_id': layer.variant_id,
                'variant': variant_label,
                'qty_received': layer.qty_received,
                'qty_remaining': layer.qty_remaining,
                'unit_cost': str(layer.unit_cost),
                'unit_sell_price': str(layer.unit_sell_price),
                'received_at': layer.received_at.isoformat() if layer.received_at else None,
                'source_movement_id': layer.source_movement_id,
            })
        return rows
    
    def validate_name(self, value):
        from products.duplicates import (
            duplicate_product_message,
            find_duplicate_product,
            normalize_product_name,
        )

        value = normalize_product_name(value)
        if not value:
            raise serializers.ValidationError('Product name is required.')
        if self.instance and normalize_product_name(self.instance.name).lower() == value.lower():
            return value
        existing = find_duplicate_product(
            value, exclude_id=self.instance.pk if self.instance else None
        )
        if existing:
            raise serializers.ValidationError(duplicate_product_message(existing))
        return value

    def validate_image(self, value):
        """
        Reject product photos over 2 MiB, then JPEG-compress to ≤ 1.5 MiB.

        Args:
            value: Uploaded image or empty/None.

        Returns:
            Compressed JPEG upload, or the original empty value.

        Raises:
            ValidationError: Over 2 MiB, empty, or not a real image.
        """
        if not value:
            return value
        from utils.image_upload import (
            PRODUCT_MAX_INPUT_BYTES,
            TARGET_STORED_BYTES,
            prepare_uploaded_image,
        )

        return prepare_uploaded_image(
            value,
            field_name='image',
            max_input_bytes=PRODUCT_MAX_INPUT_BYTES,
            target_bytes=TARGET_STORED_BYTES,
            label='Product photo',
            preferred_name=getattr(value, 'name', 'product.jpg') or 'product.jpg',
        )

    def validate_sku(self, value):
        """Validate SKU uniqueness"""
        if self.instance and self.instance.sku == value:
            return value
        if Product.objects.filter(sku=value).exists():
            raise serializers.ValidationError("A product with this SKU already exists.")
        return value
    
    def validate_barcode(self, value):
        """Validate barcode uniqueness"""
        if not value:
            return value
        if self.instance and self.instance.barcode == value:
            return value
        if Product.objects.filter(barcode=value).exists():
            raise serializers.ValidationError("A product with this barcode already exists.")
        return value
    
    def validate(self, data):
        """Validate product data; sales staff cannot change pricing or stock levels."""
        from accounts.sensitive_edits import (
            sales_catalog_mode_active,
            user_may_edit_financial_fields,
        )
        from products.catalog_rules import apply_sales_catalog_rules

        request = self.context.get('request')
        user = getattr(request, 'user', None) if request else None
        catalog_skip = bool(user and sales_catalog_mode_active(user))
        if user:
            apply_sales_catalog_rules(
                data,
                user=user,
                is_create=self.instance is None,
                instance=self.instance,
            )

        if user and not user_may_edit_financial_fields(user):
            catalog_skip = True

        price = data.get('price')
        if price is None and self.instance is not None:
            price = self.instance.price
        cost = data.get('cost')
        if cost is None and self.instance is not None:
            cost = self.instance.cost

        has_variants = data.get('has_variants')
        if has_variants is None and self.instance is not None:
            has_variants = self.instance.has_variants
        has_variants = _coerce_boolish(has_variants)

        if (
            not has_variants
            and not catalog_skip
            and price is not None
            and cost is not None
            and price < cost
        ):
            from products.cost_access import user_may_see_cost

            submitted = set(getattr(self, 'initial_data', {}) or {})
            raise serializers.ValidationError(
                _price_cost_validation_errors(
                    submitted,
                    price,
                    cost,
                    reveal_cost=user is None or user_may_see_cost(user),
                )
            )
        mrp = data.get('mrp')
        if mrp is None and self.instance is not None:
            mrp = self.instance.mrp
        if (mrp is None or mrp == 0) and price is not None and not catalog_skip:
            data['mrp'] = price
            mrp = data['mrp']
        if mrp is not None and price is not None and mrp > 0 and mrp < price:
            raise serializers.ValidationError(
                {'mrp': 'MRP should be at least the selling price.'}
            )
        
        # Validate subcategory is a child of category
        category_id = data.get('category')
        subcategory_id = data.get('subcategory')
        
        # Handle case where category/subcategory might be objects instead of IDs
        from .models import Category
        if category_id and isinstance(category_id, Category):
            category_id = category_id.id
            data['category'] = category_id
        
        if subcategory_id and isinstance(subcategory_id, Category):
            subcategory_id = subcategory_id.id
            data['subcategory'] = subcategory_id
        
        # If updating, use instance values if not provided in data
        if self.instance:
            if category_id is None:
                category_id = self.instance.category_id
            if subcategory_id is None:
                subcategory_id = self.instance.subcategory_id
        
        # Auto-populate category from subcategory's parent if subcategory is provided but category doesn't match
        if subcategory_id:
            try:
                subcategory_id = int(subcategory_id) if subcategory_id else None
            except (ValueError, TypeError):
                subcategory_id = None
            
            if subcategory_id:
                try:
                    subcategory = Category.objects.get(id=subcategory_id)
                    # If subcategory has a parent, automatically set category to parent if not set or doesn't match
                    if subcategory.parent_id:
                        if not category_id or category_id != subcategory.parent_id:
                            # Auto-populate category from subcategory's parent
                            category_id = subcategory.parent_id
                            data['category'] = category_id
                except Category.DoesNotExist:
                    # Category doesn't exist, but this will be caught by field validation
                    pass
        
        # Validate that subcategory is a child of category (if both are set)
        if subcategory_id and category_id:
            # Ensure both are integers
            try:
                category_id = int(category_id) if category_id else None
                subcategory_id = int(subcategory_id) if subcategory_id else None
            except (ValueError, TypeError):
                pass
            
            if subcategory_id and category_id:
                # Fetch the actual Category objects to check parent relationship
                try:
                    subcategory = Category.objects.get(id=subcategory_id)
                    if subcategory.parent_id != category_id:
                        raise serializers.ValidationError({
                            'subcategory': 'Subcategory must be a child of the main category.'
                        })
                except Category.DoesNotExist:
                    # Category doesn't exist, but this will be caught by field validation
                    pass
        
        from products.module_settings import products_show_cost_price, products_show_mrp
        from products.status_rules import strip_product_status_from_write_data

        from products.catalog_access import user_is_super_admin

        sets_cost = user is None or user_is_super_admin(user)
        if user is not None and not sets_cost:
            data.pop('cost', None)
            if self.instance is None:
                data['cost'] = Decimal('0')
            for row in getattr(self, '_variant_combinations', None) or []:
                if isinstance(row, dict):
                    row.pop('cost', None)

        show_cost = products_show_cost_price()
        if not show_cost:
            data.pop('cost', None)
        if not products_show_mrp():
            data.pop('mrp', None)

        if 'unit' in data:
            from products.units import validate_unit_code

            data['unit'] = validate_unit_code(data.get('unit'))

        # Cost > 0 is required for tracked goods when the cost field is in play.
        # Catalog-only personas (no cost edit) and hidden cost settings are exempt.
        if show_cost and not catalog_skip and sets_cost:
            track_stock = data.get('track_stock')
            if track_stock is None and self.instance is not None:
                track_stock = self.instance.track_stock
            if track_stock is None:
                track_stock = True
            track_stock = _coerce_boolish(track_stock)
            cost_in_payload = 'cost' in data or self.instance is None
            if track_stock and cost_in_payload:
                cost_val = data.get('cost')
                if cost_val is None and self.instance is not None:
                    cost_val = self.instance.cost
                if cost_val is None or Decimal(str(cost_val)) <= 0:
                    if not has_variants:
                        raise serializers.ValidationError({
                            'cost': (
                                'Cost is required and must be greater than zero '
                                'for stocked products.'
                            ),
                        })
                    # Variant parents: allow parent cost 0 only when every
                    # nested variant row already carries a positive cost.
                    variants_payload = data.get('variants') or []
                    if not variants_payload:
                        variants_payload = [
                            row for row in (getattr(self, '_variant_combinations', None) or [])
                            if isinstance(row, dict)
                        ]
                    if not variants_payload:
                        raise serializers.ValidationError({
                            'cost': (
                                'Cost is required and must be greater than zero '
                                '(default for sizes/colours), or set cost on each variant.'
                            ),
                        })
                    for row in variants_payload:
                        if not isinstance(row, dict):
                            continue
                        vc = row.get('cost')
                        if vc is None or Decimal(str(vc or 0)) <= 0:
                            raise serializers.ValidationError({
                                'cost': (
                                    'Each size/colour needs a cost greater than zero, '
                                    'or set a positive default cost on the product.'
                                ),
                            })

        data = _apply_product_financial_defaults(data, instance=self.instance)
        from django.core.exceptions import ValidationError as DjangoValidationError
        from products.gallery import validate_product_photo_uploads

        try:
            validate_product_photo_uploads(request)
        except DjangoValidationError as exc:
            detail = getattr(exc, 'message_dict', None) or {'photos': exc.messages}
            raise serializers.ValidationError(detail)
        return strip_product_status_from_write_data(data)

    def to_representation(self, instance):
        from approvals.effective import apply_approved_product_overlay
        from products.module_settings import apply_product_list_representation_flags

        data = super().to_representation(instance)
        data = apply_catalog_variant_representation(instance, data)
        from products.cost_access import redact_operational_secrets

        data = apply_approved_product_overlay(instance, data)
        data = apply_product_list_representation_flags(data)
        return redact_operational_secrets(data, request=self.context.get('request'))

    def create(self, validated_data):
        """Create product instance, handling ManyToMany fields separately"""
        validated_data.pop('variant_combinations', None)
        # Extract nested variants payload if provided
        variants_payload = validated_data.pop('variants', None)
        # Extract ManyToMany fields
        available_sizes = validated_data.pop('available_sizes', [])
        available_colors = validated_data.pop('available_colors', [])
        # Parent on-hand stock is derived from variants. Keep threshold and
        # reorder quantity — they are defaults copied onto each variant.
        if validated_data.get('has_variants'):
            validated_data.pop('stock_quantity', None)
        
        # Handle category - ensure it's either a Category instance or None
        from .models import Category
        category_id = validated_data.pop('category', None)
        if category_id:
            if isinstance(category_id, Category):
                category = category_id
            else:
                try:
                    category_id = int(category_id)
                    category = Category.objects.get(id=category_id)
                except (ValueError, TypeError, Category.DoesNotExist):
                    category = None
        else:
            category = None
        
        # Handle subcategory - ensure it's either a Category instance or None
        subcategory_id = validated_data.pop('subcategory', None)
        if subcategory_id:
            if isinstance(subcategory_id, Category):
                subcategory = subcategory_id
            else:
                try:
                    subcategory_id = int(subcategory_id)
                    subcategory = Category.objects.get(id=subcategory_id)
                    # Auto-populate category from subcategory's parent if category not set
                    if not category and subcategory.parent:
                        category = subcategory.parent
                except (ValueError, TypeError, Category.DoesNotExist):
                    subcategory = None
        else:
            subcategory = None
        
        # Ensure supplier is ID, not object
        supplier_id = validated_data.pop('supplier', None)
        supplier = None
        if supplier_id:
            try:
                from suppliers.models import Supplier
                if isinstance(supplier_id, Supplier):
                    supplier = supplier_id
                elif hasattr(supplier_id, 'id'):
                    supplier = Supplier.objects.get(id=supplier_id.id)
                elif isinstance(supplier_id, str) and supplier_id.isdigit():
                    supplier = Supplier.objects.get(id=int(supplier_id))
                elif isinstance(supplier_id, (int, float)):
                    supplier = Supplier.objects.get(id=int(supplier_id))
            except (Supplier.DoesNotExist, ImportError, ValueError, TypeError):
                supplier = None
        
        # Create product instance with error handling
        try:
            # Create product inside a transaction so nested variants can be
            # created atomically alongside the product.
            from django.db import transaction

            with transaction.atomic():
                product = Product.objects.create(
                    category=category,
                    subcategory=subcategory,
                    supplier=supplier,
                    **validated_data
                )

                # Create nested variants if provided
                if variants_payload:
                    for v in variants_payload:
                        vid = v.get('id')
                        if vid:
                            try:
                                variant_obj = ProductVariant.objects.get(pk=int(vid))
                                ser = ProductVariantSerializer(
                                    instance=variant_obj,
                                    data=v,
                                    partial=True,
                                    context=self.context,
                                )
                                ser.is_valid(raise_exception=True)
                                ser.save()
                                continue
                            except (ProductVariant.DoesNotExist, ValueError, TypeError):
                                pass
                        v_data = dict(v)
                        v_data.setdefault('product', product.pk)
                        ser = ProductVariantSerializer(data=v_data, context=self.context)
                        ser.is_valid(raise_exception=True)
                        ser.save()
                # After creating variants, sync parent stock and cost
                try:
                    from products.stock_utils import sync_product_stock_from_variants, sync_product_cost_from_variants
                    if product.has_variants and product.track_stock:
                        sync_product_stock_from_variants(product)
                        sync_product_cost_from_variants(product)
                except Exception:
                    pass
        except ValueError as e:
            # Convert model validation errors to serializer validation errors
            error_msg = str(e)
            # Check if it's a subcategory validation error
            if 'subcategory' in error_msg.lower():
                raise serializers.ValidationError({
                    'subcategory': error_msg
                })
            raise serializers.ValidationError(error_msg)
        except Exception as e:
            # Catch DB integrity errors such as duplicate SKU/barcode and
            # present them as serializer validation errors.
            from django.db import IntegrityError

            if isinstance(e, IntegrityError):
                raise serializers.ValidationError(str(e))
            raise
        
        # Set ManyToMany fields
        if available_sizes:
            product.available_sizes.set(available_sizes)
        if available_colors:
            product.available_colors.set(available_colors)
        
        self._save_photos(product)
        return product
    
    def update(self, instance, validated_data):
        """
        Update a product, holding selling price and cost when stock remains.

        Args:
            instance: Existing ``Product``.
            validated_data: Writable fields. ``price`` and ``cost`` are
                0–99999999.99 when present. Nested variants are saved
                through ``ProductVariantSerializer``.

        Returns:
            The saved product. Live price and cost stay put when the hold
            setting is on and shop quantity is greater than 0.
        """
        validated_data.pop('variant_combinations', None)
        validated_data.pop('stock_quantity', None)
        # Extract nested variants payload if provided
        variants_payload = validated_data.pop('variants', None)
        # Extract ManyToMany fields
        available_sizes = validated_data.pop('available_sizes', None)
        available_colors = validated_data.pop('available_colors', None)
        
        # Handle category - ensure it's either a Category instance or None
        from .models import Category
        if 'category' in validated_data:
            category_id = validated_data.pop('category')
            if category_id:
                if isinstance(category_id, Category):
                    instance.category = category_id
                else:
                    try:
                        category_id = int(category_id)
                        instance.category = Category.objects.get(id=category_id)
                    except (ValueError, TypeError, Category.DoesNotExist):
                        instance.category = None
            else:
                instance.category = None
        
        # Handle subcategory - ensure it's either a Category instance or None
        if 'subcategory' in validated_data:
            subcategory_id = validated_data.pop('subcategory')
            if subcategory_id:
                if isinstance(subcategory_id, Category):
                    instance.subcategory = subcategory_id
                else:
                    try:
                        subcategory_id = int(subcategory_id)
                        subcategory = Category.objects.get(id=subcategory_id)
                        instance.subcategory = subcategory
                        # Auto-populate category from subcategory's parent if category not set
                        if not instance.category and subcategory.parent:
                            instance.category = subcategory.parent
                    except (ValueError, TypeError, Category.DoesNotExist):
                        instance.subcategory = None
            else:
                instance.subcategory = None
        
        # Handle supplier
        if 'supplier' in validated_data:
            supplier_id = validated_data.pop('supplier')
            if supplier_id:
                try:
                    from suppliers.models import Supplier
                    if isinstance(supplier_id, Supplier):
                        instance.supplier = supplier_id
                    elif hasattr(supplier_id, 'id'):
                        instance.supplier = Supplier.objects.get(id=supplier_id.id)
                    elif isinstance(supplier_id, str) and supplier_id.isdigit():
                        instance.supplier = Supplier.objects.get(id=int(supplier_id))
                    elif isinstance(supplier_id, (int, float)):
                        instance.supplier = Supplier.objects.get(id=int(supplier_id))
                    else:
                        instance.supplier = None
                except (Supplier.DoesNotExist, ImportError, ValueError, TypeError):
                    instance.supplier = None
            else:
                instance.supplier = None
        
        price_changed = 'price' in validated_data
        cost_changed = 'cost' in validated_data
        new_price = validated_data.pop('price', None) if price_changed else None
        new_cost = validated_data.pop('cost', None) if cost_changed else None
        # Update regular fields
        for attr, value in validated_data.items():
            setattr(instance, attr, value)
        
        # Save with error handling
        try:
            instance.save()
        except ValueError as e:
            # Convert model validation errors to serializer validation errors
            error_msg = str(e)
            # Check if it's a subcategory validation error
            if 'subcategory' in error_msg.lower():
                raise serializers.ValidationError({
                    'subcategory': error_msg
                })
            raise serializers.ValidationError(error_msg)
        except Exception as e:
            from django.db import IntegrityError

            if isinstance(e, IntegrityError):
                raise serializers.ValidationError(str(e))
            raise
        
        # Update ManyToMany fields if provided
        if available_sizes is not None:
            instance.available_sizes.set(available_sizes)
        if available_colors is not None:
            instance.available_colors.set(available_colors)

        # Process nested variant updates/creates
        if variants_payload:
            from django.db import transaction

            with transaction.atomic():
                for v in variants_payload:
                    if isinstance(v, dict):
                        v.pop('stock_quantity', None)
                    vid = v.get('id') if isinstance(v, dict) else None
                    if vid:
                        try:
                            variant_obj = ProductVariant.objects.get(pk=int(vid))
                            ser = ProductVariantSerializer(
                                instance=variant_obj,
                                data=v,
                                partial=True,
                                context=self.context,
                            )
                            ser.is_valid(raise_exception=True)
                            ser.save()
                            continue
                        except (ProductVariant.DoesNotExist, ValueError, TypeError):
                            variant_obj = None
                    ser = ProductVariantSerializer(
                        data={**dict(v), 'product': instance.pk},
                        context=self.context,
                    )
                    ser.is_valid(raise_exception=True)
                    ser.save()
            # After processing nested variants, ensure cost is synced
            try:
                from products.stock_utils import sync_product_cost_from_variants
                if instance.has_variants and instance.track_stock:
                    sync_product_cost_from_variants(instance)
            except Exception:
                pass

        # Sync parent stock from variants if applicable
        if instance.has_variants and instance.track_stock:
            from products.stock_utils import sync_product_stock_from_variants

            sync_product_stock_from_variants(instance)

        if price_changed or cost_changed:
            if instance.has_variants:
                # Sellable amounts live on each size and colour. Keep the
                # parent catalog fields writable without rewriting variants.
                parent_fields = []
                if price_changed and new_price is not None:
                    instance.price = new_price
                    parent_fields.append('price')
                if cost_changed and new_cost is not None:
                    instance.cost = new_cost
                    parent_fields.append('cost')
                if parent_fields:
                    instance.save(update_fields=parent_fields)
            else:
                from inventory.price_hold import apply_catalog_price_cost_change

                apply_catalog_price_cost_change(
                    product_id=instance.id,
                    selling_price=new_price if price_changed else None,
                    cost=new_cost if cost_changed else None,
                )
                instance.refresh_from_db()

        self._save_photos(instance)
        return instance

    def _save_photos(self, product):
        """
        Store extra views from the current request.

        Args:
            product: Product just created or updated.

        Returns:
            None. Writes photo rows when the request includes them.

        Raises:
            ValidationError: A view is over 2 MiB or is not an image.
        """
        from products.gallery import apply_product_photos

        apply_product_photos(product, self.context.get('request'))


class ProductListSerializer(serializers.ModelSerializer):
    """Lightweight serializer for product lists"""
    category_name = serializers.SerializerMethodField()
    subcategory_name = serializers.SerializerMethodField()
    has_variants = serializers.BooleanField(read_only=True)
    variants_count = serializers.SerializerMethodField()
    available_sizes_detail = SizeSerializer(source='available_sizes', many=True, read_only=True)
    available_colors_detail = ColorSerializer(source='available_colors', many=True, read_only=True)
    is_low_stock = serializers.SerializerMethodField()
    has_out_of_stock = serializers.SerializerMethodField()
    cost_missing = serializers.SerializerMethodField()
    image_url = serializers.SerializerMethodField()
    photos = serializers.SerializerMethodField()
    selling_price = serializers.DecimalField(
        source='price', max_digits=10, decimal_places=2, read_only=True
    )
    
    class Meta:
        model = Product
        fields = [
            'id', 'name', 'sku', 'barcode',
            # Expose the raw FK IDs alongside the display names so the FE
            # (and tests) can filter / link without an extra round-trip.
            'category', 'category_name',
            'subcategory', 'subcategory_name',
            'has_variants', 'variants_count',
            'available_sizes_detail', 'available_colors_detail',
            'mrp', 'price', 'selling_price', 'cost', 'stock_quantity', 'unit', 'track_stock',
            'is_low_stock', 'has_out_of_stock', 'cost_missing', 'is_active', 'image_url',
            'photos', 'featured_slot',
            'new_sale_price_unset',
        ]
    new_sale_price_unset = serializers.SerializerMethodField()

    def get_new_sale_price_unset(self, obj):
        """
        True when a delivery of this product cannot be sold yet.

        Args:
            obj: Product row. Uses the list annotation when present.

        Returns:
            bool.
        """
        flag = getattr(obj, 'new_sale_price_unset', None)
        if isinstance(flag, bool):
            return flag
        from inventory.models import StockLayer

        return StockLayer.objects.filter(
            product_id=obj.pk,
            qty_remaining__gt=0,
            sale_price_pending=True,
        ).exists()
    
    def get_is_low_stock(self, obj):
        from products.stock_alerts import product_has_low_stock
        return product_has_low_stock(obj)

    def get_has_out_of_stock(self, obj):
        from products.stock_alerts import product_has_out_of_stock
        return product_has_out_of_stock(obj)

    def get_cost_missing(self, obj):
        """True when tracked stock has catalog cost 0/null (product or any active variant)."""
        if not getattr(obj, 'track_stock', True):
            return False
        cost = getattr(obj, 'cost', None)
        if cost is None or cost <= 0:
            return True
        if not getattr(obj, 'has_variants', False):
            return False
        variants = getattr(obj, 'variants', None)
        if variants is None:
            return False
        try:
            rows = variants.all() if hasattr(variants, 'all') else variants
        except Exception:
            return False
        for v in rows:
            if not getattr(v, 'is_active', True):
                continue
            vc = getattr(v, 'cost', None)
            if vc is None or vc <= 0:
                return True
        return False
    
    def get_category_name(self, obj):
        return obj.category.name if obj.category else None
    
    def get_subcategory_name(self, obj):
        return obj.subcategory.name if obj.subcategory else None

    def get_variants_count(self, obj):
        if not obj.has_variants:
            return 0
        # Prefer prefetched cache — .count() always hits the DB (N+1 on list).
        prefetched = getattr(obj, '_prefetched_objects_cache', {}) or {}
        if 'variants' in prefetched:
            return len(obj.variants.all())
        return obj.variants.count()
    
    def get_image_url(self, obj):
        """Featured product view URL — same rule as detail / POS thumbs."""
        from products.gallery import featured_image_url

        return featured_image_url(obj, self.context.get('request'))

    def get_photos(self, obj):
        """
        Up to four product views for list / POS gallery browsing.

        Args:
            obj: Product (photos prefetched on list when possible).

        Returns:
            list: 0–4 dicts with ``slot``, ``url``, ``is_featured``.
        """
        from products.gallery import photo_rows

        return photo_rows(obj, self.context.get('request'))

    def to_representation(self, instance):
        from approvals.effective import apply_approved_product_overlay
        from products.module_settings import apply_product_list_representation_flags

        data = super().to_representation(instance)
        data = apply_catalog_variant_representation(instance, data)
        if 'selling_price' not in data and data.get('price') is not None:
            data['selling_price'] = data['price']
        from products.cost_access import redact_operational_secrets

        data = apply_approved_product_overlay(instance, data)
        data = apply_product_list_representation_flags(data)
        return redact_operational_secrets(data, request=self.context.get('request'))


class ProductSearchSerializer(serializers.ModelSerializer):
    """Lightweight serializer for search results"""
    category_name = serializers.SerializerMethodField()
    has_variants = serializers.BooleanField(read_only=True)
    selling_price = serializers.DecimalField(
        source='price', max_digits=10, decimal_places=2, read_only=True
    )
    
    class Meta:
        model = Product
        fields = [
            'id', 'name', 'sku', 'barcode', 'category_name', 'has_variants',
            'mrp', 'price', 'selling_price', 'stock_quantity', 'is_active', 'unit',
            'new_sale_price_unset',
        ]
    new_sale_price_unset = serializers.SerializerMethodField()

    def get_new_sale_price_unset(self, obj):
        """
        True when a delivery of this product is waiting for a selling price.

        Args:
            obj: Product row, 1–2^31-1.

        Returns:
            bool. True means those pieces cannot be sold yet.
        """
        from inventory.models import StockLayer

        return StockLayer.objects.filter(
            product_id=obj.pk,
            qty_remaining__gt=0,
            sale_price_pending=True,
        ).exists()

    def get_category_name(self, obj):
        return obj.category.name if obj.category else None

    def to_representation(self, instance):
        from approvals.effective import apply_approved_product_overlay
        from products.module_settings import apply_product_list_representation_flags

        data = super().to_representation(instance)
        data = apply_catalog_variant_representation(instance, data)
        if 'selling_price' not in data and data.get('price') is not None:
            data['selling_price'] = data['price']
        data = apply_approved_product_overlay(instance, data)
        return apply_product_list_representation_flags(data)


class BulkProductUpdateSerializer(serializers.Serializer):
    """Serializer for bulk product updates"""
    product_ids = serializers.ListField(
        child=serializers.IntegerField(),
        min_length=1
    )
    update_data = serializers.DictField()


class ProductStatisticsSerializer(serializers.Serializer):
    """Serializer for product statistics"""
    total_products = serializers.IntegerField()
    active_products = serializers.IntegerField()
    # Legacy keys retained for backwards compatibility.
    low_stock_products = serializers.IntegerField()
    out_of_stock_products = serializers.IntegerField()
    # Canonical ``_count`` aliases used by the Reports hub and dashboard.
    low_stock_count = serializers.IntegerField()
    out_of_stock_count = serializers.IntegerField()
    low_stock_simple_count = serializers.IntegerField(required=False)
    low_stock_variant_count = serializers.IntegerField(required=False)
    out_of_stock_simple_count = serializers.IntegerField(required=False)
    out_of_stock_variant_count = serializers.IntegerField(required=False)
    total_inventory_value = serializers.DecimalField(max_digits=12, decimal_places=2)
    total_products_value = serializers.DecimalField(max_digits=12, decimal_places=2)
