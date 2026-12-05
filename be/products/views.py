from rest_framework import viewsets, filters, status
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.parsers import MultiPartParser, FormParser, JSONParser
from rest_framework.permissions import IsAuthenticated
from django.db.models import Q, F, Sum, Count, Avg
from django.db import transaction
from django.http import HttpResponse
from django.core.exceptions import ValidationError
from .models import Category, Product, Size, Color, ProductVariant, UnitOfMeasure
from .serializers import (
    CategorySerializer, CategoryListSerializer,
    ProductSerializer, ProductListSerializer, ProductSearchSerializer,
    BulkProductUpdateSerializer, ProductStatisticsSerializer,
    SizeSerializer, ColorSerializer, ProductVariantSerializer,
    UnitOfMeasureSerializer,
)
from .services import (
    ProductService, CategoryService, SizeService, ColorService, ProductVariantService
)
from accounts.permissions import HasPermission, RequirePermPerAction
from settings.feature_flags import is_product_variants_enabled
from products.module_settings import (
    products_bulk_operations_enabled,
    products_csv_import_export_enabled,
)
from utils.list_ordering import NameSavedOrderingFilter
from utils.audit_mixin import AuditedModelViewSetMixin
import csv
import json


# Permission maps. Each entry maps a DRF action (built-in or @action name) to
# the permission action verb checked against the user's role/custom_role.
# @action endpoints not listed here are denied by RequirePermPerAction
# (fail-closed).
PRODUCTS_PERMS = RequirePermPerAction('products', {
    'list': 'view',
    'retrieve': 'view',
    'create': 'create',
    'update': 'update',
    'partial_update': 'update',
    'destroy': 'delete',
    'search': 'view',
    'check_duplicate': 'view',
    'low_stock': 'view',
    'out_of_stock': 'view',
    'statistics': 'view',
    'export': 'export',
    'import_csv': 'import',
    'bulk_update': 'update',
    'bulk_delete': 'delete',
    'bulk_activate': 'update',
    'bulk_deactivate': 'update',
})

CATEGORIES_PERMS = RequirePermPerAction('categories', {
    'list': 'view',
    'retrieve': 'view',
    'create': 'create',
    'update': 'update',
    'partial_update': 'update',
    'destroy': 'delete',
    # CategoryViewSet.products is a read action listing products in a category
    'products': 'view',
})


class SizeViewSet(AuditedModelViewSetMixin, viewsets.ModelViewSet):
    """ViewSet for managing product sizes"""
    queryset = Size.objects.all()
    serializer_class = SizeSerializer
    permission_classes = [IsAuthenticated, PRODUCTS_PERMS]
    audit_module = 'product_sizes'
    # Catalog churn — do not audit every size detail open.
    audit_reads = False
    # Sizes are a small option catalog; paginating hid newly added rows from
    # the product form and Sizes & colors screen (same as categories).
    pagination_class = None
    filter_backends = [filters.SearchFilter, NameSavedOrderingFilter]
    search_fields = ['name', 'code']
    ordering_fields = ['display_order', 'name']
    ordering = ['display_order', 'name']
    
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.size_service = SizeService()
    
    def get_queryset(self):
        """Get queryset using service layer"""
        filters = {}
        if 'is_active' in self.request.query_params:
            filters['is_active'] = self.request.query_params.get('is_active')
        return self.size_service.build_queryset(filters)


class UnitOfMeasureViewSet(AuditedModelViewSetMixin, viewsets.ModelViewSet):
    """Units of measure — list for all users; create/update for managers and admins."""

    queryset = UnitOfMeasure.objects.all()
    serializer_class = UnitOfMeasureSerializer
    permission_classes = [IsAuthenticated, PRODUCTS_PERMS]
    audit_module = 'product_units'
    audit_reads = False
    ordering = ['display_order', 'label']
    pagination_class = None

    def get_permissions(self):
        if self.action in ('list', 'retrieve'):
            return [IsAuthenticated()]
        from accounts.permissions import IsManager
        return [IsAuthenticated(), IsManager()]

    def get_queryset(self):
        qs = super().get_queryset()
        if self.request.query_params.get('is_active') == 'true':
            qs = qs.filter(is_active=True)
        return qs

    def list(self, request, *args, **kwargs):
        from products.units import list_active_units

        if request.query_params.get('format') == 'options':
            return Response({'results': list_active_units()})
        return super().list(request, *args, **kwargs)

