"""
Sales service layer - handles all sales business logic
Moved from be/services/sales_service.py to be/sales/services.py
"""
from typing import Optional, List, Dict, Any
from decimal import Decimal
from sales.item_consolidation import consolidate_sale_items_data
from datetime import timedelta
from django.db import transaction
from django.db.models import Q, Sum, Count, Avg, F, QuerySet
from django.core.exceptions import ValidationError
from django.utils import timezone
from .models import (
    Sale,
    SaleItem,
    SaleItemLayerAllocation,
    Invoice,
    InvoiceItem,
    Payment,
    Customer,
    PaymentPlan,
    CustomerWalletTransaction,
)
from products.models import Product, ProductVariant
from products.status_rules import get_operational_product, get_operational_variant
from approvals.effective import approved_sellable_stock_quantity
from products.stock_utils import (
    active_variant_stock_sum,
    default_sale_unit_price,
    sellable_unit_price,
    sellable_unit_cost,
)
from inventory.models import StockMovement
from inventory.stock_layers import apply_fifo_sale_drain, layers_enabled, plan_fifo_allocations
from settings.models import Branch
from settings.utils import get_current_branch, get_current_tenant, is_branch_support_enabled
from settings.feature_flags import is_product_variants_enabled
from services.base import BaseService
from services.datetime_filters import inclusive_end_datetime, inclusive_start_datetime

HOLDING_MAX_AGE = timedelta(hours=12)
import logging

logger = logging.getLogger(__name__)


def _sale_books_date(sale):
    """Local calendar day for invoice/payment books (never raw UTC ``.date()``)."""
    from accounting.services import sale_books_date

    return sale_books_date(sale)


