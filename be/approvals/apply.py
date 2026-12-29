"""Apply approved pending changes to live data."""

from __future__ import annotations

from decimal import Decimal

from django.core.exceptions import ValidationError

from approvals.models import PendingChange
from approvals.registry import (
    ACTION_CATEGORY_DELETE,
    ACTION_CATEGORY_DEACTIVATE,
    ACTION_PRODUCT_DELETE,
    ACTION_PRODUCT_DEACTIVATE,
    ACTION_PRODUCT_PRICE,
    ACTION_PRODUCT_STOCK,
    ACTION_PRODUCT_TAX,
    ACTION_PRODUCT_UNIT,
    ACTION_ROLE_PERMISSIONS,
    ACTION_SALE_COMPLETED_EDIT,
    ACTION_SALE_REFUND,
    ACTION_SALE_ROLLBACK,
    ACTION_SALE_COMPLETE,
    ACTION_SALE_BACKFILL,
    ACTION_DEBT_COLLECTION,
    ACTION_STOCK_ADJUST,
    ACTION_STOCK_PURCHASE,
    ACTION_STOCK_TRANSFER,
)


def apply_pending_change(change: PendingChange) -> None:
    if change.action_type == ACTION_PRODUCT_DELETE:
        if change.entity_type == 'products.ProductVariant':
            _apply_variant_delete(change)
        else:
            _apply_product_delete(change)
        return
    if change.action_type in (ACTION_STOCK_ADJUST, ACTION_STOCK_PURCHASE, ACTION_STOCK_TRANSFER):
        _apply_stock_movement(change)
        return
    if change.entity_type == 'products.ProductVariant':
        _apply_variant(change)
        return
    if change.entity_type == 'products.Product':
        _apply_product(change)
        return
    if change.entity_type == 'products.Category':
        _apply_category(change)
        return
    if change.entity_type == 'settings.StoreSettings':
        _apply_store_settings(change)
        return
    if change.entity_type == 'settings.ModuleSetting':
        _apply_module_settings(change)
        return
    if change.entity_type == 'accounts.Role' and change.action_type == ACTION_ROLE_PERMISSIONS:
        _apply_role_permissions(change)
        return
    if change.entity_type == 'sales.Sale' and change.action_type == ACTION_SALE_COMPLETED_EDIT:
        _apply_sale_completed_edit(change)
        return
    if change.entity_type == 'sales.Sale' and change.action_type == ACTION_SALE_REFUND:
        _apply_sale_refund(change)
        return
    if change.entity_type == 'sales.Sale' and change.action_type == ACTION_SALE_ROLLBACK:
        _apply_sale_rollback(change)
        return
    if change.entity_type == 'sales.Sale' and change.action_type == ACTION_SALE_COMPLETE:
        _apply_sale_complete(change)
        return
    if change.entity_type == 'sales.SaleBackfill' and change.action_type == ACTION_SALE_BACKFILL:
        _apply_sale_backfill(change)
        return
    if change.entity_type == 'sales.Customer' and change.action_type == ACTION_DEBT_COLLECTION:
        _apply_debt_collection(change)
        return
    raise ValidationError(f'Unsupported pending change: {change.action_type}')


def _apply_product_delete(change: PendingChange) -> None:
    from products.deletion import permanently_delete_product
    from products.models import Product

    product = Product.objects.filter(pk=change.entity_id).first()
    if product is not None:
        permanently_delete_product(product)


def _apply_variant_delete(change: PendingChange) -> None:
    from products.models import ProductVariant

    ProductVariant.objects.filter(pk=change.entity_id).delete()


