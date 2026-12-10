"""Who may propose vs approve pending changes."""

from __future__ import annotations

from approvals.registry import (
    ACTION_DEBT_COLLECTION,
    ACTION_SALE_BACKFILL,
    ACTION_SALE_COMPLETE,
    ACTION_SALE_REFUND,
    ACTION_SALE_ROLLBACK,
    CHECKER_MODULE_BY_ACTION,
)


def is_maker_checker_enabled() -> bool:
    from settings.models import StoreSettings

    store = StoreSettings.load()
    return bool(getattr(store, 'maker_checker_enabled', True))


def is_sales_maker_checker_active() -> bool:
    from approvals.sales_policy import is_sales_maker_checker_active as _active

    return _active()


def is_emergency_stock_mode() -> bool:
    from settings.models import StoreSettings

    store = StoreSettings.load()
    return bool(getattr(store, 'emergency_stock_mode', False))


def user_can_check(user, action_type: str) -> bool:
    """Checker: super admin/staff or has module ``approve`` for this action."""
    if not user or not getattr(user, 'is_authenticated', False):
        return False
    if action_type in (ACTION_SALE_ROLLBACK, ACTION_SALE_REFUND):
        # Void/refund and rollback: managers may only request; only Admin/Super Admin
        # may approve (and only Admin/Super Admin may apply immediately).
        return user_has_admin_checker_override(user)
    if action_type == ACTION_DEBT_COLLECTION:
        # Staff managers still need the Roles checkbox to approve collections.
        return user_has_admin_checker_override(user) or (
            getattr(user, 'profile', None)
            and user.profile.has_permission('debt_management', 'approve')
        )
    if action_type == ACTION_SALE_COMPLETE:
        return user_has_admin_checker_override(user) or (
            getattr(user, 'profile', None)
            and user.profile.has_permission('sales', 'approve')
        )
    if user.is_superuser or user.is_staff:
        return True
    profile = getattr(user, 'profile', None)
    if profile and profile.role == 'super_admin':
        return True
    module = CHECKER_MODULE_BY_ACTION.get(action_type, 'settings')
    if profile and profile.has_permission(module, 'approve'):
        return True
    if profile and profile.has_permission(module, 'manage'):
        return True
    return False


_ADMIN_CUSTOM_ROLE_NAMES = frozenset({'Admin', 'Administrator', 'Super Admin'})


def user_has_admin_checker_override(user) -> bool:
    """Only Admin/Super Admin may approve a change they submitted or final-approve expenses."""
    if not user or not getattr(user, 'is_authenticated', False):
        return False
    if user.is_superuser:
        return True
    profile = getattr(user, 'profile', None)
    if profile is None:
        return False
    if profile.role in ('admin', 'super_admin'):
        return True
    custom = getattr(profile, 'custom_role', None)
    custom_name = (getattr(custom, 'name', '') or '').strip() if custom is not None else ''
    return custom_name in _ADMIN_CUSTOM_ROLE_NAMES


PAST_DATED_ADMIN_ONLY_MESSAGE = (
    'This item is dated before today. Only an admin can approve or return past-dated items.'
)

_PAST_APPROVER_ROLE_NAMES = frozenset({'Super Admin', 'Admin', 'Administrator'})


def user_may_approve_past_items(user) -> bool:
    """Admin / Super Admin only — managers approve today's items, admins anything older."""
    if not user or not getattr(user, 'is_authenticated', False):
        return False
    if getattr(user, 'is_superuser', False):
        return True
    profile = getattr(user, 'profile', None)
    if profile is None:
        return False
    if (getattr(profile, 'role', None) or '') in ('admin', 'super_admin'):
        return True
    role = getattr(profile, 'custom_role', None)
    return (getattr(role, 'name', None) or '').strip() in _PAST_APPROVER_ROLE_NAMES


def _local_day(value):
    """Date / datetime / ISO string -> local calendar date (None if unknown)."""
    from datetime import date, datetime

    from django.utils import timezone
    from django.utils.dateparse import parse_date, parse_datetime

    if value in (None, ''):
        return None
    if isinstance(value, str):
        parsed = parse_datetime(value)
        if parsed is None:
            return parse_date(value[:10])
        value = parsed
    if isinstance(value, datetime):
        if timezone.is_naive(value):
            value = timezone.make_aware(value, timezone.get_current_timezone())
        return timezone.localtime(value).date()
    if isinstance(value, date):
        return value
    return None


def earliest_business_day(*values):
    days = [d for d in (_local_day(v) for v in values) if d is not None]
    return min(days) if days else None


def is_past_dated(*values) -> bool:
    """True when the earliest of the given dates falls before today (local)."""
    from django.utils import timezone

    day = earliest_business_day(*values)
    return bool(day and day < timezone.localdate())


def change_business_dates(change, *, sales_by_id: dict | None = None) -> list:
    """Dates that place a pending change on a business day (request day + item day)."""
    dates = [change.made_at]
    payload = change.apply_payload or {}
    if change.action_type == ACTION_SALE_BACKFILL:
        dates.append(payload.get('occurred_at'))
    elif change.action_type == ACTION_SALE_COMPLETE:
        occurred = None
        try:
            sale_id = int(change.entity_id)
        except (TypeError, ValueError):
            sale_id = None
        if sales_by_id is not None and sale_id is not None:
            sale = sales_by_id.get(sale_id)
            occurred = getattr(sale, 'occurred_at', None) if sale is not None else None
        elif sale_id is not None:
            from sales.models import Sale

            occurred = (
                Sale.objects.filter(pk=sale_id)
                .values_list('occurred_at', flat=True)
                .first()
            )
        dates.append(occurred)
    return dates


def change_is_past_dated(change, *, sales_by_id: dict | None = None) -> bool:
    return is_past_dated(*change_business_dates(change, sales_by_id=sales_by_id))


def user_may_approve_dated_item(user, *dates) -> bool:
    return user_may_approve_past_items(user) or not is_past_dated(*dates)


POSTED_CORRECTION_ADMIN_ONLY_MESSAGE = (
    'This sale was already posted and returned for correction. '
    'Only an Admin or Super Admin can approve or return it.'
)


def change_is_posted_sale_correction(change) -> bool:
    """True when approving would re-post a sale that was already live once."""
    if not change or change.action_type != ACTION_SALE_COMPLETE:
        return False
    from sales.models import Sale
    from sales.sale_completion_approval import sale_was_returned_from_completed

    try:
        sale_id = int(change.entity_id)
    except (TypeError, ValueError):
        return False
    sale = Sale.objects.filter(pk=sale_id).first()
    return bool(sale and sale_was_returned_from_completed(sale))


def user_may_approve_change(user, change) -> bool:
    if not user_can_check(user, change.action_type):
        return False
    if change_is_past_dated(change) and not user_may_approve_past_items(user):
        return False
    if change_is_posted_sale_correction(change) and not user_has_admin_checker_override(user):
        return False
    if change.made_by_id and change.made_by_id == user.id:
        return user_has_admin_checker_override(user)
    return True