class ColorViewSet(AuditedModelViewSetMixin, viewsets.ModelViewSet):
    """ViewSet for managing product colors"""
    queryset = Color.objects.all()
    serializer_class = ColorSerializer
    permission_classes = [IsAuthenticated, PRODUCTS_PERMS]
    audit_module = 'product_colors'
    audit_reads = False
    # Colors are a small option catalog; paginating hid newly added rows from
    # the product form and Sizes & colors screen (same as categories).
    pagination_class = None
    filter_backends = [filters.SearchFilter, NameSavedOrderingFilter]
    search_fields = ['name']
    ordering_fields = ['name']
    ordering = ['name']
    
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.color_service = ColorService()
    
    def get_queryset(self):
        """Get queryset using service layer"""
        filters = {}
        if 'is_active' in self.request.query_params:
            filters['is_active'] = self.request.query_params.get('is_active')
        return self.color_service.build_queryset(filters)


class ProductVariantViewSet(AuditedModelViewSetMixin, viewsets.ModelViewSet):
    """ViewSet for managing product variants"""
    queryset = ProductVariant.objects.select_related('product', 'size', 'color').all()
    serializer_class = ProductVariantSerializer
    permission_classes = [IsAuthenticated, PRODUCTS_PERMS]
    audit_module = 'product_variants'
    audit_reads = False
    filter_backends = [filters.SearchFilter, NameSavedOrderingFilter]
    search_fields = ['sku', 'barcode', 'product__name']
    ordering_fields = ['product', 'size', 'color', 'sku']
    ordering = ['product', 'size', 'color']
    
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.variant_service = ProductVariantService()

    def get_permissions(self):
        if getattr(self, 'action', None) == 'destroy':
            from approvals.permissions import is_maker_checker_enabled

            if is_maker_checker_enabled():
                return [IsAuthenticated(), HasPermission('products', 'update')]
        return [IsAuthenticated(), PRODUCTS_PERMS()]

    def update(self, request, *args, **kwargs):
        partial = kwargs.pop('partial', False)
        instance = self.get_object()
        serializer = self.get_serializer(instance, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)

        from approvals.variant_integration import (
            queue_variant_sensitive_update,
            split_variant_payload,
        )
        from approvals.reason_rules import split_initial_vs_change_sensitive
        from approvals.serializers import PendingChangeSerializer
        from approvals.permissions import is_maker_checker_enabled

        validated = dict(serializer.validated_data)
        submitted_keys = set(serializer.initial_data.keys())
        sensitive, _immediate = split_variant_payload(
            validated,
            submitted_keys=submitted_keys,
        )
        from products.catalog_access import drop_on_hand_from_catalog_edit

        drop_on_hand_from_catalog_edit(validated, sensitive, serializer.validated_data)
        _initial, change_sensitive = split_initial_vs_change_sensitive(instance, sensitive)
        try:
            pending = queue_variant_sensitive_update(request, instance, change_sensitive)
        except ValidationError as exc:
            from rest_framework.exceptions import ValidationError as DRFValidationError

            if hasattr(exc, 'message_dict'):
                raise DRFValidationError(exc.message_dict)
            raise DRFValidationError(str(exc))

        if pending is not None:
            for key in change_sensitive:
                serializer.validated_data.pop(key, None)
        elif is_maker_checker_enabled() and change_sensitive:
            from rest_framework.exceptions import ValidationError as DRFValidationError

            raise DRFValidationError(
                {'reason': 'A reason is required for variant price, stock, or status changes.'}
            )

        if serializer.validated_data:
            self.perform_update(serializer)
        elif pending is None:
            return Response(serializer.data)

        instance.refresh_from_db()
        data = self.get_serializer(instance).data
        if pending:
            return Response(
                {
                    'message': 'Change submitted for approval, not yet active.',
                    'pending_change': PendingChangeSerializer(pending).data,
                    'variant': data,
                },
                status=status.HTTP_202_ACCEPTED,
            )
        return Response(data)

    def destroy(self, request, *args, **kwargs):
        from approvals.variant_integration import queue_variant_delete
        from approvals.permissions import is_maker_checker_enabled
        from approvals.serializers import PendingChangeSerializer

        if is_maker_checker_enabled():
            instance = self.get_object()
            try:
                pending = queue_variant_delete(request, instance)
            except ValidationError as exc:
                from rest_framework.exceptions import ValidationError as DRFValidationError

                if hasattr(exc, 'message_dict'):
                    raise DRFValidationError(exc.message_dict)
                raise DRFValidationError(str(exc))
            return Response(
                {
                    'message': 'Change submitted for approval, not yet active.',
                    'pending_change': PendingChangeSerializer(pending).data,
                },
                status=status.HTTP_202_ACCEPTED,
            )
        return super().destroy(request, *args, **kwargs)
    
    def get_queryset(self):
        """Get queryset using service layer"""
        filters = {}
        if 'product' in self.request.query_params:
            filters['product'] = self.request.query_params.get('product')
        if 'is_active' in self.request.query_params:
            filters['is_active'] = self.request.query_params.get('is_active')
        return self.variant_service.build_queryset(filters)