def _apply_variant(change: PendingChange) -> None:
    """
    Write an approved size-and-colour change onto the live variant.

    Price and cost go through the hold rule: remaining stock keeps the old
    amounts when ``hold_old_price_until_stock_finishes`` is on.

    Args:
        change: Approved pending change for ``products.ProductVariant``.
            Money fields are 0–99999999.99.

    Returns:
        None. Writes the variant and may queue price or cost.
    """
    from products.models import ProductVariant

    variant = ProductVariant.objects.get(pk=change.entity_id)
    proposed = dict(change.proposed_values)
    if 'selling_price' in proposed and 'price' not in proposed:
        proposed['price'] = proposed.pop('selling_price')
    price_changed = 'price' in proposed
    cost_changed = 'cost' in proposed
    new_price = proposed.pop('price', None) if price_changed else None
    new_cost = proposed.pop('cost', None) if cost_changed else None
    for key, value in proposed.items():
        if hasattr(variant, key):
            setattr(variant, key, value)
    variant.save()
    if price_changed or cost_changed:
        from inventory.price_hold import apply_catalog_price_cost_change

        apply_catalog_price_cost_change(
            product_id=variant.product_id,
            variant_id=variant.id,
            selling_price=new_price if price_changed else None,
            cost=new_cost if cost_changed else None,
        )
    if 'stock_quantity' in proposed:
        product = variant.product
        if product and product.has_variants and product.track_stock:
            from products.stock_utils import sync_product_stock_from_variants

            sync_product_stock_from_variants(product)


def _apply_category(change: PendingChange) -> None:
    from products.models import Category

    if change.action_type == ACTION_CATEGORY_DELETE:
        Category.objects.filter(pk=change.entity_id).delete()
        return
    category = Category.objects.get(pk=change.entity_id)
    for key, value in change.proposed_values.items():
        if hasattr(category, key):
            setattr(category, key, value)
    category.save()


def _apply_product(change: PendingChange) -> None:
    """
    Write an approved product change onto the live catalog row.

    Price and cost go through the hold rule when the product has no variants.

    Args:
        change: Approved pending change for ``products.Product``.
            Money fields are 0–99999999.99.

    Returns:
        None. Writes the product and may queue price or cost.
    """
    from products.models import Product

    product = Product.objects.get(pk=change.entity_id)
    proposed = dict(change.proposed_values)
    if 'selling_price' in proposed and 'price' not in proposed:
        proposed['price'] = proposed.pop('selling_price')
    price_changed = 'price' in proposed
    cost_changed = 'cost' in proposed
    new_price = proposed.pop('price', None) if price_changed else None
    new_cost = proposed.pop('cost', None) if cost_changed else None
    for key, value in proposed.items():
        if hasattr(product, key):
            setattr(product, key, value)
    product.save()
    if price_changed or cost_changed:
        if product.has_variants:
            parent_fields = []
            if price_changed and new_price is not None:
                product.price = new_price
                parent_fields.append('price')
            if cost_changed and new_cost is not None:
                product.cost = new_cost
                parent_fields.append('cost')
            if parent_fields:
                product.save(update_fields=parent_fields)
        else:
            from inventory.price_hold import apply_catalog_price_cost_change

            apply_catalog_price_cost_change(
                product_id=product.id,
                selling_price=new_price if price_changed else None,
                cost=new_cost if cost_changed else None,
            )


