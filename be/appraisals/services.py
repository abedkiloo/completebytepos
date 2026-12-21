"""
Appraisal progress snapshots and year-end salary-increment decisions.

Public entry points:
    - ``staff_snapshot`` / ``team_snapshots``
    - ``sync_salary_increment`` / ``decide_salary_increment`` / ``list_salary_increments``
    - HTTP under ``/api/appraisals/``

Reads posted sales only (via ``reports.sale_scope.posted_sales``). Approve may
write ``Employee.salary``; does not recalculate locked payroll runs.
"""

from __future__ import annotations

from calendar import monthrange
from collections import defaultdict
from datetime import datetime
from decimal import Decimal
from typing import Any, Iterable

from django.contrib.auth.models import User
from django.db.models import DecimalField, F, Q, Sum, Value
from django.db.models.functions import Coalesce, Greatest, Least, Lower, TruncDate, TruncMonth
from django.utils import timezone

from accounts.models import UserProfile
from reports.sale_scope import posted_sales
from sales.models import SaleRefund

from .engine import (
    apply_bonus_collection_gate,
    daily_star,
    greeting_copy,
    increment_progress_message,
    is_four_star_month,
    monthly_average,
    monthly_bonus,
    star_tone,
    year_end_result,
)
from .models import AppraisalSalaryIncrement
from .policy import (
    PolicyError,
    begin_template_at_date_cache,
    end_template_at_date_cache,
    load_template,
    public_policy,
    show_on_home,
    staff_facing,
    template_at_date,
    template_for_role,
    is_skipped_appraisal_role,
)
from .tips import pick_daily_tips


def _aware(dt: datetime) -> datetime:
    if timezone.is_naive(dt) and timezone.is_aware(timezone.now()):
        return timezone.make_aware(dt)
    return dt


def _year_bounds(year: int) -> tuple[datetime, datetime]:
    return _aware(datetime(year, 1, 1)), _aware(datetime(year + 1, 1, 1))


def _month_bounds(year: int, month: int) -> tuple[datetime, datetime]:
    start = _aware(datetime(year, month, 1))
    if month == 12:
        end = _aware(datetime(year + 1, 1, 1))
    else:
        end = _aware(datetime(year, month + 1, 1))
    return start, end


def _staff_q(user_id: int) -> Q:
    return Q(served_by_id=user_id) | Q(served_by__isnull=True, cashier_id=user_id)


def _display_name(user: User | None) -> str:
    if user is None:
        return 'Unassigned'
    full = user.get_full_name().strip()
    return full or user.username


_LEGACY_ROLE_NAMES = {
    'manager': 'Manager',
    'cashier': 'Sales Personnel',
    'admin': 'Super Admin',
    'super_admin': 'Super Admin',
}


def staff_role_name(user: User | None) -> str:
    """
    Resolve the display role used for appraisal templates.

    Args:
        user: Auth user, or None.

    Returns:
        Custom role name when set; else mapped legacy role; else
        ``'Sales Personnel'``. Never empty.
    """
    if user is None:
        return 'Sales Personnel'
    try:
        profile = user.profile
    except UserProfile.DoesNotExist:
        return 'Sales Personnel'
    custom = getattr(profile, 'custom_role', None)
    custom_name = str(getattr(custom, 'name', '') or '').strip()
    if custom_name:
        return custom_name
    legacy = (getattr(profile, 'role', None) or '').lower()
    return _LEGACY_ROLE_NAMES.get(legacy, 'Sales Personnel')


def uses_manager_daily_target(user: User | None) -> bool:
    name = staff_role_name(user)
    return name == 'Manager' or 'manager' in name.lower()


def user_has_personal_target(user: User | None) -> bool:
    return not is_skipped_appraisal_role(staff_role_name(user))


def template_for_user(user: User | None, template: dict[str, Any] | None = None) -> dict[str, Any]:
    base = template or load_template()
    return template_for_role(base, staff_role_name(user))