class CategoryViewSet(AuditedModelViewSetMixin, viewsets.ModelViewSet):
    queryset = Category.objects.all().prefetch_related('products', 'children')
    serializer_class = CategorySerializer
    permission_classes = [IsAuthenticated, CATEGORIES_PERMS]
    audit_module = 'categories'
    audit_reads = False
    # Categories are a small tree; paginating hid rows from the FE client-side search.
    pagination_class = None
    filter_backends = [filters.SearchFilter, NameSavedOrderingFilter]
    search_fields = ['name', 'description']
    ordering_fields = ['name', 'created_at']
    ordering = ['name']
    
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.category_service = CategoryService()
    
    def get_queryset(self):
        """Get queryset using service layer"""
        filters = {}
        if 'is_active' in self.request.query_params:
            filters['is_active'] = self.request.query_params.get('is_active')
        if 'parent' in self.request.query_params:
            filters['parent'] = self.request.query_params.get('parent')
        if 'exact_name' in self.request.query_params:
            filters['exact_name'] = self.request.query_params.get('exact_name')
        return self.category_service.build_queryset(filters)

    def get_serializer_class(self):
        if self.action == 'list':
            return CategoryListSerializer
        return CategorySerializer

    def get_permissions(self):
        if getattr(self, 'action', None) == 'destroy':
            from approvals.permissions import is_maker_checker_enabled

            if is_maker_checker_enabled():
                return [IsAuthenticated(), HasPermission('categories', 'update')]
        return [IsAuthenticated(), CATEGORIES_PERMS()]

    def update(self, request, *args, **kwargs):
        partial = kwargs.pop('partial', False)
        instance = self.get_object()
        serializer = self.get_serializer(instance, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)

        from approvals.category_integration import queue_category_deactivate
        from approvals.permissions import is_maker_checker_enabled
        from approvals.serializers import PendingChangeSerializer

        validated = dict(serializer.validated_data)
        pending = None
        if (
            is_maker_checker_enabled()
            and validated.get('is_active') is False
            and instance.is_active
            and 'is_active' in serializer.initial_data
        ):
            try:
                pending = queue_category_deactivate(request, instance)
            except ValidationError as exc:
                from rest_framework.exceptions import ValidationError as DRFValidationError

                if hasattr(exc, 'message_dict'):
                    raise DRFValidationError(exc.message_dict)
                raise DRFValidationError(str(exc))
            serializer.validated_data.pop('is_active', None)

        if serializer.validated_data:
            self.perform_update(serializer)
        elif pending is None:
            return Response(serializer.data)

        instance.refresh_from_db()
        data = self.get_serializer(instance).data
        if pending:
            return Response(
                {
                    'message': 'Change submitted for approval, not yet active.',
                    'pending_change': PendingChangeSerializer(pending).data,
                    'category': data,
                },
                status=status.HTTP_202_ACCEPTED,
            )
        return Response(data)

    def destroy(self, request, *args, **kwargs):
        from approvals.category_integration import queue_category_delete
        from approvals.permissions import is_maker_checker_enabled
        from approvals.serializers import PendingChangeSerializer

        if is_maker_checker_enabled():
            instance = self.get_object()
            try:
                pending = queue_category_delete(request, instance)
            except ValidationError as exc:
                from rest_framework.exceptions import ValidationError as DRFValidationError

                if hasattr(exc, 'message_dict'):
                    raise DRFValidationError(exc.message_dict)
                raise DRFValidationError(str(exc))
            return Response(
                {
                    'message': 'Change submitted for approval, not yet active.',
                    'pending_change': PendingChangeSerializer(pending).data,
                },
                status=status.HTTP_202_ACCEPTED,
            )
        return super().destroy(request, *args, **kwargs)

    @action(detail=True, methods=['get'])
    def products(self, request, pk=None):
        """Get all products in a category"""
        category = self.get_object()
        products = self.category_service.get_category_products(category.id, active_only=True)
        serializer = ProductListSerializer(products, many=True, context={'request': request})
        return Response(serializer.data)