def _apply_stock_movement(change: PendingChange) -> None:
    from inventory.services import StockMovementService

    payload = change.apply_payload or {}
    service = StockMovementService()
    user = change.made_by
    product_id = payload.get('product_id')
    variant_id = payload.get('variant_id')
    quantity = payload.get('quantity')
    notes = payload.get('notes', '')
    unit_cost = payload.get('unit_cost')
    use_catalog_cost = bool(payload.get('use_catalog_cost'))
    unit_sell_price = payload.get('unit_sell_price')
    branch = payload.get('branch_id')

    from settings.models import Branch

    branch_obj = Branch.objects.filter(pk=branch).first() if branch else None
    if unit_cost is not None and unit_cost != '':
        unit_cost = Decimal(str(unit_cost))
    if unit_sell_price is not None and unit_sell_price != '':
        unit_sell_price = Decimal(str(unit_sell_price))
    else:
        unit_sell_price = None

    if change.action_type == ACTION_STOCK_ADJUST:
        service.adjust_stock(
            product_id=product_id,
            variant_id=variant_id,
            quantity=int(quantity),
            notes=notes or f'Approved pending change #{change.id}',
            user=user,
            branch=branch_obj,
            unit_cost=unit_cost,
            use_catalog_cost=use_catalog_cost,
        )
    elif change.action_type == ACTION_STOCK_PURCHASE:
        from store.access import purchases_land_in_store, store_feature_enabled
        from store.services import StoreService

        if purchases_land_in_store():
            if not store_feature_enabled('store_receive'):
                raise ValidationError('Receive into store is turned off.')
            StoreService().receive(
                product_id=product_id,
                variant_id=variant_id,
                quantity=int(quantity),
                unit_cost=unit_cost,
                notes=notes,
                reference=payload.get('reference', ''),
                user=user,
            )
        else:
            service.purchase_stock(
                product_id=product_id,
                variant_id=variant_id,
                quantity=int(quantity),
                unit_cost=unit_cost,
                notes=notes,
                user=user,
                branch=branch_obj,
                reference=payload.get('reference', ''),
                unit_sell_price=unit_sell_price,
                use_catalog_cost=use_catalog_cost,
                price_mode=payload.get('price_mode') or None,
                unit_mrp=payload.get('unit_mrp'),
            )
    elif change.action_type == ACTION_STOCK_TRANSFER:
        from settings.models import Branch as BranchModel

        to_branch = BranchModel.objects.get(pk=payload['to_branch_id'])
        from_branch = branch_obj
        service.transfer_stock(
            product_id=product_id,
            variant_id=variant_id,
            quantity=int(quantity),
            from_branch=from_branch,
            to_branch=to_branch,
            notes=notes,
            user=user,
        )


def _apply_store_settings(change: PendingChange) -> None:
    from settings.models import StoreSettings

    store = StoreSettings.load()
    for key, value in change.proposed_values.items():
        if hasattr(store, key):
            setattr(store, key, value)
    store.save()


def _apply_module_settings(change: PendingChange) -> None:
    from settings.settings_service import SettingsService

    payload = change.apply_payload or {}
    module = payload.get('module') or change.entity_id
    updates = payload.get('updates') or change.proposed_values
    SettingsService.set_many(module, updates, user=change.checked_by)


def _apply_role_permissions(change: PendingChange) -> None:
    from accounts.models import Permission, Role

    role = Role.objects.get(pk=change.entity_id)
    ids = change.proposed_values.get('permission_ids') or change.apply_payload.get('permission_ids') or []
    perms = Permission.objects.filter(id__in=ids)
    role.permissions.set(perms)


def _apply_sale_completed_edit(change: PendingChange) -> None:
    from approvals.sales_policy import SALE_EDIT_QUEUEABLE_FIELDS
    from sales.models import Sale

    sale = Sale.objects.get(pk=change.entity_id)
    for key, value in change.proposed_values.items():
        if key in SALE_EDIT_QUEUEABLE_FIELDS and hasattr(sale, key):
            setattr(sale, key, value)
    fields = [k for k in change.proposed_values if k in SALE_EDIT_QUEUEABLE_FIELDS]
    if fields:
        sale.save(update_fields=fields)


def _apply_sale_refund(change: PendingChange) -> None:
    from sales.models import Sale
    from sales.refunds import SaleRefundService

    sale = Sale.objects.get(pk=change.entity_id)
    payload = change.apply_payload or {}
    checker = change.checked_by
    if not checker:
        raise ValidationError('Refund approval requires a checker user.')

    refund = SaleRefundService().create_refund(
        sale,
        reason=change.reason,
        user=checker,
        items=payload.get('items') or None,
        full=bool(payload.get('full', False)),
    )
    change.apply_payload = {**payload, 'refund_id': refund.id, 'refund_number': refund.refund_number}
    change.save(update_fields=['apply_payload'])

    try:
        from utils.audit_events import log_sale_refunded

        log_sale_refunded(None, sale, refund)
    except Exception:
        pass


def _apply_sale_complete(change: PendingChange) -> None:
    from sales.models import Sale
    from sales.sale_completion_approval import approve_queued_sale

    sale = Sale.objects.get(pk=change.entity_id)
    checker = change.checked_by
    if not checker:
        raise ValidationError('Sale completion requires a manager or admin checker.')
    approve_queued_sale(sale, checker)
    sale.refresh_from_db()
    if sale.status == 'completed':
        try:
            from utils.audit_events import log_sale_completed

            class _Req:
                user = checker
                META = {}
                path = '/approvals/apply/sale-complete/'
                method = 'POST'

            log_sale_completed(_Req(), sale, source='approval')
        except Exception:
            pass