class SaleService(BaseService):
    """Service for sale operations"""
    
    def __init__(self):
        super().__init__(Sale)
    
    def build_queryset(self, filters: Optional[Dict[str, Any]] = None, request=None) -> QuerySet:
        """
        Build queryset with filters for sale listing.
        Moves query building logic from views to service layer.
        
        Args:
            filters: Dictionary with filter parameters:
                - branch_id: int (branch ID)
                - show_all: bool or str ('true'/'false')
                - date_from: str (date string)
                - date_to: str (date string)
                - payment_method: str
                - search: str (search term)
            request: HttpRequest (optional, for branch detection)
        
        Returns:
            QuerySet of sales with proper select_related/prefetch_related
        """
        queryset = self.model.objects.all().select_related(
            'cashier', 'served_by', 'branch', 'customer'
        ).prefetch_related(
            'items__product',
            'items__variant',
            'items__size',
            'items__color',
            'items__refund_lines',
            'items__layer_allocations',
            'refunds',
        )

        if not filters:
            filters = {}

        # Handle branch filtering
        if is_branch_support_enabled():
            show_all = filters.get('show_all', 'false')
            if isinstance(show_all, str):
                show_all = show_all.lower() == 'true'

            if not show_all:
                branch_id = filters.get('branch_id')
                if not branch_id and request:
                    current_branch = get_current_branch(request)
                    if current_branch:
                        branch_id = current_branch.id

                if branch_id:
                    try:
                        # Field/load sales created without a branch must still
                        # appear in History and open on Sale Detail.
                        queryset = queryset.filter(
                            Q(branch_id=int(branch_id)) | Q(branch_id__isnull=True)
                        )
                    except (ValueError, TypeError):
                        queryset = queryset.none()

        # Payment method filter
        payment_method = filters.get('payment_method')
        if payment_method:
            queryset = queryset.filter(payment_method=payment_method)

        # Search filter
        search = filters.get('search')
        if search:
            queryset = queryset.filter(
                Q(sale_number__icontains=search) |
                Q(cashier__username__icontains=search) |
                Q(customer__name__icontains=search) |
                Q(customer__customer_code__icontains=search) |
                Q(notes__icontains=search)
            )

        customer_id = filters.get('customer_id')
        if customer_id:
            try:
                queryset = queryset.filter(customer_id=int(customer_id))
            except (ValueError, TypeError):
                queryset = queryset.none()

        sale_origin = filters.get('sale_origin')
        if sale_origin == 'field':
            queryset = queryset.filter(entry_source='field')
        elif sale_origin == 'field_load':
            queryset = queryset.filter(entry_source='field_load')
        elif sale_origin == 'shop':
            queryset = queryset.exclude(entry_source__in=('field', 'field_load'))

        # Status first so voided/cancelled date filters use void/cancel day, not sale day.
        from sales.sale_completion_approval import (
            annotate_sale_approval_state,
            awaiting_approval_queue_q,
        )
        from sales.rollback import annotate_sale_rollback_pending

        queryset = annotate_sale_approval_state(queryset)
        queryset = annotate_sale_rollback_pending(queryset)
        status = filters.get('status')
        date_from = inclusive_start_datetime(filters.get('date_from'))
        date_to = inclusive_end_datetime(filters.get('date_to'))

        # Permanently removed sales stay out of every list/history tab.
        if status != 'discarded':
            queryset = queryset.exclude(status='discarded')
        # Abandoned drafts (cancel-holding) are not sales history unless asked.
        if status != 'cancelled':
            queryset = queryset.exclude(status='cancelled')

        if status == 'pending_approval':
            if date_from:
                queryset = queryset.filter(occurred_at__gte=date_from)
            if date_to:
                queryset = queryset.filter(occurred_at__lte=date_to)
            queryset = queryset.filter(awaiting_approval_queue_q())
        elif status == 'voided':
            # Fully voided / rolled-back sales stay status=completed with refund_status.
            # Date range = when the void/refund was recorded (past sales voided today match).
            queryset = queryset.filter(status='completed', refund_status='refunded')
            if date_from:
                queryset = queryset.filter(refunds__created_at__gte=date_from)
            if date_to:
                queryset = queryset.filter(refunds__created_at__lte=date_to)
            if date_from or date_to:
                queryset = queryset.distinct()
        elif status == 'cancelled':
            queryset = queryset.filter(status='cancelled')
            # Cancelled drafts never posted — filter by when the row was last updated.
            if date_from:
                queryset = queryset.filter(updated_at__gte=date_from)
            if date_to:
                queryset = queryset.filter(updated_at__lte=date_to)
        elif status == 'completed':
            # History "Completed" tab hides fully voided rows (see Voided tab).
            queryset = queryset.filter(status='completed').exclude(refund_status='refunded')
            if date_from:
                queryset = queryset.filter(occurred_at__gte=date_from)
            if date_to:
                queryset = queryset.filter(occurred_at__lte=date_to)
        elif status:
            queryset = queryset.filter(status=status)
            if date_from:
                queryset = queryset.filter(occurred_at__gte=date_from)
            if date_to:
                queryset = queryset.filter(occurred_at__lte=date_to)
        else:
            if date_from:
                queryset = queryset.filter(occurred_at__gte=date_from)
            if date_to:
                queryset = queryset.filter(occurred_at__lte=date_to)
            if filters.get('include_holding') not in (True, 'true', '1', 1):
                # Keep holdings that need salesperson action; hide ordinary drafts.
                queryset = queryset.exclude(
                    Q(status='holding') & Q(_has_rejected_sale_complete=False)
                )
            if filters.get('include_pending_approval') not in (True, 'true', '1', 1):
                queryset = queryset.exclude(status='pending_approval')

        # Own sales only unless admin / sales.view_all.
        # Managers with sales.approve see every cashier's waiting sales.
        # Field Sales only see field-origin sales (not shop POS) — that is their
        # working set for history, daily tracker, and commission.
        from sales.sale_completion_approval import user_can_complete_sales
        from sales.visibility import (
            is_field_sales_user,
            own_sales_q,
            user_sees_all_sales,
        )

        if request is not None and getattr(request, 'user', None) is not None:
            user = request.user
            if getattr(user, 'is_authenticated', False):
                sees_all_pending = (
                    status == 'pending_approval' and user_can_complete_sales(user)
                )
                if user_sees_all_sales(user) or sees_all_pending:
                    cashier_id = filters.get('cashier_id')
                    if cashier_id not in (None, ''):
                        try:
                            cid = int(cashier_id)
                            queryset = queryset.filter(
                                Q(cashier_id=cid) | Q(served_by_id=cid)
                            )
                        except (TypeError, ValueError):
                            queryset = queryset.none()
                elif user_can_complete_sales(user):
                    queryset = queryset.filter(
                        own_sales_q(user) | Q(status='pending_approval')
                    )
                else:
                    queryset = queryset.filter(own_sales_q(user))

                if is_field_sales_user(user) and not user_sees_all_sales(user):
                    queryset = queryset.filter(entry_source__in=('field', 'field_load'))

        return queryset
    
    def validate_sale_items(
        self,
        items_data: List[Dict[str, Any]],
        *,
        check_stock: bool = True,
        user=None,
    ) -> List[Dict[str, Any]]:
        """Validate sale items; optionally enforce stock (checkout only)."""
        items_data = consolidate_sale_items_data(items_data or [])
        validated_items = []
        
        for item_data in items_data:
            product_id = item_data.get('product_id')
            variant_id = item_data.get('variant_id')
            quantity = item_data.get('quantity', 1)
            
            if not product_id:
                raise ValidationError("Product ID is required for each item")
            
            try:
                product = get_operational_product(product_id)
            except Product.DoesNotExist:
                raise ValidationError(f"Product with id {product_id} not found")
            
            variant = None
            if variant_id and is_product_variants_enabled():
                try:
                    variant = get_operational_variant(variant_id, product)
                except ProductVariant.DoesNotExist:
                    if int(variant_id) == int(product_id):
                        raise ValidationError(
                            f'Invalid variant_id {variant_id}: it matches product_id. '
                            'Use the ProductVariant id from size/color selection, not the product id.'
                        )
                    raise ValidationError(
                        f'Variant with id {variant_id} not found for product {product_id}'
                    )
            elif variant_id and not is_product_variants_enabled():
                # Ignore stale variant_id from clients when the feature is off.
                variant_id = None
            
            # Stock is enforced at checkout, not while saving holding drafts.
            if check_stock and product.track_stock:
                from inventory.checkpoint_services import assert_product_sellable

                assert_product_sellable(product, variant)
                stock_quantity = approved_sellable_stock_quantity(product, variant)
                if stock_quantity < quantity:
                    stock_info = variant.sku if variant else product.name
                    raise ValidationError(
                        f"Insufficient stock for {stock_info}. Available: {stock_quantity}"
                    )
            
            from accounts.sensitive_edits import validate_sale_unit_price_override

            override = item_data.get('unit_price')
            validate_sale_unit_price_override(
                user,
                product=product,
                variant=variant,
                override=override,
            )

            variant_id = variant.id if variant is not None else None
            plan = plan_fifo_allocations(
                product_id=product.id,
                variant_id=variant_id,
                quantity=int(quantity),
            )
            # Still needed even when catalog cost is mandatory: stock for
            # has_variants lives on size/colour layers. Selling without a size
            # calls plan_fifo_allocations(variant_id=None) which only sees empty
            # *parent* layers → planned cost 0. Mirror the stock-drain path and
            # plan FIFO across active variants instead.
            if (
                variant is None
                and product.has_variants
                and is_product_variants_enabled()
            ):
                planned_cost = sum(
                    Decimal(str(c.get('unit_cost') or 0)) * int(c.get('quantity') or 0)
                    for c in (plan or [])
                )
                if planned_cost <= 0:
                    plan = self._plan_fifo_across_variants(product, int(quantity))

            # Cross-layer cart qty → split sale lines (clear receipts) unless
            # the cashier overrode unit price (keep one line, stamp allocations).
            # Each chunk still charges Retail (MRP) by default; wholesale is the floor.
            if (
                layers_enabled()
                and override is None
                and len(plan) > 1
            ):
                retail = default_sale_unit_price(product, variant)
                for chunk in plan:
                    qty = int(chunk['quantity'])
                    unit_price = retail
                    unit_cost = Decimal(str(chunk['unit_cost']))
                    if product.track_stock and unit_cost <= 0:
                        raise ValidationError(
                            f'"{product.name}" has no cost on stock layers. '
                            'Set cost on each size/colour (or purchase with cost) before selling.'
                        )
                    validated_items.append({
                        'product': product,
                        'variant': variant,
                        'quantity': qty,
                        'unit_price': unit_price,
                        'unit_cost': unit_cost,
                        'subtotal': Decimal(str(qty)) * unit_price,
                        'layer_plan': [chunk],
                    })
                continue

            if override is not None:
                unit_price = sellable_unit_price(product, variant, override=override)
            else:
                # Default charge = Retail (MRP); wholesale when MRP is unset.
                unit_price = default_sale_unit_price(product, variant)
                if unit_price <= 0 and plan:
                    unit_price = Decimal(str(plan[0]['unit_sell_price']))
                if unit_price <= 0:
                    unit_price = sellable_unit_price(product, variant)

            if plan:
                total_cost = sum(
                    Decimal(str(c['unit_cost'])) * int(c['quantity']) for c in plan
                )
                unit_cost = (total_cost / Decimal(str(quantity))).quantize(
                    Decimal('0.01')
                )
            else:
                unit_cost = sellable_unit_cost(product, variant)

            if product.track_stock and Decimal(str(unit_cost or 0)) <= 0:
                raise ValidationError(
                    f'"{product.name}" has no cost set. '
                    'Set cost on the product or its sizes/colours before selling — '
                    'all goods must have a cost for trading profit.'
                )

            validated_items.append({
                'product': product,
                'variant': variant,
                'quantity': quantity,
                'unit_price': Decimal(str(unit_price)),
                'unit_cost': unit_cost,
                'subtotal': Decimal(str(quantity)) * Decimal(str(unit_price)),
                'layer_plan': plan,
            })
        
        return validated_items

    def _plan_fifo_across_variants(self, product, quantity: int) -> list:
        """Same order as ``_create_sale_stock_movements`` when no size is selected."""
        remaining = int(quantity or 0)
        plan: list = []
        if remaining <= 0:
            return plan
        variants = product.variants.filter(is_active=True, stock_quantity__gt=0).order_by('id')
        for v in variants:
            if remaining <= 0:
                break
            take = min(remaining, int(v.stock_quantity or 0))
            if take <= 0:
                continue
            plan.extend(
                plan_fifo_allocations(
                    product_id=product.id,
                    variant_id=v.id,
                    quantity=take,
                )
            )
            remaining -= take
        if remaining > 0 and not plan:
            # No open variant stock — catalog fallback via any active variant / parent.
            plan = plan_fifo_allocations(
                product_id=product.id,
                variant_id=None,
                quantity=int(quantity),
            )
        elif remaining > 0:
            first = product.variants.filter(is_active=True).order_by('id').first()
            plan.extend(
                plan_fifo_allocations(
                    product_id=product.id,
                    variant_id=first.id if first else None,
                    quantity=remaining,
                )
            )
        return plan

    def _create_sale_stock_movements(
        self,
        *,
        branch,
        user,
        reference: str,
        notes: str,
        product,
        variant,
        quantity: int,
        unit_cost,
        sale_item: Optional[SaleItem] = None,
    ):
        """
        Reduce stock for one sale line (FIFO across variants when no size was picked).

        With stock validation on, an oversell raises. With it off the sale still
        reduces stock, but only down to zero (stock may never be negative).
        When layers are enabled, drains StockLayer FIFO and stamps allocations.
        """
        from sales.module_settings import sales_validate_stock_before_sale

        if not product.track_stock:
            return
        strict = sales_validate_stock_before_sale()
        requested = int(quantity)

        def record(target_variant, qty, *, short=0, line_unit_cost=None):
            if qty <= 0:
                return
            cost = line_unit_cost if line_unit_cost is not None else unit_cost
            cost = Decimal(str(cost or 0))
            line_notes = notes
            if short > 0:
                line_notes = f'{notes} (oversold by {short}; stock was already used up)'
            StockMovement.objects.create(
                branch=branch,
                product=product,
                variant=target_variant,
                movement_type='sale',
                quantity=qty,
                unit_cost=cost,
                total_cost=qty * cost,
                reference=reference,
                user=user,
                notes=line_notes,
            )

        def capped(available):
            if strict:
                return requested, 0
            take = min(requested, max(0, int(available or 0)))
            return take, requested - take

        def drain_and_record(target_variant, qty, *, short=0):
            if qty <= 0:
                return
            if layers_enabled():
                applied = apply_fifo_sale_drain(
                    product_id=product.id,
                    variant_id=target_variant.id if target_variant is not None else None,
                    quantity=qty,
                )
                if sale_item is not None and applied:
                    SaleItemLayerAllocation.objects.bulk_create(
                        [
                            SaleItemLayerAllocation(
                                sale_item=sale_item,
                                stock_layer=chunk.get('layer'),
                                quantity=int(chunk['quantity']),
                                unit_cost=Decimal(str(chunk['unit_cost'])),
                                unit_sell_price=Decimal(str(chunk['unit_sell_price'])),
                            )
                            for chunk in applied
                        ]
                    )
                for chunk in applied:
                    record(
                        target_variant,
                        int(chunk['quantity']),
                        short=short if chunk is applied[-1] else 0,
                        line_unit_cost=chunk['unit_cost'],
                    )
                return
            record(target_variant, qty, short=short)

        active_variants = product.variants.filter(is_active=True).order_by('id')
        # Parent stock of a variant product is re-synced from its variants, so a
        # parent-only movement would be wiped out — always draw from variants.
        if variant is None and product.has_variants and active_variants.exists():
            remaining = requested
            for v in active_variants.filter(stock_quantity__gt=0):
                if remaining <= 0:
                    break
                take = min(remaining, v.stock_quantity)
                remaining -= take
                drain_and_record(v, take)
            if remaining > 0:
                if strict:
                    drain_and_record(active_variants.first(), remaining)
                else:
                    logger.warning(
                        'Sale %s oversold %s by %s; stock already at zero',
                        reference, product.name, remaining,
                    )
            return

        if variant is not None:
            available = (
                ProductVariant.objects.filter(pk=variant.pk)
                .values_list('stock_quantity', flat=True).first()
            )
            take, short = capped(available)
            drain_and_record(variant, take, short=short)
            return

        available = (
            Product.objects.filter(pk=product.pk)
            .values_list('stock_quantity', flat=True).first()
        )
        take, short = capped(available)
        drain_and_record(None, take, short=short)

    def _user_holdings_q(self, user):
        """Holdings the user may resume — cashier or served_by (returned corrections)."""
        return Q(cashier=user) | Q(served_by=user)

    def _lock_open_holding(self, holding, user):
        """Lock one open draft so two saves cannot insert the same lines.

        The draft sync and checkout can both replace lines at once. Without
        this lock each insert survives, and the next save adds the quantities
        (28 and 28 become one line of 56).

        Args:
            holding: Sale already loaded for this cashier. ``pk`` is 1–2^31-1.
                None returns None.
            user: Cashier or served-by user allowed to edit the draft.

        Returns:
            The locked Sale while its status is still ``holding`` for this
            user. None when the row was completed, missing, or belongs to
            someone else (0 rows).

        Raises:
            Nothing. The caller opens a new draft when this returns None.
        """
        if holding is None or not getattr(holding, 'pk', None):
            return None
        return (
            self.model.objects.select_for_update()
            .filter(self._user_holdings_q(user), pk=holding.pk, status='holding')
            .first()
        )

    def get_active_holding(self, user, branch: Optional[Branch] = None) -> Optional[Sale]:
        """Return the user's open holding invoice for this branch, if any.

        Returned-for-correction holdings (including previously completed sales)
        are preferred over ordinary drafts so the salesperson sees the fix first.
        """
        self.purge_stale_holdings(user, branch=branch)
        qs = self.model.objects.filter(
            self._user_holdings_q(user),
            status='holding',
        ).prefetch_related('items__product', 'items__variant')
        if branch:
            qs = qs.filter(branch=branch)
        holdings = list(qs.order_by('-updated_at')[:20])
        if not holdings:
            return None
        from sales.sale_completion_approval import sale_needs_salesperson_action

        for holding in holdings:
            if sale_needs_salesperson_action(holding):
                return holding
        return holdings[0]

    def purge_stale_holdings(
        self,
        user,
        branch: Optional[Branch] = None,
        max_age=None,
    ) -> int:
        """Purge (discard) holding drafts older than max_age (default 12 hours)."""
        max_age = max_age or HOLDING_MAX_AGE
        cutoff = timezone.now() - max_age
        qs = self.model.objects.filter(
            self._user_holdings_q(user),
            status='holding',
            updated_at__lt=cutoff,
        )
        if branch:
            qs = qs.filter(branch=branch)
        from sales.sale_completion_approval import sale_needs_salesperson_action

        purged = 0
        for holding in qs:
            if sale_needs_salesperson_action(holding):
                continue
            self.cancel_holding_sale(holding)
            purged += 1
        return purged

    @transaction.atomic
    def save_holding_sale(
        self,
        user,
        items_data: List[Dict[str, Any]],
        *,
        branch: Optional[Branch] = None,
        customer: Optional[Customer] = None,
        tax_amount: Decimal = Decimal('0'),
        discount_amount: Decimal = Decimal('0'),
        notes: str = '',
        holding_id: Optional[int] = None,
        client_channel: Optional[str] = None,
        payment_method: Optional[str] = None,
        payment_reference: Optional[str] = None,
        amount_paid: Optional[Decimal] = None,
    ) -> Sale:
        """
        Create or update a holding (draft) sale. Does NOT move stock or post
        accounting entries — those happen in ``complete_holding_sale``.

        The open draft row is locked for the whole replace. Two overlapping
        saves (draft sync and checkout) therefore cannot both insert the same
        quantity. Each line quantity is 1–1_000_000. An empty item list clears
        the draft lines.
        """
        from accounts.sensitive_edits import clamp_holding_financial_adjustments
        from sales.sale_completion_approval import sale_needs_salesperson_action

        tax_amount, discount_amount = clamp_holding_financial_adjustments(
            user, tax_amount, discount_amount
        )
        validated_items = (
            self.validate_sale_items(items_data, check_stock=False, user=user)
            if items_data
            else []
        )

        subtotal = sum(item['subtotal'] for item in validated_items)
        total = subtotal + tax_amount - discount_amount

        holding = None
        if holding_id:
            holding = self.model.objects.filter(
                self._user_holdings_q(user),
                id=holding_id,
                status='holding',
            ).first()
        if not holding:
            holding = self.get_active_holding(user, branch)

        if holding:
            holding = self._lock_open_holding(holding, user)
        if holding:
            correcting = sale_needs_salesperson_action(holding)
            holding.items.all().delete()
            holding.customer = customer
            holding.branch = branch or holding.branch
            holding.subtotal = subtotal
            holding.tax_amount = tax_amount
            holding.discount_amount = discount_amount
            holding.total = max(Decimal('0'), total)
            if correcting:
                # Keep tender context while the salesperson fixes a returned sale.
                if payment_method:
                    holding.payment_method = payment_method
                if payment_reference is not None:
                    holding.payment_reference = payment_reference or ''
                if amount_paid is not None:
                    holding.amount_paid = max(Decimal('0'), Decimal(str(amount_paid)))
                holding.change = Decimal('0')
            else:
                holding.amount_paid = Decimal('0')
                holding.change = Decimal('0')
            holding.notes = notes or holding.notes
            if client_channel:
                holding.client_channel = client_channel
            holding.save()
        else:
            holding = self.model.objects.create(
                sale_type='pos',
                status='holding',
                branch=branch,
                cashier=user,
                customer=customer,
                subtotal=subtotal,
                tax_amount=tax_amount,
                discount_amount=discount_amount,
                total=max(Decimal('0'), total),
                payment_method='cash',
                amount_paid=Decimal('0'),
                change=Decimal('0'),
                notes=notes,
                client_channel=client_channel or 'unknown',
            )

        for item_data in validated_items:
            SaleItem.objects.create(
                sale=holding,
                product=item_data['product'],
                variant=item_data['variant'],
                quantity=item_data['quantity'],
                unit_price=item_data['unit_price'],
                unit_cost=item_data.get('unit_cost'),
                subtotal=item_data['subtotal'],
            )

        return holding

    @transaction.atomic
    def complete_holding_sale(
        self,
        holding: Sale,
        *,
        payment_method: str,
        amount_paid: Decimal,
        user,
        branch: Optional[Branch] = None,
        allow_partial: bool = False,
        excess_payment_choice: str = 'change',
        use_wallet: bool = False,
        wallet_amount: Decimal = Decimal('0'),
        payment_reference: str = '',
        mpesa_destination: str = '',
        client_channel: Optional[str] = None,
        request=None,
        confirm_unchanged: bool = False,
    ) -> Sale:
        """Finalise a holding sale: stock, journal entry, status=completed.

        Locks the sale row first so a draft save cannot insert a second copy
        of the lines while checkout reads them. Line quantities stay 1–1_000_000.
        """
        locked = (
            self.model.objects.select_for_update()
            .filter(pk=holding.pk)
            .first()
        )
        if locked is None or locked.status != 'holding':
            raise ValidationError('This sale is not a holding invoice.')
        holding = locked

        from sales.sale_payment_method import normalize_sale_payment_method

        payment_method = normalize_sale_payment_method(
            payment_method=payment_method,
            amount_paid=amount_paid,
            allow_partial=allow_partial,
        )
        mpesa_destination = (mpesa_destination or '').strip().lower()
        if payment_method != 'mpesa':
            mpesa_destination = ''

        items_data = [
            {
                'product_id': item.product_id,
                'variant_id': item.variant_id,
                'quantity': item.quantity,
                'unit_price': item.unit_price,
            }
            for item in holding.items.select_related('product', 'variant')
        ]
        if not items_data:
            raise ValidationError('Cannot checkout an empty cart.')

        from sales.module_settings import sales_validate_stock_before_sale
        from sales.sale_completion_approval import (
            assert_returned_sale_was_edited,
            payment_payload_from_inputs,
            queue_sale_complete,
            sale_completion_should_wait,
            sale_must_requeue_after_correction,
        )

        assert_returned_sale_was_edited(
            holding,
            confirm_unchanged=confirm_unchanged,
        )

        validated_items = self.validate_sale_items(
            items_data,
            check_stock=sales_validate_stock_before_sale(),
            user=user,
        )

        subtotal = sum(item['subtotal'] for item in validated_items)
        tax_amount = holding.tax_amount or Decimal('0')
        discount_amount = holding.discount_amount or Decimal('0')
        delivery_cost = holding.delivery_cost or Decimal('0')
        total = subtotal + tax_amount - discount_amount + delivery_cost
        customer = holding.customer

        # Returned-for-correction carts (including previously completed/approved
        # sales) always re-enter the approval queue — even for managers/admins.
        defer_complete = (
            sale_completion_should_wait(user)
            or sale_must_requeue_after_correction(holding)
        )
        self._validate_checkout_payment(
            payment_method, amount_paid, total, customer, allow_partial
        )
        payment_result = self._prepare_sale_payment(
            customer=customer,
            sale_type='pos',
            total=total,
            amount_paid=amount_paid,
            allow_partial=allow_partial,
            excess_payment_choice=excess_payment_choice,
            use_wallet=use_wallet,
            wallet_amount_requested=wallet_amount,
        )

        holding.items.all().delete()
        for item_data in validated_items:
            sale_item = SaleItem.objects.create(
                sale=holding,
                product=item_data['product'],
                variant=item_data['variant'],
                quantity=item_data['quantity'],
                unit_price=item_data['unit_price'],
                unit_cost=item_data.get('unit_cost'),
                subtotal=item_data['subtotal'],
            )
            if not defer_complete and item_data['product'].track_stock:
                self._create_sale_stock_movements(
                    branch=branch or holding.branch,
                    user=user,
                    reference=holding.sale_number,
                    notes=f'Sale {holding.sale_number}',
                    product=item_data['product'],
                    variant=item_data['variant'],
                    quantity=item_data['quantity'],
                    unit_cost=item_data['unit_cost'],
                    sale_item=sale_item,
                )

        holding.subtotal = subtotal
        holding.total = total
        holding.payment_method = payment_method
        holding.payment_reference = payment_reference
        holding.mpesa_destination = mpesa_destination
        holding.amount_paid = amount_paid
        holding.change = payment_result['change']
        holding.status = 'pending_approval' if defer_complete else 'completed'
        if client_channel:
            holding.client_channel = client_channel
        # Business day = checkout day for first-time POS completion (not cart-open day).
        from sales.sale_date import stamp_occurred_at_for_pos_checkout

        stamp_occurred_at_for_pos_checkout(holding)
        holding.save()

        if defer_complete:
            queue_sale_complete(
                request,
                holding,
                payment_payload=payment_payload_from_inputs(
                    payment_method=payment_method,
                    amount_paid=amount_paid,
                    allow_partial=allow_partial,
                    excess_payment_choice=excess_payment_choice,
                    use_wallet=use_wallet,
                    wallet_amount=wallet_amount,
                    payment_reference=payment_reference,
                    sale_type='pos',
                    client_channel=client_channel or '',
                    wallet_amount_locked=payment_result['wallet_amount_used'],
                ),
                confirm_unchanged=confirm_unchanged,
            )
            return holding

        self._apply_sale_payment(customer, holding, user, payment_result)

        try:
            from accounting.services import create_sale_journal_entry
            create_sale_journal_entry(holding)
        except Exception as e:
            logger.error('Error creating journal entry for sale: %s', e)

        return holding
    
    @transaction.atomic
    def create_sale(self, sale_data: Dict[str, Any], items_data: List[Dict[str, Any]],
                   user, branch: Optional[Branch] = None,
                   *, validated_items: Optional[List[Dict[str, Any]]] = None,
                   complete: bool = True) -> Sale:
        """Create a sale with items and update inventory"""
        from sales.module_settings import sales_validate_stock_before_sale

        if validated_items is None:
            validated_items = self.validate_sale_items(
                items_data,
                check_stock=sales_validate_stock_before_sale(),
                user=user,
            )

        from accounts.sensitive_edits import clamp_holding_financial_adjustments, user_may_edit_financial_fields

        tax_amount = sale_data.get('tax_amount', Decimal('0'))
        discount_amount = sale_data.get('discount_amount', Decimal('0'))
        if not user_may_edit_financial_fields(user):
            tax_amount, discount_amount = clamp_holding_financial_adjustments(
                user, tax_amount, discount_amount
            )
            sale_data['tax_amount'] = tax_amount
            sale_data['discount_amount'] = discount_amount
            sale_data['delivery_cost'] = Decimal('0')

        # Calculate totals
        subtotal = sum(item['subtotal'] for item in validated_items)
        delivery_cost = sale_data.get('delivery_cost', Decimal('0'))
        total = subtotal + tax_amount - discount_amount + delivery_cost
        
        # Get sale type
        sale_type = sale_data.get('sale_type', 'pos')
        amount_paid = sale_data.get('amount_paid', Decimal('0')) or Decimal('0')
        allow_partial = bool(sale_data.get('allow_partial_payment', False))
        from sales.sale_payment_method import normalize_sale_payment_method

        payment_method = normalize_sale_payment_method(
            payment_method=sale_data.get('payment_method', 'cash'),
            amount_paid=amount_paid,
            allow_partial=allow_partial,
        )
        mpesa_destination = (sale_data.get('mpesa_destination') or '').strip().lower()
        if payment_method != 'mpesa':
            mpesa_destination = ''
        
        # Calculate change for POS sales
        change = Decimal('0')
        if sale_type == 'pos':
            change = max(Decimal('0'), amount_paid - total)

        from django.contrib.auth.models import User
        from django.utils import timezone

        served_by = sale_data.get('served_by')
        if served_by is None and sale_data.get('served_by_id'):
            served_by = User.objects.filter(
                pk=sale_data['served_by_id'], is_active=True
            ).first()

        occurred_at = sale_data.get('occurred_at') or timezone.now()
        entry_source = sale_data.get('entry_source')
        if not entry_source:
            entry_source = 'normal' if sale_type == 'normal' else 'pos'

        # Create sale
        sale = Sale.objects.create(
            sale_type=sale_type,
            status='completed' if complete else 'pending_approval',
            branch=branch,
            cashier=user,
            served_by=served_by,
            customer=sale_data.get('customer'),
            subtotal=subtotal,
            tax_amount=tax_amount,
            discount_amount=discount_amount,
            total=total,
            delivery_method=sale_data.get('delivery_method'),
            delivery_cost=delivery_cost,
            shipping_address=sale_data.get('shipping_address'),
            shipping_location=sale_data.get('shipping_location'),
            payment_method=payment_method,
            payment_reference=sale_data.get('payment_reference', ''),
            mpesa_destination=mpesa_destination,
            amount_paid=amount_paid,
            change=change,
            notes=sale_data.get('notes', ''),
            occurred_at=occurred_at,
            entry_source=entry_source,
            client_channel=sale_data.get('client_channel') or 'unknown',
            backfill_reason=sale_data.get('backfill_reason', ''),
        )
        
        # Create sale items. Stock is mutated exclusively by StockMovement.save()
        # below — see inventory/models.py. Doing both here would double-decrement.
        for item_data in validated_items:
            sale_item = SaleItem.objects.create(
                sale=sale,
                product=item_data['product'],
                variant=item_data['variant'],
                quantity=item_data['quantity'],
                unit_price=item_data['unit_price'],
                unit_cost=item_data.get('unit_cost'),
                subtotal=item_data['subtotal'],
            )

            if complete and item_data['product'].track_stock:
                from inventory.checkpoint_services import should_skip_stock_for_past_sale

                # Late / backfill sales before a counted stock take must not
                # change current on-hand — the take already reflects physical truth.
                skip_stock = (
                    entry_source == 'backfill'
                    and should_skip_stock_for_past_sale(
                        occurred_at,
                        item_data['product'].id,
                        item_data['variant'].id if item_data['variant'] else None,
                    )
                )
                if not skip_stock:
                    self._create_sale_stock_movements(
                        branch=branch,
                        user=user,
                        reference=sale.sale_number,
                        notes=f'Sale {sale.sale_number}',
                        product=item_data['product'],
                        variant=item_data['variant'],
                        quantity=item_data['quantity'],
                        unit_cost=item_data['unit_cost'],
                        sale_item=sale_item,
                    )
        
        if complete:
            # Create journal entry
            try:
                from accounting.services import create_sale_journal_entry
                create_sale_journal_entry(sale)
            except Exception as e:
                # Log but don't fail sale creation
                import logging
                logger = logging.getLogger(__name__)
                logger.error(f"Error creating journal entry for sale: {e}")
            try:
                from sales.customer_intelligence import on_sale_completed

                on_sale_completed(sale)
            except Exception:
                import logging
                logging.getLogger(__name__).exception(
                    'Customer purchase intelligence refresh failed for sale %s',
                    sale.sale_number,
                )
        
        return sale
    
    def get_sale_statistics(self, date_from: Optional[str] = None,
                          date_to: Optional[str] = None) -> Dict[str, Any]:
        """Get comprehensive sale statistics"""
        queryset = self.model.objects.filter(status='completed')
        
        date_from = inclusive_start_datetime(date_from)
        if date_from:
            queryset = queryset.filter(occurred_at__gte=date_from)
        date_to = inclusive_end_datetime(date_to)
        if date_to:
            queryset = queryset.filter(occurred_at__lte=date_to)
        
        stats = {
            'total_sales': queryset.count(),
            'pos_sales': queryset.filter(sale_type='pos').count(),
            'normal_sales': queryset.filter(sale_type='normal').count(),
            'total_revenue': float(queryset.aggregate(total=Sum('total'))['total'] or 0),
            'total_tax': float(queryset.aggregate(total=Sum('tax_amount'))['total'] or 0),
            'total_discounts': float(queryset.aggregate(total=Sum('discount_amount'))['total'] or 0),
            'total_delivery_cost': float(queryset.aggregate(total=Sum('delivery_cost'))['total'] or 0),
            'average_sale': float(queryset.aggregate(avg=Avg('total'))['avg'] or 0),
        }
        
        return stats
    
    @transaction.atomic
    def handle_wallet_transactions(self, customer: Customer, total: Decimal,
                                  amount_paid: Decimal, use_wallet: bool,
                                  wallet_amount_requested: Decimal, sale: Sale,
                                  user) -> Dict[str, Decimal]:
        """Handle wallet debit and credit transactions for a sale"""
        wallet_amount_used = Decimal('0')
        wallet_credit_added = Decimal('0')
        
        if customer and use_wallet and customer.wallet_balance > 0:
            # Determine how much to use from wallet
            if wallet_amount_requested > 0:
                wallet_amount_used = min(wallet_amount_requested, customer.wallet_balance, total)
            else:
                # Use all available wallet balance (up to total)
                wallet_amount_used = min(customer.wallet_balance, total)
            
            # Deduct from wallet
            customer.wallet_balance -= wallet_amount_used
            customer.save()
            
            # Create wallet transaction record
            CustomerWalletTransaction.objects.create(
                customer=customer,
                transaction_type='debit',
                source_type='payment',
                amount=wallet_amount_used,
                balance_after=customer.wallet_balance,
                sale=sale,
                reference=f"Sale {sale.sale_number}",
                notes=f"Used {wallet_amount_used} from wallet for sale",
                created_by=user
            )
        
        # For POS sales, handle overpayment (add to wallet)
        if customer and sale.sale_type == 'pos':
            total_payment = amount_paid + wallet_amount_used
            change = total_payment - total
            
            if change > 0:
                # Add overpayment to wallet
                customer.wallet_balance += change
                customer.save()
                wallet_credit_added = change
                
                # Create wallet transaction record for credit
                CustomerWalletTransaction.objects.create(
                    customer=customer,
                    transaction_type='credit',
                    source_type='overpayment',
                    amount=change,
                    balance_after=customer.wallet_balance,
                    sale=sale,
                    reference=sale.sale_number,
                    notes=f"Overpayment from sale added to wallet",
                    created_by=user
                )
                change = Decimal('0')  # Set change to 0 since it's now in wallet
            else:
                change = Decimal('0')
        else:
            change = Decimal('0')
        
        return {
            'wallet_amount_used': wallet_amount_used,
            'wallet_credit_added': wallet_credit_added,
            'change': change
        }

    def resolve_customer(
        self,
        customer_id: Optional[int],
        *,
        require_active: bool = True,
    ) -> Optional[Customer]:
        if not customer_id:
            return None
        try:
            qs = Customer.objects.all()
            if require_active:
                qs = qs.filter(is_active=True)
            return qs.get(id=customer_id)
        except Customer.DoesNotExist:
            logger.warning('Customer %s not found for sale', customer_id)
            return None

    def resolve_sale_branch(self, request, branch_id: Optional[int] = None) -> Optional[Branch]:
        if not is_branch_support_enabled():
            return None
        current_branch = get_current_branch(request)
        if branch_id:
            try:
                branch = Branch.objects.get(id=branch_id, is_active=True)
                tenant = get_current_tenant(request)
                if tenant and branch.tenant != tenant:
                    raise ValidationError('Branch does not belong to current tenant')
                return branch
            except Branch.DoesNotExist:
                return current_branch
        if not current_branch:
            raise ValidationError('No branch selected. Please select a branch first.')
        return current_branch

    def _validate_checkout_payment(
        self,
        payment_method: str,
        amount_paid: Decimal,
        total: Decimal,
        customer: Optional[Customer],
        allow_partial: bool,
    ) -> None:
        if payment_method not in ('cash', 'mpesa', 'on_account'):
            return
        if amount_paid <= 0:
            if allow_partial and customer:
                return
            if payment_method == 'on_account' and customer:
                return
            raise ValidationError('Enter the amount received from the customer.')
        if amount_paid < total and not allow_partial:
            raise ValidationError(
                f'Amount received ({amount_paid}) is less than total ({total}). '
                'Select a customer and allow partial payment, or collect the full amount.'
            )
        if amount_paid < total and allow_partial and not customer:
            raise ValidationError('Customer required for partial payment.')

    def _prepare_sale_payment(
        self,
        *,
        customer: Optional[Customer],
        sale_type: str,
        total: Decimal,
        amount_paid: Decimal,
        allow_partial: bool,
        excess_payment_choice: str,
        use_wallet: bool,
        wallet_amount_requested: Decimal,
    ) -> Dict[str, Any]:
        wallet_amount_used = Decimal('0')
        wallet_credit_added = Decimal('0')
        change = Decimal('0')
        pending_debt = None

        if customer and use_wallet and customer.wallet_balance > 0:
            if wallet_amount_requested > 0:
                wallet_amount_used = min(wallet_amount_requested, customer.wallet_balance, total)
            else:
                wallet_amount_used = min(customer.wallet_balance, total)

        if sale_type in ('pos', 'normal'):
            total_payment = amount_paid + wallet_amount_used
            change = total_payment - total

            if change < 0:
                if not allow_partial:
                    raise ValidationError(
                        f'Total payment ({total_payment}) is less than total ({total}). '
                        f'Amount paid: {amount_paid}, Wallet used: {wallet_amount_used}. '
                        'Please select a customer and allow partial payment to proceed.'
                    )
                if not customer:
                    raise ValidationError('Customer must be selected to allow partial payment')
                # POS wallet debt only — normal sales track unpaid balance on invoices.
                if sale_type == 'pos':
                    pending_debt = abs(change)
                change = Decimal('0')
            elif change > 0 and excess_payment_choice == 'wallet' and customer:
                wallet_credit_added = change
                change = Decimal('0')

        return {
            'wallet_amount_used': wallet_amount_used,
            'wallet_credit_added': wallet_credit_added,
            'change': max(change, Decimal('0')),
            'pending_debt': pending_debt,
            'amount_paid_recorded': amount_paid + wallet_amount_used,
        }

    def _apply_sale_payment(
        self,
        customer: Optional[Customer],
        sale: Sale,
        user,
        payment_result: Dict[str, Any],
        *,
        notify_customer: Optional[bool] = None,
    ) -> None:
        if not customer:
            sale.amount_paid = payment_result['amount_paid_recorded']
            sale.change = payment_result['change']
            sale.save(update_fields=['amount_paid', 'change', 'updated_at'])
            return

        wallet_amount_used = payment_result['wallet_amount_used']
        if wallet_amount_used > 0:
            customer.wallet_balance -= wallet_amount_used
            customer.save(update_fields=['wallet_balance', 'updated_at'])
            CustomerWalletTransaction.objects.create(
                customer=customer,
                transaction_type='debit',
                source_type='payment',
                amount=wallet_amount_used,
                balance_after=customer.wallet_balance,
                sale=sale,
                reference=sale.sale_number,
                notes=f'Used {wallet_amount_used} from wallet for sale',
                created_by=user,
            )

        pending_debt = payment_result.get('pending_debt') or Decimal('0')
        if not isinstance(pending_debt, Decimal):
            pending_debt = Decimal(str(pending_debt))
        active_debt = (
            CustomerWalletTransaction.objects.filter(
                sale=sale,
                source_type='debt',
                transaction_type='debit',
            ).aggregate(total=Sum('amount'))['total']
            or Decimal('0')
        )
        debt_delta = pending_debt - active_debt
        if debt_delta > 0:
            customer.wallet_balance -= debt_delta
            customer.save(update_fields=['wallet_balance', 'updated_at'])
            CustomerWalletTransaction.objects.create(
                customer=customer,
                transaction_type='debit',
                source_type='debt',
                amount=debt_delta,
                balance_after=customer.wallet_balance,
                sale=sale,
                reference=sale.sale_number,
                notes=(
                    f'Unpaid balance from sale added to customer debt '
                    f'(wallet balance: {customer.wallet_balance})'
                ),
                created_by=user,
            )
        elif debt_delta < 0:
            # Sale corrected to a smaller unpaid balance while an active debt row
            # remains (should be rare after reverse invalidates originals).
            reduce_by = abs(debt_delta)
            customer.wallet_balance += reduce_by
            customer.save(update_fields=['wallet_balance', 'updated_at'])
            CustomerWalletTransaction.objects.create(
                customer=customer,
                transaction_type='credit',
                source_type='other',
                amount=reduce_by,
                balance_after=customer.wallet_balance,
                sale=sale,
                reference=sale.sale_number,
                notes=(
                    f'Debt reduced after sale correction '
                    f'(new unpaid {pending_debt}, was {active_debt})'
                ),
                created_by=user,
            )
            logger.warning(
                'Adjusted wallet debt down by %s for sale %s (active %s → unpaid %s)',
                reduce_by,
                sale.sale_number,
                active_debt,
                pending_debt,
            )

        wallet_credit_added = payment_result['wallet_credit_added']
        if wallet_credit_added > 0:
            customer.wallet_balance += wallet_credit_added
            customer.save(update_fields=['wallet_balance', 'updated_at'])
            CustomerWalletTransaction.objects.create(
                customer=customer,
                transaction_type='credit',
                source_type='overpayment',
                amount=wallet_credit_added,
                balance_after=customer.wallet_balance,
                sale=sale,
                reference=sale.sale_number,
                notes='Overpayment from sale added to wallet',
                created_by=user,
            )

        sale.customer = customer
        sale.amount_paid = payment_result['amount_paid_recorded']
        sale.change = payment_result['change']
        sale.save(update_fields=['customer', 'amount_paid', 'change', 'updated_at'])

        # Purchase intelligence (buyer vs prospect + RFM-lite) — O(1) denormalized.
        if sale.status == 'completed':
            try:
                from sales.customer_intelligence import on_sale_completed

                on_sale_completed(sale)
            except Exception:
                logger.exception(
                    'Customer purchase intelligence refresh failed for sale %s',
                    getattr(sale, 'sale_number', sale.pk),
                )

        # One customer SMS on final sale (includes balance if they still owe).
        # Debt from this sale is covered here — no separate "debt increase" SMS.
        # Defaults when notify_customer is omitted:
        #   - late/backfill: off (operator must opt in)
        #   - posted corrections: off (customer already got one)
        #   - first live completion: on
        if sale.status == 'completed':
            is_late_entry = getattr(sale, 'entry_source', '') == 'backfill'
            should_notify = notify_customer
            if should_notify is None:
                if is_late_entry:
                    should_notify = False
                else:
                    from sales.sale_completion_approval import sale_was_returned_from_completed

                    should_notify = not sale_was_returned_from_completed(sale)
            if should_notify:
                try:
                    from messaging.customer_notify import notify_customer_sale_completed

                    notify_customer_sale_completed(
                        sale,
                        user=user,
                        force_late_entry=is_late_entry,
                    )
                except Exception:
                    logger.exception(
                        'Sale completion SMS failed for %s', sale.sale_number
                    )

    def _maybe_create_invoice_for_sale(
        self,
        sale: Sale,
        validated_data: Dict[str, Any],
        customer: Optional[Customer],
        user,
        amount_paid: Decimal,
    ) -> Optional[Invoice]:
        sale_type = validated_data.get('sale_type', 'pos')
        create_invoice = validated_data.get('create_invoice', False)
        if sale_type != 'normal' and not create_invoice:
            return None

        if not sale.items.exists():
            raise ValidationError('Cannot create invoice: Sale must have at least one item')

        payment_method = validated_data.get('payment_method', 'cash')
        customer_name = validated_data.get('customer_name', '') or ''
        customer_email = validated_data.get('customer_email', '') or ''
        customer_phone = validated_data.get('customer_phone', '') or ''
        customer_address = validated_data.get('customer_address', '') or ''
        due_date = validated_data.get('due_date')
        notes = validated_data.get('notes', '') or ''

        if customer:
            customer_name = customer.name or customer_name
            customer_email = customer.email or customer_email
            customer_phone = customer.phone or customer_phone
            customer_address = customer.address or customer_address
        elif not customer_name:
            if payment_method == 'cash':
                customer_name = 'Cash Customer'
            elif validated_data.get('create_payment_plan'):
                customer_name = 'Walk-in Customer'
            else:
                customer_name = 'Customer'

        invoice_service = InvoiceService()
        invoice = invoice_service.create_invoice_from_sale(
            sale,
            customer=customer,
            customer_name=customer_name,
            customer_email=customer_email,
            customer_phone=customer_phone,
            customer_address=customer_address,
            due_date=due_date,
            notes=notes,
            user=user,
            amount_paid=amount_paid,
        )

        if validated_data.get('create_payment_plan') and invoice.balance > 0:
            number_of_installments = validated_data.get('number_of_installments')
            frequency = validated_data.get('installment_frequency')
            start_date = validated_data.get('payment_plan_start_date')

            if not number_of_installments or number_of_installments < 1:
                raise ValidationError(
                    'Number of installments is required and must be at least 1 for payment plans'
                )
            if not frequency:
                raise ValidationError('Installment frequency is required for payment plans')
            if not start_date:
                raise ValidationError('Payment plan start date is required for payment plans')

            invoice_service.create_payment_plan(
                invoice,
                number_of_installments,
                frequency,
                start_date,
                user=user,
            )

        return invoice

    @transaction.atomic
    def create_sale_from_validated_data(
        self,
        validated_data: Dict[str, Any],
        user,
        request,
    ) -> Dict[str, Any]:
        """Orchestrate sale creation: items, payment, wallet, optional invoice."""
        from sales.module_settings import sales_validate_stock_before_sale

        branch = self.resolve_sale_branch(request, validated_data.get('branch_id'))
        customer = self.resolve_customer(validated_data.get('customer_id'))

        items_data = validated_data['items']
        payment_method = validated_data.get('payment_method', 'cash')
        amount_paid_value = validated_data.get('amount_paid', 0)
        amount_paid = (
            Decimal(str(amount_paid_value)) if amount_paid_value is not None else Decimal('0')
        )
        tax_amount = Decimal(str(validated_data.get('tax_amount', 0)))
        discount_amount = Decimal(str(validated_data.get('discount_amount', 0)))
        delivery_method = validated_data.get('delivery_method', '') or None
        delivery_cost = Decimal(str(validated_data.get('delivery_cost', 0)))
        sale_type = validated_data.get('sale_type', 'pos')

        from accounts.sensitive_edits import (
            clamp_holding_financial_adjustments,
            user_may_edit_financial_fields,
        )

        tax_amount, discount_amount = clamp_holding_financial_adjustments(
            user, tax_amount, discount_amount
        )
        if not user_may_edit_financial_fields(user):
            delivery_cost = Decimal('0')

        validated_items = self.validate_sale_items(
            items_data,
            check_stock=False
            if validated_data.get('_backfill')
            else sales_validate_stock_before_sale(),
            user=user,
        )
        subtotal = sum(item['subtotal'] for item in validated_items)
        total = subtotal + tax_amount - discount_amount + delivery_cost

        from sales.sale_completion_approval import (
            WAITING_MESSAGE,
            invoice_payload_from_validated_data,
            payment_payload_from_inputs,
            queue_sale_complete,
            sale_completion_should_wait,
        )

        defer_complete = sale_completion_should_wait(user)
        if sale_type in ('pos', 'normal') and not validated_data.get('_backfill'):
            self._validate_checkout_payment(
                payment_method,
                amount_paid,
                total,
                customer,
                bool(validated_data.get('allow_partial_payment', False)),
            )
        payment_result = self._prepare_sale_payment(
            customer=customer,
            sale_type=sale_type,
            total=total,
            amount_paid=amount_paid,
            allow_partial=validated_data.get('allow_partial_payment', False),
            excess_payment_choice=validated_data.get('excess_payment_choice', 'change'),
            use_wallet=validated_data.get('use_wallet', False),
            wallet_amount_requested=Decimal(str(validated_data.get('wallet_amount', 0) or 0)),
        )

        sale_data = {
            'sale_type': sale_type,
            'payment_method': payment_method,
            'payment_reference': validated_data.get('payment_reference', ''),
            'amount_paid': amount_paid,
            'notes': validated_data.get('notes', ''),
            'tax_amount': tax_amount,
            'discount_amount': discount_amount,
            'delivery_method': delivery_method,
            'delivery_cost': delivery_cost,
            'customer': customer,
        }
        from sales.client_channel import resolve_client_channel

        sale_data['client_channel'] = resolve_client_channel(request, validated_data)
        if validated_data.get('_backfill'):
            from sales.backfill_policy import resolve_backfill_served_by

            served_by = resolve_backfill_served_by(
                user,
                validated_data.get('served_by_id'),
            )
            validated_data['served_by_id'] = served_by.pk if served_by else None
            sale_data.update(
                {
                    'entry_source': 'backfill',
                    'occurred_at': validated_data['occurred_at'],
                    'backfill_reason': validated_data.get('backfill_reason', ''),
                    'served_by': served_by,
                }
            )
            pending_photo = validated_data.get('backfill_receipt_photo_path')
        else:
            pending_photo = None
            sale_data['entry_source'] = 'normal' if sale_type == 'normal' else 'pos'

        sale = self.create_sale(
            sale_data,
            items_data,
            user,
            branch,
            validated_items=validated_items,
            complete=not defer_complete,
        )
        if pending_photo:
            from sales.backfill_photo import attach_pending_backfill_receipt_photo

            attach_pending_backfill_receipt_photo(sale, pending_photo)
        if defer_complete:
            if payment_result.get('change') is not None:
                sale.change = payment_result['change']
                sale.save(update_fields=['change', 'updated_at'])
            pending_change = queue_sale_complete(
                request,
                sale,
                payment_payload=payment_payload_from_inputs(
                    payment_method=payment_method,
                    amount_paid=amount_paid,
                    allow_partial=validated_data.get('allow_partial_payment', False),
                    excess_payment_choice=validated_data.get(
                        'excess_payment_choice', 'change'
                    ),
                    use_wallet=validated_data.get('use_wallet', False),
                    wallet_amount=validated_data.get('wallet_amount', 0),
                    payment_reference=validated_data.get('payment_reference', ''),
                    sale_type=sale_type,
                    client_channel=sale_data.get('client_channel') or '',
                    wallet_amount_locked=payment_result['wallet_amount_used'],
                    invoice=invoice_payload_from_validated_data(validated_data),
                ),
            )
            result = {
                'sale': sale,
                'invoice': None,
                'wallet_amount_used': Decimal('0'),
                'wallet_credit_added': Decimal('0'),
                'pending_change': pending_change,
                'message': WAITING_MESSAGE,
            }
            if customer:
                customer.refresh_from_db()
                result['wallet_balance'] = customer.wallet_balance
            return result

        notify_flag = None
        if (
            'notify_customer' in validated_data
            or 'send_customer_sms' in validated_data
        ):
            from sales.sale_completion_approval import payload_requests_customer_sms

            notify_flag = payload_requests_customer_sms(validated_data)
        self._apply_sale_payment(
            customer,
            sale,
            user,
            payment_result,
            notify_customer=notify_flag,
        )

        invoice = self._maybe_create_invoice_for_sale(
            sale,
            validated_data,
            customer,
            user,
            amount_paid,
        )

        result = {
            'sale': sale,
            'invoice': invoice,
            'wallet_amount_used': payment_result['wallet_amount_used'],
            'wallet_credit_added': payment_result['wallet_credit_added'],
        }
        if customer:
            customer.refresh_from_db()
            result['wallet_balance'] = customer.wallet_balance
            if payment_result['wallet_credit_added'] > 0:
                result['message'] = (
                    f'Sale completed. {payment_result["wallet_credit_added"]} KES added to customer wallet.'
                )
        return result

    @transaction.atomic
    def create_backfill_from_payload(self, payload: Dict[str, Any], user) -> Dict[str, Any]:
        """Apply an approved backfill from stored apply_payload."""
        from django.utils.dateparse import parse_datetime
        from django.utils import timezone

        data = dict(payload or {})
        occurred_raw = data.pop('occurred_at', None)
        photo_path = data.pop('backfill_receipt_photo_path', None)
        if isinstance(occurred_raw, str):
            occurred_at = parse_datetime(occurred_raw)
            if occurred_at and timezone.is_naive(occurred_at):
                occurred_at = timezone.make_aware(occurred_at)
            data['occurred_at'] = occurred_at
        data['_backfill'] = True
        if photo_path:
            data['backfill_receipt_photo_path'] = photo_path
        return self.create_sale_from_validated_data(data, user, request=None)

    @transaction.atomic
    def cancel_holding_sale(self, holding: Sale) -> Sale:
        """
        Abandon a register draft and purge it from sales history.

        Used when the cashier declines “Resume previous sale?”, clears the
        cart, or a stale holding ages out. Ordinary drafts become
        ``discarded`` (hidden from default lists and the Cancelled tab).
        Returned-for-correction holdings cannot be purged this way.

        Args:
            holding: Sale with ``status='holding'``.

        Returns:
            Sale refreshed as ``discarded`` with till tender cleared.

        Raises:
            ValidationError: Not a holding draft, or returned for correction.

        Side effects:
            Clears amount paid / change / payment reference, detaches any
            settlement allocations, sets ``discarded``, closes return notes.
        """
        if holding.status != 'holding':
            raise ValidationError('Only holding invoices can be cancelled.')
        from sales.sale_completion_approval import (
            clear_sale_tender_fields,
            detach_sale_debt_settlement_allocations,
            sale_needs_salesperson_action,
        )

        if sale_needs_salesperson_action(holding):
            raise ValidationError(
                'This sale was returned for correction and cannot be removed '
                'from the register. Continue the correction, or ask an admin '
                'to permanently discard it.'
            )

        detach_sale_debt_settlement_allocations(holding)
        clear_sale_tender_fields(holding)
        holding.refresh_from_db()
        # discarded = gone from history (Cancelled tab and default lists).
        holding.status = 'discarded'
        holding.save(update_fields=['status', 'updated_at'])
        from daily_notes.approval_notice import complete_sale_return_notes

        complete_sale_return_notes(record_id=holding.pk)
        return holding
    @transaction.atomic
    def discard_returned_sale(
        self,
        sale: Sale,
        *,
        user,
        reason: str,
        confirm: bool = False,
        confirm_sale_number: str = '',
    ) -> Sale:
        """
        Permanently remove a returned sale (admin). Books already reversed.

        Args:
            sale: Sale to discard.
            user: Acting admin.
            reason: Non-empty reason.
            confirm: Must be True.
            confirm_sale_number: Must match sale.sale_number.

        Returns:
            Sale with status discarded.

        Raises:
            ValidationError: From ``discard_returned_sale`` eligibility checks.
        """
        from sales.sale_completion_approval import discard_returned_sale as discard_fn

        return discard_fn(
            sale,
            user=user,
            reason=reason,
            confirm=confirm,
            confirm_sale_number=confirm_sale_number,
        )