def applied_policy_payload(
    applied: dict[str, Any],
    *,
    role_name: str,
    base: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Role-scoped rules used for this user’s stars — not the global admin template."""
    base = base or {}
    return {
        'role': role_name,
        'daily_target': applied.get('daily_target'),
        'basic_pay': applied.get('basic_pay'),
        'year_end_increment': applied.get('year_end_increment'),
        'working_days': applied.get('working_days'),
        'four_star_month_min_avg': applied.get('four_star_month_min_avg'),
        'four_star_months_required': applied.get('four_star_months_required'),
        'annual_avg_required': applied.get('annual_avg_required'),
        'bonus_min_stars': applied.get('bonus_min_stars'),
        'bonus_cap': applied.get('bonus_cap'),
        'bonus_min_collection_ratio': applied.get('bonus_min_collection_ratio', 0.80),
        'bonus_policy_line': applied.get('bonus_policy_line') or base.get('bonus_policy_line'),
        'daily_star_bands': list(applied.get('daily_star_bands') or []),
        'monthly_bonus_bands': list(applied.get('monthly_bonus_bands') or []),
        'show_year_end_increment': bool(
            applied.get('show_year_end_increment', base.get('show_year_end_increment'))
        ),
        'sales_basis': applied.get('sales_basis') or 'posted_net',
    }


def _collected_expr(zero):
    return Least(
        Greatest(F('amount_paid'), zero),
        Greatest(F('total'), zero),
    )


def _net_sales_by_day(user_id: int, start: datetime, end: datetime) -> dict:
    return _bulk_net_sales_by_day([user_id], start, end).get(user_id, {})


def _collections_by_month(user_id: int, start: datetime, end: datetime) -> dict:
    """
    Money collected on a staff member's completed sales in the period.

    Uses ``min(amount_paid, total)`` so credit balances do not inflate collections.
    Fully refunded sales are excluded (same spirit as net sales).
    """
    return _bulk_collections_by_month([user_id], start, end).get(user_id, {})


def _collections_by_day(user_id: int, start: datetime, end: datetime) -> dict:
    """Per-day collected cash on a staff member's posted sales (min(amount_paid, total))."""
    return _bulk_collections_by_day([user_id], start, end).get(user_id, {})


def _bulk_net_sales_by_day(
    staff_ids: list[int], start: datetime, end: datetime
) -> dict[int, dict]:
    """One sales + one refunds aggregation for many staff → {user_id: {day: net}}."""
    if not staff_ids:
        return {}
    by_staff: dict[int, dict] = {sid: defaultdict(lambda: Decimal('0')) for sid in staff_ids}
    sales_qs = (
        posted_sales()
        .filter(occurred_at__gte=start, occurred_at__lt=end)
        .annotate(staff_id=Coalesce('served_by_id', 'cashier_id'))
        .filter(staff_id__in=staff_ids)
        .annotate(day=TruncDate('occurred_at'))
        .values('staff_id', 'day')
        .annotate(total=Sum('total'))
    )
    for row in sales_qs:
        sid, day = row['staff_id'], row['day']
        if sid is None or day is None:
            continue
        by_staff[sid][day] += row['total'] or Decimal('0')
    refund_qs = (
        SaleRefund.objects.filter(
            sale__status='completed',
            sale__occurred_at__gte=start,
            sale__occurred_at__lt=end,
        )
        .annotate(staff_id=Coalesce('sale__served_by_id', 'sale__cashier_id'))
        .filter(staff_id__in=staff_ids)
        .annotate(day=TruncDate('sale__occurred_at'))
        .values('staff_id', 'day')
        .annotate(total=Sum('amount'))
    )
    for row in refund_qs:
        sid, day = row['staff_id'], row['day']
        if sid is None or day is None:
            continue
        by_staff[sid][day] -= row['total'] or Decimal('0')
    return {
        sid: {day: max(Decimal('0'), amount) for day, amount in days.items()}
        for sid, days in by_staff.items()
    }


def _bulk_collections_by_month(
    staff_ids: list[int], start: datetime, end: datetime
) -> dict[int, dict]:
    if not staff_ids:
        return {}
    money_field = DecimalField(max_digits=14, decimal_places=2)
    zero = Value(Decimal('0.00'), output_field=money_field)
    out: dict[int, dict] = {sid: {} for sid in staff_ids}
    rows = (
        posted_sales()
        .filter(occurred_at__gte=start, occurred_at__lt=end)
        .exclude(refund_status='refunded')
        .annotate(staff_id=Coalesce('served_by_id', 'cashier_id'))
        .filter(staff_id__in=staff_ids)
        .annotate(month=TruncMonth('occurred_at'))
        .values('staff_id', 'month')
        .annotate(collected=Coalesce(Sum(_collected_expr(zero)), zero))
    )
    for row in rows:
        sid, month = row['staff_id'], row['month']
        if sid is None or month is None:
            continue
        out[sid][(month.year, month.month)] = Decimal(str(row['collected'] or 0))
    return out


def _bulk_collections_by_day(
    staff_ids: list[int], start: datetime, end: datetime
) -> dict[int, dict]:
    if not staff_ids:
        return {}
    money_field = DecimalField(max_digits=14, decimal_places=2)
    zero = Value(Decimal('0.00'), output_field=money_field)
    out: dict[int, dict] = {sid: {} for sid in staff_ids}
    rows = (
        posted_sales()
        .filter(occurred_at__gte=start, occurred_at__lt=end)
        .exclude(refund_status='refunded')
        .annotate(staff_id=Coalesce('served_by_id', 'cashier_id'))
        .filter(staff_id__in=staff_ids)
        .annotate(day=TruncDate('occurred_at'))
        .values('staff_id', 'day')
        .annotate(collected=Coalesce(Sum(_collected_expr(zero)), zero))
    )
    for row in rows:
        sid, day = row['staff_id'], row['day']
        if sid is None or day is None:
            continue
        out[sid][day] = Decimal(str(row['collected'] or 0))
    return out


# Sentinel: employee not resolved yet (look up). Explicit None = known absent.
_EMPLOYEE_UNSET = object()


def _bulk_employees_by_user(users: Iterable[User]) -> dict[int, Any]:
    """
    Map user.id → Employee in at most two queries (user FK, then email).

    Args:
        users: Iterable of auth users (0–tens of thousands). Emails are
            matched case-insensitively when the OneToOne ``user`` link is unset.

    Returns:
        Dict of user.id → Employee. Missing ids mean no employee row (callers
        should pass ``employee=None`` so ``_employee_for_user`` does not
        re-query).
    """
    user_list = list(users)
    if not user_list:
        return {}
    by_uid: dict[int, Any] = {}
    try:
        from employees.models import Employee

        uid_list = [u.id for u in user_list]
        for emp in Employee.objects.filter(user_id__in=uid_list):
            if emp.user_id is not None:
                by_uid[emp.user_id] = emp

        email_to_uid: dict[str, int] = {}
        for user in user_list:
            if user.id in by_uid:
                continue
            email = (getattr(user, 'email', '') or '').strip().lower()
            if email and email not in email_to_uid:
                email_to_uid[email] = user.id
        if email_to_uid:
            rows = (
                Employee.objects.annotate(email_l=Lower('email'))
                .filter(email_l__in=list(email_to_uid.keys()))
                .order_by('id')
            )
            # Prefer highest id per email (matches .order_by('-id').first()).
            best: dict[str, Any] = {}
            for emp in rows:
                key = (emp.email or '').strip().lower()
                best[key] = emp
            for email, emp in best.items():
                uid = email_to_uid.get(email)
                if uid is not None and uid not in by_uid:
                    by_uid[uid] = emp
    except Exception:
        return by_uid
    return by_uid


def attach_day_collections(
    rating: dict[str, Any],
    collected,
    *,
    required_ratio: float = 0.80,
) -> dict[str, Any]:
    """Add collected / debt mix and collections-vs-daily-target fields to a day rating."""
    sales = Decimal(str(rating.get('sales') or 0))
    if sales < 0:
        sales = Decimal('0')
    collected_amt = Decimal(str(collected or 0))
    if collected_amt < 0:
        collected_amt = Decimal('0')
    if sales > 0 and collected_amt > sales:
        collected_amt = sales
    debt = max(Decimal('0'), sales - collected_amt)
    target = Decimal(str(rating.get('target') or 0))
    ratio = (collected_amt / sales) if sales > 0 else Decimal('1')
    required = Decimal(str(required_ratio or 0.80))
    out = dict(rating)
    out['collected'] = float(collected_amt)
    out['debt'] = float(debt)
    out['collection_ratio'] = float(ratio)
    out['uncollected_pct'] = float(Decimal('1') - ratio) if sales > 0 else 0.0
    out['collection_required_ratio'] = float(required)
    out['collection_target_progress'] = (
        float(min(Decimal('1'), collected_amt / target)) if target > 0 else 1.0
    )
    return out


def _month_days(year: int, month: int, today, *, include_future: bool) -> Iterable:
    last = monthrange(year, month)[1]
    for day in range(1, last + 1):
        current = datetime(year, month, day).date()
        if not include_future and current > today:
            break
        yield current


def _join_date(user: User | None, *, employee=_EMPLOYEE_UNSET):
    """
    Hire date from Employee when present, else ``user.date_joined`` as a date.

    Args:
        user: Auth user, or None.
        employee: Preloaded Employee, ``None`` if known absent, or unset to look up.

    Returns:
        ``date`` or None.
    """
    if user is None:
        return None
    try:
        emp = _employee_for_user(user, employee=employee)
        if emp and getattr(emp, 'hire_date', None):
            return emp.hire_date
    except Exception:
        pass
    raw = getattr(user, 'date_joined', None)
    if raw is None:
        return None
    if timezone.is_aware(raw):
        return timezone.localtime(raw).date()
    return raw.date() if hasattr(raw, 'date') else raw


def _employee_for_user(user: User | None, *, employee=_EMPLOYEE_UNSET):
    """
    Resolve Employee for salary/hire fields without N+1 when preloaded.

    Args:
        user: Auth user, or None.
        employee: Preloaded Employee; pass ``None`` when the bulk path already
            confirmed there is no row (skips DB). Omit / unset to look up by
            ``user`` FK then email.

    Returns:
        Employee instance or None.
    """
    if employee is not _EMPLOYEE_UNSET:
        return employee
    if user is None:
        return None
    try:
        from employees.models import Employee

        linked = Employee.objects.filter(user=user).first()
        if linked:
            return linked
        email = (getattr(user, 'email', '') or '').strip()
        if not email:
            return None
        return Employee.objects.filter(email__iexact=email).order_by('-id').first()
    except Exception:
        return None


def _apply_employee_salary(
    user: User | None, template: dict[str, Any], *, employee=_EMPLOYEE_UNSET
) -> dict[str, Any]:
    """
    Overlay Employee.salary onto a role template when present.

    Args:
        user: Auth user, or None.
        template: Role-applied policy dict (mutated copy returned).
        employee: Preloaded Employee, ``None`` if known absent, or unset to look up.

    Returns:
        Copy of ``template`` with ``basic_pay`` possibly replaced.
    """
    applied = dict(template)
    emp = _employee_for_user(user, employee=employee)
    if emp is not None and emp.salary is not None:
        applied['basic_pay'] = float(emp.salary)
    return applied


def _applied_for_day(
    template: dict[str, Any],
    *,
    base_template=None,
    role_name: str | None = None,
    on_date=None,
) -> dict[str, Any]:
    if base_template is None or not role_name:
        return template
    return template_for_role(template_at_date(base_template, on_date), role_name)


def _cycle_eligible(hire_date, year: int, month: int) -> bool:
    """Incomplete first cycle (joined after month start) cannot qualify as a 4-star month."""
    if hire_date is None:
        return True
    month_start = datetime(year, month, 1).date()
    return hire_date <= month_start


def _empty_collection_fields(template: dict[str, Any] | None = None) -> dict[str, Any]:
    required = float((template or {}).get('bonus_min_collection_ratio') or 0.80)
    return {
        'bonus_earned': 0.0,
        'bonus_qualified': True,
        'collection_sold': 0.0,
        'collection_collected': 0.0,
        'collection_ratio': 1.0,
        'collection_required_ratio': required,
        'collection_shortfall': 0.0,
        'uncollected_pct': 0.0,
        'bonus_block_reasons': [],
    }


def _build_month(
    *,
    year: int,
    month: int,
    today,
    daily_net: dict,
    template: dict[str, Any],
    complete_month: bool,
    hire_date=None,
    base_template=None,
    role_name: str | None = None,
    collections_by_month: dict | None = None,
    include_days: bool = True,
) -> dict[str, Any]:
    """
    Score one calendar month of daily stars.

    Args:
        year / month: Calendar month to score (month 1–12).
        today: Anchor date for partial months.
        daily_net: Map of date → net sales Decimal.
        template: Role-applied scoring rules.
        complete_month: When True, include future days in the working-day window.
        hire_date: Optional join date; days before hire are skipped.
        base_template: Store template for versioned ``template_at_date``.
        role_name: Role label for applied-day resolution.
        collections_by_month: Optional (year, month) → collected map.
        include_days: When False, omit the per-day detail list (team board /
            year rollups). Star totals and four-star day counts still compute.

    Returns:
        Month snapshot dict. ``days`` is ``[]`` when ``include_days`` is False.
    """
    last = monthrange(year, month)[1]
    month_on = datetime(year, month, last).date()
    if month_on > today:
        month_on = today
    month_end_applied = _applied_for_day(
        template,
        base_template=base_template,
        role_name=role_name,
        on_date=month_on,
    )
    working_days = int(month_end_applied.get('working_days') or template.get('working_days') or 26)
    include_future = complete_month
    days = list(_month_days(year, month, today, include_future=include_future))[:working_days]
    star_total = Decimal('0')
    month_sales = Decimal('0')
    daily_rows = []
    four_star_days = 0
    scored_days = 0
    version_label = str((base_template or template).get('active_from') or '')
    for day in days:
        if hire_date and day < hire_date:
            continue
        applied = _applied_for_day(
            template, base_template=base_template, role_name=role_name, on_date=day
        )
        sales = daily_net.get(day, Decimal('0'))
        rating = daily_star(sales, applied)
        stars = Decimal(str(rating['stars']))
        star_total += stars
        month_sales += sales
        scored_days += 1
        if float(stars) >= 4:
            four_star_days += 1
        if include_days:
            daily_rows.append({
                'date': day.isoformat(),
                'config_version': str(applied.get('active_from') or version_label),
                **rating,
            })

    days_elapsed = scored_days
    days_remaining = max(0, working_days - len(days))
    official_avg = monthly_average(star_total, working_days)
    pace_avg = monthly_average(star_total, max(days_elapsed, 1))
    eligible = _cycle_eligible(hire_date, year, month)
    four_star = eligible and is_four_star_month(official_avg, month_end_applied)
    needed_points = Decimal(
        str(month_end_applied.get('four_star_month_min_avg') or 4)
    ) * Decimal(working_days)
    stars_needed = max(Decimal('0'), needed_points - star_total)
    progress = float(min(Decimal('1'), star_total / needed_points)) if needed_points > 0 else 1.0
    bonus = monthly_bonus(month_sales, month_end_applied)
    collected = Decimal('0')
    if collections_by_month is not None:
        collected = Decimal(str(collections_by_month.get((year, month), 0) or 0))
    bonus = apply_bonus_collection_gate(
        bonus_result=bonus,
        sold=month_sales,
        collected=collected,
        template=month_end_applied,
    )
    daily_target = float(month_end_applied.get('daily_target') or 0)
    return {
        'year': year,
        'month': month,
        'sales': float(month_sales),
        'expected_sales': daily_target * working_days,
        'star_total': float(star_total),
        'official_average': round(official_avg, 4),
        'pace_average': round(pace_avg, 4),
        'four_star_month': four_star,
        'four_star_month_eligible': eligible,
        'four_star_days': four_star_days,
        'progress_to_four_star': progress,
        'days_elapsed': days_elapsed,
        'working_days': working_days,
        'days_remaining': days_remaining,
        'stars_needed': float(stars_needed),
        'days': daily_rows,
        'stars': bonus['stars'],
        'bonus': bonus['bonus'],
        'bonus_earned': bonus.get('bonus_earned', bonus['bonus']),
        'bonus_qualified': bonus.get('bonus_qualified', True),
        'bonus_label': bonus['label'],
        'next_bonus': bonus['next_bonus'],
        'next_bonus_min': bonus['next_min'],
        'amount_to_next_bonus': bonus['amount_to_next'],
        'bonus_progress': bonus['progress'],
        'collection_sold': bonus.get('collection_sold', float(month_sales)),
        'collection_collected': bonus.get('collection_collected', 0.0),
        'collection_ratio': bonus.get('collection_ratio', 1.0),
        'collection_required_ratio': bonus.get('collection_required_ratio', 0.80),
        'collection_shortfall': bonus.get('collection_shortfall', 0.0),
        'bonus_block_reasons': list(bonus.get('bonus_block_reasons') or []),
        'uncollected_pct': (
            float(1.0 - float(bonus.get('collection_ratio') or 1.0))
            if float(month_sales) > 0
            else 0.0
        ),
        'tone': star_tone(official_avg if official_avg else bonus['stars']),
    }


def _build_year(
    *,
    year: int,
    today,
    daily_net: dict,
    template: dict[str, Any],
    hire_date=None,
    base_template=None,
    role_name: str | None = None,
    collections_by_month: dict | None = None,
) -> dict[str, Any]:
    months = []
    averages = []
    for month in range(1, 13):
        complete = (year, month) < (today.year, today.month)
        future = (year, month) > (today.year, today.month)
        if future:
            empty_bonus = monthly_bonus(0, template)
            snapshot = {
                'year': year,
                'month': month,
                'sales': 0.0,
                'star_total': 0.0,
                'official_average': 0.0,
                'pace_average': 0.0,
                'four_star_month': False,
                'four_star_month_eligible': _cycle_eligible(hire_date, year, month),
                'four_star_days': 0,
                'progress_to_four_star': 0.0,
                'days_elapsed': 0,
                'working_days': int(template.get('working_days') or 26),
                'days_remaining': int(template.get('working_days') or 26),
                'stars_needed': float(
                    Decimal(str(template.get('four_star_month_min_avg') or 4))
                    * Decimal(int(template.get('working_days') or 26))
                ),
                'days': [],
                'stars': empty_bonus['stars'],
                'bonus': empty_bonus['bonus'],
                'bonus_label': empty_bonus['label'],
                'next_bonus': empty_bonus['next_bonus'],
                'next_bonus_min': empty_bonus['next_min'],
                'amount_to_next_bonus': empty_bonus['amount_to_next'],
                'bonus_progress': empty_bonus['progress'],
                'tone': empty_bonus['tone'],
                **_empty_collection_fields(template),
            }
        else:
            # Year rollups never ship per-day rows — skip building them.
            snapshot = _build_month(
                year=year,
                month=month,
                today=today,
                daily_net=daily_net,
                template=template,
                complete_month=complete,
                hire_date=hire_date,
                base_template=base_template,
                role_name=role_name,
                collections_by_month=collections_by_month,
                include_days=False,
            )
            snapshot.pop('days', None)
        months.append(snapshot)
        averages.append(float(snapshot.get('official_average') or 0))

    result = year_end_result(averages, template)
    counted = sum(1 for snap in months if snap.get('four_star_month'))
    result['four_star_months'] = counted
    annual_needed = float(template.get('annual_avg_required') or 4)
    months_needed = int(template.get('four_star_months_required') or 8)
    result['qualifies'] = result['annual_average'] >= annual_needed and counted >= months_needed
    if not result['qualifies']:
        result['increment_awarded'] = 0.0
        result['new_basic'] = float(result.get('basic_pay') or 0)
    elapsed = today.month if today.year == year else (12 if today.year > year else 0)
    elapsed = max(0, min(12, elapsed))
    ytd = sum(averages[:elapsed]) / elapsed if elapsed else 0.0
    remaining = max(0, 12 - elapsed)
    current_avg = averages[elapsed - 1] if elapsed else 0.0
    projected_avgs = averages[:elapsed] + [current_avg] * remaining
    projected = year_end_result(projected_avgs, template)
    months_needed = int(template.get('four_star_months_required') or 8)
    progress = min(1.0, result['four_star_months'] / months_needed) if months_needed else 1.0
    return {
        'year': year,
        'months': months,
        'ytd_average': round(ytd, 4),
        'projected_annual_average': projected['annual_average'],
        'projected_qualifies': projected['qualifies'],
        'progress_to_increment': progress,
        'tone': star_tone(ytd or result['annual_average']),
        **result,
    }


def staff_snapshot(
    user: User,
    *,
    year: int | None = None,
    today=None,
    template=None,
    daily_net=None,
    collections_by_month=None,
    collections_by_day=None,
    employee=_EMPLOYEE_UNSET,
    include_days: bool = True,
    include_greeting: bool = True,
    sync_increment: bool = True,
    include_policy: bool = True,
) -> dict[str, Any]:
    """
    Build today/month/year star progress for one staff member.

    Args:
        user: Staff user whose posted sales/collections are scored.
        year: Calendar year to score. ``None`` → ``today.year``. Callers should
            keep years in a sane range (API uses roughly 2000–2100).
        today: Anchor date for “today” and partial months; default localdate().
        template: Optional loaded policy dict; ``None`` loads store template.
        daily_net / collections_by_*: Optional pre-aggregated maps for team
            bulk paths; ``None`` queries for this user only.
        employee: Preloaded ``Employee``, or ``None`` when bulk already confirmed
            absent (skips lookup). Omit to resolve by user FK / email.
        include_days: When False, current-month snapshot omits ``days`` detail
            (team board). Default True for ``/me``.
        include_greeting: When False, skip greeting/tips (team board).
        sync_increment: When False, skip salary-increment DB lookup/upsert
            (team board does not return increment rows).
        include_policy: When False, omit ``public_policy`` (team board already
            attaches one shared policy on the response).

    Returns:
        Dict with ``staff``, ``policy``, ``applied_policy``, ``today``,
        ``month``, ``year``, greeting/tips, and ``has_personal_target``.
        Skipped roles get null day/month/year blocks and
        ``has_personal_target=False``.

    Side effects:
        May persist/update ``AppraisalSalaryIncrement`` for completed past years
        via ``sync_salary_increment`` when ``sync_increment`` is True and
        ``persist=True`` (``today.year > year``).
    """
    today = today or timezone.localdate()
    year = int(year or today.year)
    base = template or load_template()
    # Reuse an outer team cache when present; otherwise cache template versions
    # for this request so /me does not deepcopy policy per working day.
    own_cache = _template_cache_inactive()
    cache_token = begin_template_at_date_cache() if own_cache else None
    try:
        return _staff_snapshot_body(
            user,
            year=year,
            today=today,
            base=base,
            daily_net=daily_net,
            collections_by_month=collections_by_month,
            collections_by_day=collections_by_day,
            employee=employee,
            include_days=include_days,
            include_greeting=include_greeting,
            sync_increment=sync_increment,
            include_policy=include_policy,
        )
    finally:
        if cache_token is not None:
            end_template_at_date_cache(cache_token)


def _template_cache_inactive() -> bool:
    """True when no request-local template_at_date cache is active."""
    from .policy import _template_at_date_cache

    return _template_at_date_cache.get() is None


def _staff_snapshot_body(
    user: User,
    *,
    year: int,
    today,
    base: dict[str, Any],
    daily_net,
    collections_by_month,
    collections_by_day,
    employee,
    include_days: bool,
    include_greeting: bool,
    sync_increment: bool,
    include_policy: bool,
) -> dict[str, Any]:
    if not user_has_personal_target(user):
        return {
            'staff': {
                'id': user.id,
                'username': user.username,
                'name': _display_name(user),
                'role': staff_role_name(user),
            },
            'policy': public_policy(base) if include_policy else None,
            'applied_policy': None,
            'has_personal_target': False,
            'today': None,
            'month': None,
            'year': None,
            'greeting': None,
            'today_tips': None,
            'show_on_home': False,
            'staff_facing': staff_facing() if include_policy else False,
        }
    applied = _apply_employee_salary(
        user, template_for_user(user, base), employee=employee
    )
    hire_date = _join_date(user, employee=employee)
    role_name = staff_role_name(user)
    start, end = _year_bounds(year)
    if daily_net is None:
        daily_net = _net_sales_by_day(user.id, start, end)
    if collections_by_month is None:
        collections_by_month = _collections_by_month(user.id, start, end)
    if collections_by_day is None:
        collections_by_day = _collections_by_day(user.id, start, end)
    if year < today.year:
        month_today = datetime(year, 12, 31).date()
    elif year > today.year:
        month_today = datetime(year, 1, 1).date()
    else:
        month_today = today
    today_applied = _applied_for_day(
        applied, base_template=base, role_name=role_name, on_date=today
    )
    today_applied = _apply_employee_salary(
        user, today_applied, employee=employee
    )
    today_sales = daily_net.get(today, Decimal('0')) if today.year == year else Decimal('0')
    today_collected = (
        collections_by_day.get(today, Decimal('0')) if today.year == year else Decimal('0')
    )
    today_rating = attach_day_collections(
        daily_star(today_sales, today_applied),
        today_collected,
        required_ratio=float(today_applied.get('bonus_min_collection_ratio') or 0.80),
    )
    month = _build_month(
        year=year,
        month=month_today.month,
        today=month_today,
        daily_net=daily_net,
        template=applied,
        complete_month=year < today.year,
        hire_date=hire_date,
        base_template=base,
        role_name=role_name,
        collections_by_month=collections_by_month,
        include_days=include_days,
    )
    year_snap = _build_year(
        year=year,
        today=today,
        daily_net=daily_net,
        template=applied,
        hire_date=hire_date,
        base_template=base,
        role_name=role_name,
        collections_by_month=collections_by_month,
    )
    greeting = None
    tips = None
    if include_greeting:
        greeting = greeting_copy(
            today_rating,
            month,
            year_snap,
            show_increment=bool(base.get('show_year_end_increment')),
        )
        tips = pick_daily_tips(base, today)
        year_snap['increment_message'] = (
            increment_progress_message(year_snap, applied)
            if base.get('show_year_end_increment')
            else ''
        )
    else:
        year_snap['increment_message'] = ''
    if sync_increment:
        year_snap['increment'] = sync_salary_increment(
            user, year_snap, role_name, persist=today.year > year
        )
    else:
        year_snap['increment'] = None
    return {
        'staff': {
            'id': user.id,
            'username': user.username,
            'name': _display_name(user),
            'role': role_name,
            'join_date': hire_date.isoformat() if hire_date else None,
        },
        'policy': public_policy(base) if include_policy else None,
        'applied_policy': applied_policy_payload(
            today_applied, role_name=role_name, base=base
        ),
        'sales_basis': applied.get('sales_basis') or 'posted_net',
        'today': {'date': today.isoformat(), **today_rating},
        'month': month,
        'year': year_snap,
        'greeting': greeting,
        'today_tips': tips,
        'show_on_home': show_on_home() if include_greeting else False,
        'staff_facing': staff_facing(),
        'has_personal_target': True,
    }


def _staff_ids_with_sales(start: datetime, end: datetime) -> list[int]:
    """
    Distinct staff credited on posted sales in ``[start, end)``.

    Uses two index-friendly queries (served_by / cashier) instead of a
    ``Coalesce`` annotation that blocks index use on large year ranges.

    Args:
        start: Inclusive lower bound (aware datetime).
        end: Exclusive upper bound (aware datetime).

    Returns:
        Deduplicated user ids (0–tens of thousands in extreme shops). Empty
        list when nobody sold.
    """
    # Clear Sale.Meta.ordering so DISTINCT staff_id queries stay index-friendly.
    base = (
        posted_sales()
        .filter(occurred_at__gte=start, occurred_at__lt=end)
        .order_by()
    )
    served = set(
        base.exclude(served_by_id=None)
        .values_list('served_by_id', flat=True)
        .distinct()
    )
    cashiers = set(
        base.filter(served_by_id__isnull=True)
        .exclude(cashier_id=None)
        .values_list('cashier_id', flat=True)
        .distinct()
    )
    return [sid for sid in (served | cashiers) if sid]


def team_snapshots(*, year: int | None = None, today=None, template=None) -> dict[str, Any]:
    """
    Build appraisal snapshots for every staff id with posted sales in ``year``.

    Args:
        year: Calendar year; ``None`` → local today year.
        today: Anchor date; default localdate().
        template: Optional shared policy template.

    Returns:
        Dict with per-staff results plus team insights. Staff set is unbounded
        by distinct cashiers/served_by on posted sales in that year.
    """
    today = today or timezone.localdate()
    year = int(year or today.year)
    template = template or load_template()
    start, end = _year_bounds(year)
    staff_ids = _staff_ids_with_sales(start, end)
    users = {
        u.id: u
        for u in User.objects.filter(id__in=staff_ids, is_active=True).select_related(
            'profile', 'profile__custom_role'
        )
    }
    scored = [
        u
        for u in sorted(users.values(), key=lambda u: _display_name(u).lower())
        if user_has_personal_target(u)
    ]
    scored_ids = [u.id for u in scored]
    # Batch: ~4 queries for the whole team instead of ~4 per person.
    net_by_user = _bulk_net_sales_by_day(scored_ids, start, end)
    coll_month_by_user = _bulk_collections_by_month(scored_ids, start, end)
    coll_day_by_user = _bulk_collections_by_day(scored_ids, start, end)
    employees_by_user = _bulk_employees_by_user(scored)

    cache_token = begin_template_at_date_cache()
    results = []
    try:
        for user in scored:
            # Lean path: no day detail, greeting, tips, or increment N+1.
            snap = staff_snapshot(
                user,
                year=year,
                today=today,
                template=template,
                daily_net=net_by_user.get(user.id) or {},
                collections_by_month=coll_month_by_user.get(user.id) or {},
                collections_by_day=coll_day_by_user.get(user.id) or {},
                employee=employees_by_user.get(user.id),
                include_days=False,
                include_greeting=False,
                sync_increment=False,
                include_policy=False,
            )
            month = snap.get('month') or {}
            year_block = snap.get('year') or {}
            results.append({
                'staff': snap['staff'],
                'today': snap['today'],
                'month': {
                    'sales': month.get('sales'),
                    'expected_sales': month.get('expected_sales'),
                    'stars': month.get('stars'),
                    'bonus': month.get('bonus'),
                    'bonus_earned': month.get('bonus_earned'),
                    'bonus_qualified': month.get('bonus_qualified', True),
                    'bonus_block_reasons': month.get('bonus_block_reasons') or [],
                    'collection_ratio': month.get('collection_ratio'),
                    'collection_required_ratio': month.get(
                        'collection_required_ratio'
                    ),
                    'collection_collected': month.get('collection_collected'),
                    'collection_sold': month.get('collection_sold'),
                    'collection_shortfall': month.get('collection_shortfall'),
                    'official_average': month.get('official_average'),
                    'four_star_month': month.get('four_star_month'),
                    'four_star_days': month.get('four_star_days'),
                    'next_bonus': month.get('next_bonus'),
                    'amount_to_next_bonus': month.get('amount_to_next_bonus'),
                    'progress_to_four_star': month.get('progress_to_four_star'),
                    'tone': month.get('tone'),
                },
                'year': {
                    'annual_average': year_block.get('annual_average'),
                    'ytd_average': year_block.get('ytd_average'),
                    'four_star_months': year_block.get('four_star_months'),
                    'four_star_months_required': year_block.get(
                        'four_star_months_required'
                    ),
                    'qualifies': year_block.get('qualifies'),
                    'projected_qualifies': year_block.get('projected_qualifies'),
                    'new_basic': year_block.get('new_basic'),
                    'progress_to_increment': year_block.get('progress_to_increment'),
                    'tone': year_block.get('tone'),
                },
                'annual_status': _annual_status(snap),
            })
    finally:
        end_template_at_date_cache(cache_token)
    return {
        'year': year,
        'policy': public_policy(template),
        'results': results,
        'insights': build_team_insights(results, template),
    }


def _annual_status(snap: dict[str, Any]) -> str:
    year = snap.get('year') or {}
    if year.get('qualifies') or year.get('projected_qualifies'):
        return 'On track'
    needed = int(year.get('four_star_months_required') or 8)
    have = int(year.get('four_star_months') or 0)
    if needed - have == 1:
        return 'Close'
    return 'At risk'


def build_team_insights(results: list[dict[str, Any]], template: dict[str, Any]) -> dict[str, Any]:
    rows = [row for row in results if row.get('today')]
    today_hitting = sum(1 for row in rows if float((row.get('today') or {}).get('stars') or 0) >= 4)
    today_below = max(0, len(rows) - today_hitting)
    four_star_avg = sum(
        1
        for row in rows
        if float((row.get('month') or {}).get('official_average') or 0)
        >= float(template.get('four_star_month_min_avg') or 4)
    )
    bonuses = sum(float((row.get('month') or {}).get('bonus') or 0) for row in rows)
    close = sum(
        1
        for row in rows
        if int((row.get('year') or {}).get('four_star_months_required') or 8)
        - int((row.get('year') or {}).get('four_star_months') or 0)
        == 1
        and not (row.get('year') or {}).get('qualifies')
    )
    at_risk = sum(1 for row in rows if (row.get('annual_status') == 'At risk'))
    avg_stars = (
        sum(float((row.get('month') or {}).get('official_average') or 0) for row in rows) / len(rows)
        if rows
        else 0
    )
    projected_increments = sum(
        1 for row in rows if (row.get('year') or {}).get('projected_qualifies')
    )
    total_today = sum(float((row.get('today') or {}).get('sales') or 0) for row in rows)
    total_month = sum(float((row.get('month') or {}).get('sales') or 0) for row in rows)
    lines = []
    if rows:
        lines.append(
            f'{four_star_avg} employee{"s" if four_star_avg != 1 else ""} '
            f'{"are" if four_star_avg != 1 else "is"} currently averaging 4 Stars or above.'
        )
        if close:
            lines.append(
                f'{close} employee{"s" if close != 1 else ""} '
                f'{"are" if close != 1 else "is"} one 4-Star month away from the annual increment.'
            )
        role_avgs: dict[str, list[float]] = defaultdict(list)
        for row in rows:
            role = (row.get('staff') or {}).get('role') or 'Sales'
            role_avgs[role].append(float((row.get('month') or {}).get('official_average') or 0))
        for role, values in sorted(role_avgs.items(), key=lambda item: item[0].lower())[:4]:
            mean = sum(values) / len(values)
            lines.append(f'{role} averaging {mean:.1f} Stars this month.')
        lines.append(f'KES {int(bonuses):,} in monthly bonuses is currently projected.')
        if projected_increments:
            lines.append(
                f'{projected_increments} employee{"s" if projected_increments != 1 else ""} '
                f'projected to qualify for the annual increment this year.'
            )
    return {
        'headcount': len(rows),
        'total_today_sales': total_today,
        'total_month_sales': total_month,
        'hitting_target_today': today_hitting,
        'below_target_today': today_below,
        'four_star_today': today_hitting,
        'four_star_month_average': four_star_avg,
        'average_stars_today': round(avg_stars, 2),
        'total_monthly_bonus': bonuses,
        'close_to_increment': close,
        'at_risk': at_risk,
        'projected_increments': projected_increments,
        'lines': lines,
    }


def serialize_increment(row: AppraisalSalaryIncrement | None) -> dict[str, Any] | None:
    if row is None:
        return None
    return {
        'id': row.id,
        'user_id': row.user_id,
        'year': row.year,
        'role_name': row.role_name,
        'previous_basic': float(row.previous_basic),
        'increment_amount': float(row.increment_amount),
        'new_basic': float(row.new_basic),
        'annual_average': row.annual_average,
        'four_star_months': row.four_star_months,
        'four_star_months_required': row.four_star_months_required,
        'qualifies': row.qualifies,
        'status': row.status,
        'effective_date': row.effective_date.isoformat() if row.effective_date else None,
        'reason': row.reason,
        'approved_by_id': row.approved_by_id,
        'approved_at': row.approved_at.isoformat() if row.approved_at else None,
    }


def _increment_payload(user: User, year_snap: dict[str, Any], role_name: str) -> dict[str, Any]:
    qualifies = bool(year_snap.get('qualifies'))
    return {
        'role_name': role_name,
        'previous_basic': year_snap.get('basic_pay') or 0,
        'increment_amount': year_snap.get('increment_awarded') or 0,
        'new_basic': year_snap.get('new_basic') or year_snap.get('basic_pay') or 0,
        'annual_average': year_snap.get('annual_average') or 0,
        'four_star_months': year_snap.get('four_star_months') or 0,
        'four_star_months_required': year_snap.get('four_star_months_required') or 8,
        'qualifies': qualifies,
        'status': (
            AppraisalSalaryIncrement.STATUS_PENDING
            if qualifies
            else AppraisalSalaryIncrement.STATUS_NOT_ELIGIBLE
        ),
    }


def sync_salary_increment(
    user: User,
    year_snap: dict[str, Any],
    role_name: str,
    *,
    persist: bool,
) -> dict[str, Any] | None:
    """
    Upsert or preview the year-end increment row from a year snapshot.

    Args:
        user: Staff user.
        year_snap: Year block from ``_build_year`` / ``staff_snapshot``.
        role_name: Role label stored on the increment row.
        persist: When False, return existing row or an unsaved preview payload
            (``id=None``). When True, get_or_create and refresh non-approved rows.

    Returns:
        Serialized increment dict, or preview dict when not persisted.

    Invariants:
        Already-``approved`` rows are never overwritten by recalculation.
    """
    payload = _increment_payload(user, year_snap, role_name)
    if not persist:
        existing = AppraisalSalaryIncrement.objects.filter(
            user=user, year=year_snap.get('year')
        ).first()
        if existing:
            return serialize_increment(existing)
        return {**payload, 'id': None, 'effective_date': None, 'approved_by_id': None, 'approved_at': None}
    row, _created = AppraisalSalaryIncrement.objects.get_or_create(
        user=user,
        year=int(year_snap.get('year')),
        defaults=payload,
    )
    if row.status == AppraisalSalaryIncrement.STATUS_APPROVED:
        return serialize_increment(row)
    for key, value in payload.items():
        setattr(row, key, value)
    row.save()
    return serialize_increment(row)


def list_salary_increments(*, year: int | None = None) -> list[dict[str, Any]]:
    """
    List year-end increment rows for managers.

    Args:
        year: Calendar year filter. ``None`` defaults to the local current year
            so the increments API stays bounded (not a full history dump).

    Returns:
        Serialized increment dicts (0–N rows for that year).
    """
    qs = AppraisalSalaryIncrement.objects.select_related('user', 'approved_by')
    year = int(year or timezone.localdate().year)
    qs = qs.filter(year=year)
    return [serialize_increment(row) for row in qs]


def decide_salary_increment(
    increment_id: int,
    *,
    user,
    request=None,
    approve: bool,
    reason: str = '',
    effective_date=None,
) -> dict[str, Any]:
    """
    Approve or reject a pending salary increment.

    Args:
        increment_id: Primary key of ``AppraisalSalaryIncrement``.
        user: Acting checker (stored on ``approved_by``).
        request: Optional HTTP request for audit IP/path.
        approve: True to approve; False to reject.
        reason: Free text; truncated to 500 chars. May be blank.
        effective_date: Date salary takes effect; default local today on approve.

    Returns:
        Serialized increment after status change.

    Raises:
        PolicyError: Missing row, already approved, or approve when
            ``qualifies`` is False.

    Side effects:
        On approve, sets linked ``Employee.salary = new_basic`` when present.
        Writes an ``AuditLog`` under ``module=appraisals``. Does not create
        payroll runs or maker-checker ``PendingChange`` rows.
    """
    try:
        row = AppraisalSalaryIncrement.objects.select_related('user').get(pk=increment_id)
    except AppraisalSalaryIncrement.DoesNotExist as exc:
        raise PolicyError('Salary increment record not found.') from exc
    if row.status == AppraisalSalaryIncrement.STATUS_APPROVED:
        raise PolicyError('This increment has already been approved.')
    if approve:
        if not row.qualifies:
            raise PolicyError('Employee does not qualify for an increment.')
        row.status = AppraisalSalaryIncrement.STATUS_APPROVED
        row.approved_by = user
        row.approved_at = timezone.now()
        row.effective_date = effective_date or timezone.localdate()
        row.reason = (reason or '')[:500]
        row.save()
        employee = _employee_for_user(row.user)
        if employee is not None:
            employee.salary = row.new_basic
            employee.save(update_fields=['salary', 'updated_at'])
    else:
        row.status = AppraisalSalaryIncrement.STATUS_REJECTED
        row.approved_by = user
        row.approved_at = timezone.now()
        row.reason = (reason or '')[:500]
        row.save()
    try:
        from accounts.models import AuditLog
        from utils.audit import log_audit

        log_audit(
            request,
            AuditLog.ACTION_UPDATE,
            row,
            module='appraisals',
            object_repr=f'Salary increment {row.user_id}:{row.year}',
            changes={
                'status': row.status,
                'previous_basic': float(row.previous_basic),
                'new_basic': float(row.new_basic),
                'reason': row.reason,
            },
        )
    except Exception:
        pass
    return serialize_increment(row)