def _apply_sale_rollback(change: PendingChange) -> None:
    from sales.models import Sale
    from sales.rollback import rollback_sale

    sale = Sale.objects.get(pk=change.entity_id)
    checker = change.checked_by
    if not checker:
        raise ValidationError('Rollback approval requires an admin checker.')

    refund = rollback_sale(sale=sale, reason=change.reason, user=checker)
    payload = dict(change.apply_payload or {})
    change.apply_payload = {
        **payload,
        'refund_id': refund.id,
        'refund_number': refund.refund_number,
        'refund_type': refund.refund_type,
    }
    change.save(update_fields=['apply_payload'])

    try:
        from utils.audit_events import log_sale_rolled_back

        log_sale_rolled_back(None, sale, refund)
    except Exception:
        pass


def _apply_debt_collection(change: PendingChange) -> None:
    from sales.models import Customer
    from sales.services import CustomerService

    try:
        customer = Customer.objects.get(pk=change.entity_id)
    except Customer.DoesNotExist as exc:
        raise ValidationError('Customer no longer exists; reject this collection.') from exc

    payload = dict(change.apply_payload or {})
    try:
        amount = Decimal(str(payload.get('amount')))
    except (ArithmeticError, TypeError, ValueError) as exc:
        raise ValidationError('Invalid collection amount.') from exc

    occurred_at = None
    occurred_raw = (payload.get('occurred_at') or '').strip()
    if occurred_raw:
        from django.utils.dateparse import parse_datetime
        from django.utils import timezone as dj_tz

        occurred_at = parse_datetime(occurred_raw)
        if occurred_at and dj_tz.is_naive(occurred_at):
            occurred_at = dj_tz.make_aware(occurred_at)

    txn = CustomerService().record_wallet_payment(
        customer=customer,
        amount=amount,
        payment_method=payload.get('payment_method') or 'cash',
        reference=payload.get('reference') or '',
        notes=payload.get('notes') or '',
        user=change.made_by,
        payer_name=payload.get('payer_name') or '',
        payer_phone=payload.get('payer_phone') or '',
        mpesa_destination=payload.get('mpesa_destination') or '',
        occurred_at=occurred_at,
        receipt_image_path=payload.get('receipt_image_path') or '',
    )
    customer.refresh_from_db()
    change.apply_payload = {
        **payload,
        'transaction_id': txn.id,
        'wallet_balance': str(customer.wallet_balance),
    }
    change.save(update_fields=['apply_payload'])
    try:
        from utils.audit_events import log_debt_settlement_posted

        class _Req:
            """Minimal request shim so apply-path audits still capture the actor."""

            user = change.checked_by or change.made_by
            META = {}
            path = '/approvals/apply/debt-collection/'
            method = 'POST'

        log_debt_settlement_posted(
            _Req(),
            customer=customer,
            txn=txn,
            amount=amount,
            payment_method=payload.get('payment_method') or 'cash',
            reference=payload.get('reference') or '',
            pending_change_id=change.id,
            via='approval',
        )
    except Exception:
        pass


def _apply_sale_backfill(change: PendingChange) -> None:
    from sales.services import SaleService

    payload = dict(change.apply_payload or {})
    checker = change.checked_by or change.made_by
    if not checker:
        raise ValidationError('Backfill approval requires a checker user.')

    service = SaleService()
    result = service.create_backfill_from_payload(payload, user=checker)
    sale = result['sale']
    change.apply_payload = {
        **payload,
        'sale_id': sale.id,
        'sale_number': sale.sale_number,
    }
    change.entity_id = str(sale.pk)
    change.entity_type = 'sales.Sale'
    change.save(update_fields=['apply_payload', 'entity_id', 'entity_type'])

    from daily_notes.approval_notice import complete_manager_notes_for_change

    complete_manager_notes_for_change(change)

    try:
        from utils.audit_events import log_sale_completed

        log_sale_completed(None, sale, source='backfill')
    except Exception:
        pass