class InvoiceService(BaseService):
    """Service for invoice operations"""
    
    def __init__(self):
        super().__init__(Invoice)
    
    def build_queryset(self, filters: Optional[Dict[str, Any]] = None) -> QuerySet:
        """
        Build queryset with filters for invoice listing.
        
        Args:
            filters: Dictionary with filter parameters:
                - status: str (invoice status)
                - customer_id: int
                - date_from: str
                - date_to: str
                - search: str
        
        Returns:
            QuerySet of invoices
        """
        queryset = self.model.objects.select_related('sale', 'customer', 'branch', 'created_by').prefetch_related('items')
        
        if not filters:
            return queryset
        
        status = filters.get('status')
        if status:
            queryset = queryset.filter(status=status)
        
        customer_id = filters.get('customer_id')
        if customer_id:
            try:
                queryset = queryset.filter(customer_id=int(customer_id))
            except (ValueError, TypeError):
                queryset = queryset.none()
        
        date_from = filters.get('date_from')
        if date_from:
            queryset = queryset.filter(issued_date__gte=date_from)
        
        date_to = filters.get('date_to')
        if date_to:
            queryset = queryset.filter(issued_date__lte=date_to)
        
        search = filters.get('search')
        if search:
            queryset = queryset.filter(
                Q(invoice_number__icontains=search) |
                Q(customer_name__icontains=search) |
                Q(customer_email__icontains=search)
            )
        
        return queryset
    
    @transaction.atomic
    def create_invoice_from_sale(self, sale: Sale, customer: Optional[Customer] = None,
                                 customer_name: str = '', customer_email: str = '',
                                 customer_phone: str = '', customer_address: str = '',
                                 due_date: Optional[str] = None, notes: str = '',
                                 user=None, amount_paid: Optional[Decimal] = None) -> Invoice:
        """Create an invoice from a sale with full customer details"""
        # Calculate totals
        subtotal = sale.subtotal
        tax_amount = sale.tax_amount
        discount_amount = sale.discount_amount
        total = sale.total
        
        # Use customer details if customer is provided
        if customer:
            customer_name = customer.name or customer_name
            customer_email = customer.email or customer_email
            customer_phone = customer.phone or customer_phone
            customer_address = customer.address or customer_address
        
        # Default customer name if not provided
        if not customer_name:
            customer_name = 'Walk-in Customer'
        
        # Determine status based on payment
        paid_amount = amount_paid if amount_paid is not None else (sale.amount_paid or Decimal('0'))
        balance = total - paid_amount
        status = 'paid' if balance <= 0 else 'sent'
        
        # Parse due_date if string
        if due_date and isinstance(due_date, str):
            from datetime import datetime
            due_date = datetime.strptime(due_date, '%Y-%m-%d').date()
        elif due_date is None:
            due_date = timezone.now().date()
        
        # Create invoice
        invoice = Invoice.objects.create(
            sale=sale,
            branch=sale.branch,
            customer=customer,
            customer_name=customer_name,
            customer_email=customer_email,
            customer_phone=customer_phone,
            customer_address=customer_address,
            subtotal=subtotal,
            tax_amount=tax_amount,
            discount_amount=discount_amount,
            total=total,
            amount_paid=paid_amount,
            balance=balance,
            status=status,
            due_date=due_date,
            issued_date=_sale_books_date(sale),
            created_by=user or sale.cashier,
            notes=notes
        )
        
        # Create invoice items
        for sale_item in sale.items.all():
            InvoiceItem.objects.create(
                invoice=invoice,
                product=sale_item.product,
                variant=sale_item.variant,
                size=sale_item.size,
                color=sale_item.color,
                quantity=sale_item.quantity,
                unit_price=sale_item.unit_price,
                subtotal=sale_item.subtotal
            )
        
        # Create payment record if amount_paid > 0
        if paid_amount > 0:
            Payment.objects.create(
                invoice=invoice,
                amount=paid_amount,
                payment_method=sale.payment_method,
                payment_date=_sale_books_date(sale),
                recorded_by=user or sale.cashier,
                notes=f"Initial payment from sale {sale.sale_number}"
            )
        
        return invoice
    
    @transaction.atomic
    def create_payment_plan(self, invoice: Invoice, number_of_installments: int,
                           frequency: str, start_date: str, user=None) -> PaymentPlan:
        """Create a payment plan for an invoice"""
        if invoice.balance <= 0:
            raise ValidationError("Cannot create payment plan for fully paid invoice")
        
        # Parse start_date if string
        if isinstance(start_date, str):
            from datetime import datetime
            start_date = datetime.strptime(start_date, '%Y-%m-%d').date()
        
        # Calculate installment amount
        installment_amount = invoice.balance / number_of_installments
        
        payment_plan = PaymentPlan.objects.create(
            invoice=invoice,
            total_amount=invoice.balance,
            number_of_installments=number_of_installments,
            installment_amount=installment_amount,
            frequency=frequency,
            start_date=start_date,
            next_payment_date=start_date,
            is_active=True,
            created_by=user,
            notes=f"Payment plan created from sale {invoice.sale.sale_number if invoice.sale else 'N/A'}"
        )
        
        return payment_plan