class ProductViewSet(AuditedModelViewSetMixin, viewsets.ModelViewSet):
    queryset = Product.objects.all()
    serializer_class = ProductSerializer
    permission_classes = [IsAuthenticated, PRODUCTS_PERMS]
    audit_module = 'products'
    # POS opens product detail often — skip view spam; writes still audited.
    audit_reads = False
    parser_classes = [MultiPartParser, FormParser, JSONParser]
    filter_backends = [filters.SearchFilter, NameSavedOrderingFilter]
    search_fields = ['name', 'sku', 'barcode', 'description', 'supplier__name', 'category__name']
    ordering_fields = ['name', 'price', 'cost', 'created_at', 'stock_quantity', 'updated_at']
    ordering = ['name']
    
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.product_service = ProductService()

    def get_permissions(self):
        """Delete is checked in ``destroy`` itself: admins only, products not in use."""
        if getattr(self, 'action', None) in ('destroy', 'bulk_delete'):
            return [IsAuthenticated()]
        return [IsAuthenticated(), PRODUCTS_PERMS()]

    @staticmethod
    def _feature_disabled_response(feature_label: str):
        return Response(
            {'error': f'{feature_label} is disabled in store settings.'},
            status=status.HTTP_403_FORBIDDEN,
        )

    def get_serializer_class(self):
        if self.action == 'list':
            return ProductListSerializer
        return ProductSerializer

    def get_queryset(self):
        """Get queryset using service layer - all query logic moved to service"""
        filters = {}
        query_params = self.request.query_params
        
        # Extract all filter parameters, ignoring "undefined" values from frontend
        for param in ['is_active', 'category', 'subcategory', 'low_stock', 
                     'out_of_stock', 'track_stock', 'supplier', 'needs_restock',
                     'zero_cost']:
            if param in query_params:
                value = query_params.get(param)
                # Skip "undefined", "null", empty strings, and None values
                if value and value.lower() not in ['undefined', 'null', '']:
                    filters[param] = value
        
        qs = self.product_service.build_queryset(filters)
        if getattr(self, 'action', None) == 'list':
            from inventory.stock_layers import annotate_sale_price_pending

            qs = annotate_sale_price_pending(qs)
            # Gallery thumbs on POS/list without N+1 photo queries.
            qs = qs.prefetch_related('photos')
        # Detail only: prefetch open layers so stock_layers is not an N+1.
        if getattr(self, 'action', None) in ('retrieve', 'partial_update', 'update'):
            from inventory.stock_layers import open_layers_prefetch

            qs = qs.prefetch_related(open_layers_prefetch(), 'photos')
        return qs
    
    def perform_create(self, serializer):
        """Create product + variants in one transaction so a mid-create failure leaves no orphan."""
        from django.core.exceptions import ValidationError as DjangoValidationError
        from rest_framework.exceptions import ValidationError as DRFValidationError
        from django.db import IntegrityError
        import logging

        logger = logging.getLogger(__name__)
        try:
            with transaction.atomic():
                product = serializer.save()
                from accounts.models import AuditLog
                from utils.audit_events import log_product_write
                from inventory.stock_history import record_opening_stock_movement
                from settings.utils import get_current_branch

                log_product_write(
                    self.request, product, before=None, action=AuditLog.ACTION_CREATE
                )
                record_opening_stock_movement(
                    product=product,
                    user=self.request.user,
                    branch=get_current_branch(self.request),
                )

                if is_product_variants_enabled() and product.has_variants:
                    combinations = getattr(serializer, '_variant_combinations', None)
                    if combinations is not None:
                        from products.variant_combinations import sync_product_variant_combinations

                        sync_product_variant_combinations(product, combinations)
                    else:
                        sizes = product.available_sizes.all()
                        colors = product.available_colors.all()
                        if sizes.exists() or colors.exists():
                            self.product_service.variant_service.create_variants_for_product(
                                product,
                                sizes=[s.id for s in sizes] if sizes.exists() else None,
                                colors=[c.id for c in colors] if colors.exists() else None,
                            )
                elif product.has_variants:
                    product.has_variants = False
                    product.available_sizes.clear()
                    product.available_colors.clear()
                    product.save(update_fields=['has_variants'])
        except (IntegrityError, DjangoValidationError) as e:
            logger.error(f"Error creating product: {e}", exc_info=True)
            if isinstance(e, DjangoValidationError):
                raise DRFValidationError(
                    e.message_dict if hasattr(e, 'message_dict') else e.messages
                ) from e
            raise DRFValidationError({
                'variants': (
                    'Could not create one or more variants (duplicate SKU or conflicting '
                    'option). Check that color/size names are distinct, then try again.'
                ),
            }) from e
        except Exception as e:
            logger.error(f"Error creating product: {e}", exc_info=True)
            raise
    
    def update(self, request, *args, **kwargs):
        partial = kwargs.pop('partial', False)
        instance = self.get_object()
        serializer = self.get_serializer(instance, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)

        from approvals.integration import queue_product_sensitive_update, split_product_payload
        from approvals.reason_rules import split_initial_vs_change_sensitive
        from approvals.serializers import PendingChangeSerializer

        from approvals.permissions import is_maker_checker_enabled

        validated = dict(serializer.validated_data)
        submitted_keys = set(serializer.initial_data.keys())
        
        sensitive, _immediate = split_product_payload(
            validated,
            submitted_keys=submitted_keys,
        )
        # Handle nested variant sensitive fields submitted as part of the
        # product payload. For existing variants (with `id`) we queue any
        # sensitive changes similarly to the dedicated variant endpoints.
        variant_pending_map = {}
        pending_changes = []
        variant_list = []
        if 'variants' in serializer.initial_data or 'variants' in validated:
            from approvals.variant_integration import (
                split_variant_payload,
                queue_variant_sensitive_update,
            )
            from products.models import ProductVariant
            # Use validated list if available (contains parsed ints etc.)
            variant_list = validated.get('variants') or serializer.validated_data.get('variants') or []
            from products.catalog_access import drop_on_hand_from_catalog_edit

            for raw_v in variant_list:
                drop_on_hand_from_catalog_edit(raw_v)
            for raw_v in variant_list:
                # raw_v may be a dict representing variant data
                vid = raw_v.get('id') if isinstance(raw_v, dict) else None
                if not vid:
                    continue
                try:
                    variant_obj = ProductVariant.objects.get(pk=int(vid))
                except Exception:
                    continue
                v_validated = raw_v
                v_submitted_keys = set(raw_v.keys()) if isinstance(raw_v, dict) else None
                v_sensitive, _v_immediate = split_variant_payload(
                    v_validated,
                    submitted_keys=v_submitted_keys,
                )
                try:
                    pending = queue_variant_sensitive_update(request, variant_obj, v_sensitive)
                except ValidationError as exc:
                    from rest_framework.exceptions import ValidationError as DRFValidationError

                    if hasattr(exc, 'message_dict'):
                        raise DRFValidationError(exc.message_dict)
                    raise DRFValidationError(str(exc))
                if pending is not None:
                    # Remove sensitive keys for this variant so serializer doesn't apply them immediately
                    variant_pending_map[variant_obj.pk] = list(v_sensitive.keys())
                    # Also strip sensitive keys from the corresponding validated entry
                    for k in (v_sensitive or {}).keys():
                        raw_v.pop(k, None)
                    pending_changes.append(pending)
        # If a user submitted sensitive fields but validation stripped them
        # (e.g., managers cannot write cost directly), preserve the original
        # submitted values so maker-checker can queue the proposal.
        from approvals.registry import PRODUCT_SENSITIVE_FIELDS as _PSF
        for k in (submitted_keys & set(_PSF)):
            if k not in sensitive and k in serializer.initial_data:
                sensitive[k] = serializer.initial_data.get(k)
        from products.catalog_access import drop_on_hand_from_catalog_edit

        drop_on_hand_from_catalog_edit(sensitive, serializer.validated_data)
        _initial, change_sensitive = split_initial_vs_change_sensitive(instance, sensitive)

        product_pending = None
        try:
            product_pending = queue_product_sensitive_update(request, instance, change_sensitive)
            if product_pending is not None:
                pending_changes.append(product_pending)
        except ValidationError as exc:
            from rest_framework.exceptions import ValidationError as DRFValidationError

            if hasattr(exc, 'message_dict'):
                raise DRFValidationError(exc.message_dict)
            raise DRFValidationError(str(exc))

        if product_pending is not None:
            for key in change_sensitive:
                serializer.validated_data.pop(key, None)
        elif is_maker_checker_enabled() and change_sensitive:
            from rest_framework.exceptions import ValidationError as DRFValidationError

            raise DRFValidationError(
                {'reason': 'A reason is required for price, stock, or status changes.'}
            )

        from products.gallery import request_changes_photos

        if serializer.validated_data or request_changes_photos(request):
            self.perform_update(serializer)
        elif not pending_changes:
            return Response(self.get_serializer(instance).data)

        instance.refresh_from_db()
        data = self.get_serializer(instance).data
        if pending_changes:
            # Return the first pending change in the response for compatibility
            first_pending = pending_changes[0]
            return Response(
                {
                    'message': 'Change submitted for approval, not yet active.',
                    'pending_change': PendingChangeSerializer(first_pending).data,
                    'product': data,
                },
                status=status.HTTP_202_ACCEPTED,
            )
        return Response(data)

    def perform_update(self, serializer):
        """Update product - serializer handles update, service handles variant changes"""
        from accounts.models import AuditLog
        from utils.audit_events import log_product_write

        from products.gallery import request_changes_photos

        if not serializer.validated_data and not request_changes_photos(self.request):
            return serializer.instance

        instance = serializer.instance
        old_has_variants = instance.has_variants
        old_size_ids = set(instance.available_sizes.values_list('id', flat=True))
        old_color_ids = set(instance.available_colors.values_list('id', flat=True))

        before = None
        if instance and instance.pk:
            before = self.get_queryset().get(pk=instance.pk)

        with transaction.atomic():
            product = serializer.save()
            log_product_write(
                self.request, product, before=before, action=AuditLog.ACTION_UPDATE
            )

            sizes = product.available_sizes.all()
            colors = product.available_colors.all()
            new_size_ids = set(sizes.values_list('id', flat=True))
            new_color_ids = set(colors.values_list('id', flat=True))
            variant_matrix_changed = (
                old_has_variants != product.has_variants
                or old_size_ids != new_size_ids
                or old_color_ids != new_color_ids
            )

            combinations = getattr(serializer, '_variant_combinations', None)
            if (
                is_product_variants_enabled()
                and product.has_variants
                and combinations is not None
            ):
                from products.variant_combinations import sync_product_variant_combinations

                sync_product_variant_combinations(
                    product, combinations, apply_opening_stock=False,
                )
            elif (
                is_product_variants_enabled()
                and product.has_variants
                and variant_matrix_changed
                and (new_size_ids or new_color_ids)
            ):
                ProductVariant.objects.filter(product=product).delete()
                self.product_service.variant_service.create_variants_for_product(
                    product,
                    sizes=list(new_size_ids) if new_size_ids else None,
                    colors=list(new_color_ids) if new_color_ids else None,
                )
                from products.stock_utils import sync_product_stock_from_variants

                sync_product_stock_from_variants(product)
            elif not product.has_variants or not is_product_variants_enabled():
                # Feature off or flag cleared — sell as a simple product
                if product.has_variants:
                    product.has_variants = False
                    product.available_sizes.clear()
                    product.available_colors.clear()
                    product.save(update_fields=['has_variants'])
                ProductVariant.objects.filter(product=product).delete()

    def destroy(self, request, *args, **kwargs):
        from accounts.models import AuditLog
        from products.deletion import (
            permanently_delete_product,
            require_product_delete_admin,
        )
        from utils.audit_events import log_product_write

        require_product_delete_admin(request.user)
        instance = self.get_object()
        try:
            permanently_delete_product(instance)
        except ValidationError as exc:
            return Response(
                {'error': ' '.join(exc.messages)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        log_product_write(request, instance, before=None, action=AuditLog.ACTION_DELETE)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=['get'])
    def check_duplicate(self, request):
        """Tell the form, while typing, that a product with this name already exists."""
        from products.duplicates import duplicate_product_message, find_duplicate_product

        exclude = request.query_params.get('exclude')
        try:
            exclude_id = int(exclude) if exclude else None
        except (TypeError, ValueError):
            exclude_id = None
        existing = find_duplicate_product(request.query_params.get('name'), exclude_id=exclude_id)
        if not existing:
            return Response({'duplicate': None})
        return Response(
            {
                'duplicate': {
                    'id': existing.id,
                    'name': existing.name,
                    'sku': existing.sku,
                    'is_active': existing.is_active,
                },
                'message': duplicate_product_message(existing),
            }
        )

    @action(detail=False, methods=['get'])
    def search(self, request):
        """Quick search endpoint for POS"""
        try:
            query = request.query_params.get('q', '').strip()
            if not query:
                return Response([])
            
            # Safely parse limit parameter with validation
            limit_param = request.query_params.get('limit', '10')
            try:
                limit = int(limit_param)
                # Validate limit is reasonable (between 1 and 1000)
                if limit < 1:
                    limit = 10
                elif limit > 1000:
                    limit = 1000
            except (ValueError, TypeError):
                limit = 10
            
            products = self.product_service.search_products(query, limit)
            serializer = ProductSearchSerializer(products, many=True)
            return Response(serializer.data)
        except Exception as e:
            import logging
            logger = logging.getLogger(__name__)
            logger.error(f"Error in product search: {e}", exc_info=True)
            return Response(
                {'error': 'An error occurred while searching products'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )

    @action(detail=False, methods=['get'])
    def low_stock(self, request):
        """
        Low-stock alert rows: simple products + individual low variants.

        Variant parents are never returned as a summed total — only the
        matching variant line (qty and label).
        """
        from products.stock_alerts import list_stock_alert_items

        return Response(list_stock_alert_items(kind='low_stock'))

    @action(detail=False, methods=['get'])
    def out_of_stock(self, request):
        """
        Out-of-stock alert rows: simple products + individual empty variants.

        Only variants with stock_quantity == 0 are listed for variant products.
        """
        from products.stock_alerts import list_stock_alert_items

        return Response(list_stock_alert_items(kind='out_of_stock'))

    @action(detail=False, methods=['post'])
    def bulk_update(self, request):
        """Bulk update products"""
        if not products_bulk_operations_enabled():
            return self._feature_disabled_response('Bulk operations')
        serializer = BulkProductUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        
        product_ids = serializer.validated_data['product_ids']
        update_data = serializer.validated_data['update_data']
        
        try:
            updated_count = self.product_service.bulk_update_products(product_ids, update_data)
            return Response({
                'message': f'{updated_count} products updated successfully',
                'updated_count': updated_count
            })
        except Exception as e:
            return Response(
                {'error': str(e)},
                status=status.HTTP_400_BAD_REQUEST
            )

    @action(detail=False, methods=['post'])
    def bulk_delete(self, request):
        """Permanently delete products added in error (admins only)."""
        from products.deletion import require_product_delete_admin

        if not products_bulk_operations_enabled():
            return self._feature_disabled_response('Bulk operations')
        require_product_delete_admin(request.user)
        product_ids = request.data.get('product_ids', [])
        
        if not product_ids:
            return Response(
                {'error': 'No product IDs provided'},
                status=status.HTTP_400_BAD_REQUEST
            )
        
        try:
            result = self.product_service.bulk_delete_products(product_ids)
        except Exception as e:
            return Response(
                {'error': str(e)},
                status=status.HTTP_400_BAD_REQUEST
            )
        deleted_count = result['deleted_count']
        message = f'{deleted_count} products deleted successfully'
        if result['skipped']:
            message += f'; {len(result["skipped"])} kept because they are in use'
        return Response({
            'message': message,
            'deleted_count': deleted_count,
            'skipped': result['skipped'],
        })

    @action(detail=False, methods=['post'])
    def bulk_activate(self, request):
        """Bulk activate products"""
        if not products_bulk_operations_enabled():
            return self._feature_disabled_response('Bulk operations')
        product_ids = request.data.get('product_ids', [])
        
        if not product_ids:
            return Response(
                {'error': 'No product IDs provided'},
                status=status.HTTP_400_BAD_REQUEST
            )
        
        try:
            updated_count = self.product_service.bulk_activate_products(product_ids)
            return Response({
                'message': f'{updated_count} products activated successfully',
                'updated_count': updated_count
            })
        except Exception as e:
            return Response(
                {'error': str(e)},
                status=status.HTTP_400_BAD_REQUEST
            )

    @action(detail=False, methods=['post'])
    def bulk_deactivate(self, request):
        """Bulk deactivate products"""
        if not products_bulk_operations_enabled():
            return self._feature_disabled_response('Bulk operations')
        product_ids = request.data.get('product_ids', [])
        
        if not product_ids:
            return Response(
                {'error': 'No product IDs provided'},
                status=status.HTTP_400_BAD_REQUEST
            )
        
        try:
            updated_count = self.product_service.bulk_deactivate_products(product_ids)
            return Response({
                'message': f'{updated_count} products deactivated successfully',
                'updated_count': updated_count
            })
        except Exception as e:
            return Response(
                {'error': str(e)},
                status=status.HTTP_400_BAD_REQUEST
            )

    @action(detail=False, methods=['get'])
    def statistics(self, request):
        """Get product statistics"""
        try:
            stats = self.product_service.get_product_statistics()
            serializer = ProductStatisticsSerializer(stats)
            return Response(serializer.data)
        except Exception as e:
            import logging
            logger = logging.getLogger(__name__)
            logger.error(f"Error getting product statistics: {e}", exc_info=True)
            return Response(
                {'error': f'Error calculating statistics: {str(e)}'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )

    @action(detail=False, methods=['get'])
    def export(self, request):
        """Export products to CSV with all fields matching the template format"""
        if not products_csv_import_export_enabled():
            return self._feature_disabled_response('CSV import/export')
        products = self.get_queryset()
        
        csv_data = self.product_service.export_products_to_csv(products)
        
        # Create response with BOM first for Excel compatibility, then CSV data
        response = HttpResponse(content_type='text/csv; charset=utf-8')
        response['Content-Disposition'] = 'attachment; filename="products_export.csv"'
        # Write BOM for Excel compatibility (must be first)
        response.write('\ufeff')
        # Write CSV data
        response.write(csv_data)
        
        return response

    @action(detail=False, methods=['post'])
    def import_csv(self, request):
        """Import products from CSV - supports template format"""
        if not products_csv_import_export_enabled():
            return self._feature_disabled_response('CSV import/export')
        if 'file' not in request.FILES:
            return Response(
                {'error': 'No file provided'},
                status=status.HTTP_400_BAD_REQUEST
            )
        
        file = request.FILES['file']
        try:
            results = self.product_service.import_products_from_csv(file, user=request.user)
            
            message = f'Import completed: {results["created"]} created, {results["updated"]} updated'
            if results['errors']:
                message += f'. {len(results["errors"])} errors occurred.'
            
            return Response({
                'message': message,
                'created_count': results['created'],
                'updated_count': results['updated'],
                'errors': results['errors'][:10]  # Limit errors to first 10
            })
            
        except Exception as e:
            return Response(
                {'error': f'Import failed: {str(e)}'},
                status=status.HTTP_400_BAD_REQUEST
            )