class PaymentService(BaseService):
    """Service for payment operations"""
    
    def __init__(self):
        super().__init__(Payment)
    
    def build_queryset(self, filters: Optional[Dict[str, Any]] = None) -> QuerySet:
        """
        Build queryset with filters for payment listing.
        
        Args:
            filters: Dictionary with filter parameters:
                - invoice_id: int
                - payment_method: str
                - date_from: str
                - date_to: str
        
        Returns:
            QuerySet of payments
        """
        queryset = self.model.objects.select_related('invoice', 'recorded_by')
        
        if not filters:
            return queryset
        
        invoice_id = filters.get('invoice_id')
        if invoice_id:
            try:
                queryset = queryset.filter(invoice_id=int(invoice_id))
            except (ValueError, TypeError):
                queryset = queryset.none()
        
        payment_method = filters.get('payment_method')
        if payment_method:
            queryset = queryset.filter(payment_method=payment_method)
        
        date_from = filters.get('date_from')
        if date_from:
            queryset = queryset.filter(payment_date__gte=date_from)
        
        date_to = filters.get('date_to')
        if date_to:
            queryset = queryset.filter(payment_date__lte=date_to)
        
        return queryset
    
    @transaction.atomic
    def create_payment(self, invoice: Invoice, amount: Decimal,
                      payment_method: str, payment_date: Optional[str] = None,
                      user=None, reference: str = '', notes: str = '') -> Payment:
        """Create a payment against an invoice"""
        if amount > invoice.balance:
            raise ValidationError(
                f'Payment amount ({amount}) exceeds invoice balance ({invoice.balance})'
            )
        
        if payment_date is None:
            payment_date = timezone.now().date()
        else:
            from datetime import datetime
            payment_date = datetime.strptime(payment_date, '%Y-%m-%d').date()
        
        payment = Payment.objects.create(
            invoice=invoice,
            amount=amount,
            payment_method=payment_method,
            payment_date=payment_date,
            reference=reference,
            notes=notes,
            recorded_by=user
        )
        
        # Invoice amount_paid and status will be updated automatically via save() method
        
        # Create journal entry
        try:
            from accounting.views import create_payment_journal_entry
            create_payment_journal_entry(payment)
        except Exception as e:
            import logging
            logger = logging.getLogger(__name__)
            logger.error(f"Error creating journal entry for payment: {e}")
        
        return payment


class CustomerService(BaseService):
    """Service for customer operations"""
    
    def __init__(self):
        super().__init__(Customer)
    
    def build_queryset(
        self,
        filters: Optional[Dict[str, Any]] = None,
        *,
        user=None,
    ) -> QuerySet:
        """
        Build queryset with filters for customer listing.

        Args:
            filters: Dictionary with filter parameters:
                - is_active: bool or str ('true'/'false')
                - search: str (search term)
                - customer_type: str
            user: Optional request user. Field Sales see only ``created_by=user``.

        Returns:
            QuerySet of customers (possibly empty for Field Sales with no dukas).
        """
        from sales.visibility import apply_customer_visibility

        queryset = self.model.objects.select_related('branch', 'created_by')
        queryset = apply_customer_visibility(queryset, user)

        if not filters:
            return queryset

        is_active = filters.get('is_active')
        if is_active is not None:
            if isinstance(is_active, str):
                is_active = is_active.lower() == 'true'
            queryset = queryset.filter(is_active=is_active)

        search = filters.get('search')
        if search:
            search = str(search).strip()
            if search:  # Only search if not empty after stripping
                try:
                    queryset = queryset.filter(
                        Q(name__icontains=search) |
                        Q(email__icontains=search) |
                        Q(phone__icontains=search) |
                        Q(customer_code__icontains=search)
                    )
                except Exception:
                    # If search fails, return empty queryset rather than crashing
                    queryset = queryset.none()

        customer_type = filters.get('customer_type')
        if customer_type:
            queryset = queryset.filter(customer_type=customer_type)

        return queryset

    def search_customers(
        self, query: str, limit: int = 50, *, user=None
    ) -> List[Customer]:
        """
        Search customers by name, place, email, phone, or customer code.

        Args:
            query: Free-text search (stripped). Empty → [].
            limit: Max rows 1–1000 (default 50; values below 1 become 50).
            user: Optional request user for Field Sales ownership scoping.

        Returns:
            List of active ``Customer`` rows (may be empty on error or no match).

        Raises:
            None. A lookup error returns an empty list.
        """
        try:
            if not query or not query.strip():
                return []

            # Validate and sanitize limit
            if limit < 1:
                limit = 50
            elif limit > 1000:
                limit = 1000

            from sales.visibility import apply_customer_visibility

            queryset = apply_customer_visibility(
                self.model.objects.all(), user
            ).filter(
                Q(name__icontains=query) |
                Q(email__icontains=query) |
                Q(phone__icontains=query) |
                Q(customer_code__icontains=query) |
                Q(county__icontains=query) |
                Q(sub_county__icontains=query) |
                Q(ward__icontains=query) |
                Q(city__icontains=query) |
                Q(address__icontains=query)
            ).filter(is_active=True)[:limit]

            return list(queryset)
        except Exception as e:
            import logging
            logger = logging.getLogger(__name__)
            logger.error(f"Error in search_customers: {e}", exc_info=True)
            return []  # Return empty list on error rather than raising
    
    @transaction.atomic
    def update_wallet_balance(self, customer: Customer, amount: Decimal,
                             transaction_type: str, source_type: str = 'other',
                             sale: Optional[Sale] = None, invoice: Optional[Invoice] = None,
                             reference: str = '', notes: str = '', user=None,
                             payment_method: str = '',
                             payer_name: str = '',
                             payer_phone: str = '',
                             mpesa_destination: str = '',
                             occurred_at=None,
                             receipt_image=None,
                             receipt_image_path: str = '') -> 'CustomerWalletTransaction':
        """Update customer wallet balance and create transaction record"""
        from sales.models import CustomerWalletTransaction
        
        if transaction_type == 'debit':
            if customer.wallet_balance < amount:
                raise ValidationError(
                    f'Insufficient wallet balance. Available: {customer.wallet_balance}, Requested: {amount}'
                )
            customer.wallet_balance -= amount
        elif transaction_type == 'credit':
            customer.wallet_balance += amount
        else:
            raise ValidationError(f'Invalid transaction type: {transaction_type}')
        
        customer.save()
        
        # Create transaction record
        transaction = CustomerWalletTransaction.objects.create(
            customer=customer,
            transaction_type=transaction_type,
            source_type=source_type,
            amount=amount,
            balance_after=customer.wallet_balance,
            sale=sale,
            invoice=invoice,
            reference=reference,
            payment_method=(payment_method or '').strip().lower(),
            payer_name=(payer_name or '').strip()[:120],
            payer_phone=(payer_phone or '').strip()[:32],
            mpesa_destination=(mpesa_destination or '').strip().lower()[:16],
            notes=notes,
            occurred_at=occurred_at,
            created_by=user
        )
        if receipt_image is not None:
            from utils.image_upload import (
                GENERAL_MAX_INPUT_BYTES,
                TARGET_STORED_BYTES,
                prepare_uploaded_image,
            )

            prepared = prepare_uploaded_image(
                receipt_image,
                field_name='receipt_image',
                max_input_bytes=GENERAL_MAX_INPUT_BYTES,
                target_bytes=TARGET_STORED_BYTES,
                label='Receipt photo',
                preferred_name=getattr(receipt_image, 'name', 'receipt.jpg') or 'receipt.jpg',
            )
            if prepared is not None:
                transaction.receipt_image.save(
                    prepared.name or 'receipt.jpg',
                    prepared,
                    save=True,
                )
        elif receipt_image_path:
            from sales.debt_receipt_photo import attach_pending_debt_receipt_photo

            attach_pending_debt_receipt_photo(transaction, receipt_image_path)
        
        return transaction

    @transaction.atomic
    def record_wallet_payment(
        self,
        customer: Customer,
        amount: Decimal,
        payment_method: str = 'cash',
        reference: str = '',
        notes: str = '',
        user=None,
        payer_name: str = '',
        payer_phone: str = '',
        mpesa_destination: str = '',
        occurred_at=None,
        receipt_image=None,
        receipt_image_path: str = '',
    ) -> 'CustomerWalletTransaction':
        """Credit customer wallet — typically to settle POS partial-payment debt."""
        if amount <= 0:
            raise ValidationError('Payment amount must be greater than zero.')

        method_labels = {
            'cash': 'Cash',
            'mpesa': 'M-PESA',
        }
        if payment_method not in method_labels:
            raise ValidationError('Payment method must be cash or M-PESA.')
        method_label = method_labels.get(payment_method, payment_method)
        default_notes = f'Debt payment received via {method_label}'
        if reference:
            default_notes = f'{default_notes} (ref: {reference})'
        if mpesa_destination:
            default_notes = f'{default_notes} [{mpesa_destination}]'
        if payer_name:
            default_notes = f'{default_notes}; paid by {payer_name}'

        txn = self.update_wallet_balance(
            customer=customer,
            amount=amount,
            transaction_type='credit',
            source_type='debt_settlement',
            reference=reference,
            payment_method=payment_method,
            payer_name=payer_name,
            payer_phone=payer_phone,
            mpesa_destination=mpesa_destination,
            notes=notes.strip() or default_notes,
            user=user,
            occurred_at=occurred_at,
            receipt_image=receipt_image,
            receipt_image_path=receipt_image_path,
        )
        from sales.sale_debt_sync import apply_settlement_to_underpaid_sales

        apply_settlement_to_underpaid_sales(customer, amount, wallet_txn=txn)
        try:
            from messaging.customer_notify import notify_customer_debt_settlement

            notify_customer_debt_settlement(
                customer,
                amount=amount,
                payment_reference=reference or '',
                user=user,
            )
        except Exception:
            logger.exception(
                'Debt settlement SMS failed for customer %s', customer.pk
            )
        return txn

    def get_customer_statistics(self, customer_id: int) -> Dict[str, Any]:
        """Get comprehensive statistics for a customer"""
        try:
            customer = self.model.objects.get(id=customer_id)
        except Customer.DoesNotExist:
            raise ValidationError(f"Customer with id {customer_id} not found")
        
        stats = {
            'total_invoices': customer.total_invoices,
            'total_outstanding': float(customer.total_outstanding),
            'wallet_balance': float(customer.wallet_balance),
            'total_sales': customer.invoices.aggregate(
                total=Sum('total')
            )['total'] or Decimal('0'),
        }
        
        return stats
