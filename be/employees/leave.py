"""
One-day leave and sick-day requests.

A sales person or any other employee asks a manager. A manager asks a
director. The decision is texted to the person who asked and to the
directors. A person cannot decide their own day.

Public entry points:
    - ``file_leave`` — create one pending day
    - ``decide_leave`` — approve or reject
    - ``update_leave_decision_note`` — edit the manager note after a decision
    - ``leave_rows`` — the list the signed-in person may see
"""

from __future__ import annotations

import logging
from datetime import date, datetime, timedelta

from django.contrib.auth.models import User
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from employees.models import LeaveRequest

logger = logging.getLogger(__name__)

NOTE_MAX = 1000
LIST_MAX = 100
PEOPLE_MAX = 200
LEAVE_DAY_MAX = 31
SMS_MAX = 30
LEAVE_AHEAD_DAYS = 90
SICK_BACK_DAYS = 2
SICK_AHEAD_DAYS = 30
ROLE_DIRECTOR = 'Director'
ROLE_MANAGER = 'Manager'


def _profile(user):
    """
    Return the user's profile, or None.

    Args:
        user: Django user or None.

    Returns:
        UserProfile or None. No writes.
    """
    if user is None or not getattr(user, 'is_authenticated', False):
        return None
    return getattr(user, 'profile', None)


def is_director(user) -> bool:
    """
    True when this person decides a manager's day off.

    Args:
        user: Signed-in user.

    Returns:
        bool. Super Admin counts, as does legacy role ``director`` or
        job role Director. No writes.
    """
    if user is None or not getattr(user, 'is_authenticated', False):
        return False
    if getattr(user, 'is_superuser', False):
        return True
    profile = _profile(user)
    if profile is None:
        return False
    if profile.role == 'director':
        return True
    role = getattr(profile, 'custom_role', None)
    return bool(role and role.name == ROLE_DIRECTOR)


def is_manager(user) -> bool:
    """
    True when this person is a manager and not a director.

    Args:
        user: Signed-in user.

    Returns:
        bool. No writes.
    """
    if is_director(user):
        return False
    profile = _profile(user)
    if profile is None:
        return False
    if profile.role == 'manager':
        return True
    role = getattr(profile, 'custom_role', None)
    return bool(role and role.name == ROLE_MANAGER)


def is_leave_overseer(user) -> bool:
    """
    True when Admin / Super Admin may see all leave statuses.

    Overseers read every employee's leave (pending included). They do not
    gain ``may_decide`` from this flag — approve/reject stays with the
    manager/director hierarchy unless that person is also required to act.

    Args:
        user: Signed-in user or None.

    Returns:
        bool. Uses ``user_has_admin_checker_override``. No writes.
    """
    from approvals.permissions import user_has_admin_checker_override

    return user_has_admin_checker_override(user)


def _name(user) -> str:
    """
    Short display name, 1–80 characters.

    Args:
        user: Django user.

    Returns:
        str. Never a phone number. No writes.
    """
    full = ''
    if user is not None:
        full = (user.get_full_name() or '').strip() or user.get_username()
    return (full or 'Staff')[:80]


def _today():
    """
    Today's date in the store timezone.

    Returns:
        datetime.date. No writes.
    """
    return timezone.localdate()


def _check_day(kind: str, day) -> None:
    """
    Keep a request inside the allowed window.

    Args:
        kind: ``leave`` or ``sick``.
        day: datetime.date.

    Returns:
        None.

    Raises:
        ValidationError: The day is outside the window.
    """
    today = _today()
    if kind == LeaveRequest.KIND_SICK:
        start = today - timedelta(days=SICK_BACK_DAYS)
        end = today + timedelta(days=SICK_AHEAD_DAYS)
        label = 'A sick day'
    else:
        start = today
        end = today + timedelta(days=LEAVE_AHEAD_DAYS)
        label = 'A day off'
    if day < start or day > end:
        raise ValidationError({
            'day': f'{label} must be between {start.isoformat()} and {end.isoformat()}.',
        })


def may_decide(actor, leave: LeaveRequest) -> bool:
    """
    Whether this person may approve or reject the request.

    Args:
        actor: Signed-in user.
        leave: Pending or closed request.

    Returns:
        bool. The requester is never allowed. A manager decides staff.
        A director decides a manager. No writes.
    """
    if actor is None or leave is None:
        return False
    if actor.id == leave.user_id:
        return False
    if is_manager(leave.user) or is_director(leave.user):
        return is_director(actor)
    return is_manager(actor) or is_director(actor)


def may_view_person_leave(viewer, subject) -> bool:
    """
    Whether ``viewer`` may see all leave history for ``subject``.

    Args:
        viewer: Signed-in user.
        subject: Employee whose leave is requested.

    Returns:
        bool: Own history always. Admin / Super Admin see everyone.
        Managers see staff; directors see managers. Same routing as
        ``may_decide`` for the hierarchy path, but for any status.
        No writes.
    """
    if viewer is None or subject is None:
        return False
    if viewer.id == getattr(subject, 'id', None):
        return True
    if is_leave_overseer(viewer):
        return True
    if is_manager(subject) or is_director(subject):
        return is_director(viewer)
    return is_manager(viewer) or is_director(viewer)


def leave_rows(
    user,
    *,
    user_id: int | None = None,
    status: str | None = None,
) -> list:
    """
    Requests this person may see.

    Args:
        user: Signed-in user.
        user_id: Optional employee user id (1–2^31-1). When set, only that
            person's rows are returned, and only if the viewer may see them.
        status: Optional ``pending`` / ``approved`` / ``rejected``. Blank
            means every status the viewer is allowed to see.

    Returns:
        list[LeaveRequest]: Own rows always (unless filtered to someone
        else). Approvers also see team pending they may decide, plus full
        history for people they supervise. Admin / Super Admin see every
        status for everyone (``can_decide`` still follows hierarchy).
        At most 100. No writes.
    """
    status_filter = (status or '').strip().lower()
    if status_filter and status_filter not in (
        LeaveRequest.STATUS_PENDING,
        LeaveRequest.STATUS_APPROVED,
        LeaveRequest.STATUS_REJECTED,
    ):
        status_filter = ''

    target_id = None
    if user_id is not None:
        try:
            target_id = int(user_id)
        except (TypeError, ValueError):
            target_id = None
        if target_id is not None and target_id < 1:
            target_id = None

    visible_ids: set[int] = set()
    if target_id is not None:
        try:
            subject = User.objects.select_related(
                'profile', 'profile__custom_role'
            ).get(pk=target_id)
        except User.DoesNotExist:
            return []
        if not may_view_person_leave(user, subject):
            return []
        qs = LeaveRequest.objects.filter(user_id=target_id)
        if status_filter:
            qs = qs.filter(status=status_filter)
        return list(
            qs.select_related('user', 'decided_by')
            .order_by('-day', '-id')[:LIST_MAX]
        )

    # Admin / Super Admin: full shop leave board (pending included).
    if is_leave_overseer(user):
        qs = LeaveRequest.objects.all()
        if status_filter:
            qs = qs.filter(status=status_filter)
        return list(
            qs.select_related('user', 'decided_by')
            .order_by('status', '-day')[:LIST_MAX]
        )

    own = LeaveRequest.objects.filter(user=user)
    if status_filter:
        own = own.filter(status=status_filter)
    visible_ids.update(own.values_list('id', flat=True)[:LIST_MAX])

    pending = LeaveRequest.objects.filter(
        status=LeaveRequest.STATUS_PENDING
    ).exclude(user=user)
    for row in pending.select_related(
        'user', 'user__profile', 'user__profile__custom_role'
    )[:LIST_MAX]:
        if may_decide(user, row):
            visible_ids.add(row.id)

    # Approvers: full history for people they supervise (not only pending).
    if is_manager(user) or is_director(user) or getattr(user, 'is_superuser', False):
        history = LeaveRequest.objects.exclude(user=user).exclude(
            status=LeaveRequest.STATUS_PENDING
        )
        if status_filter:
            history = history.filter(status=status_filter)
        for row in history.select_related(
            'user', 'user__profile', 'user__profile__custom_role'
        )[:LIST_MAX]:
            if may_view_person_leave(user, row.user):
                visible_ids.add(row.id)

    qs = LeaveRequest.objects.filter(id__in=visible_ids)
    if status_filter:
        qs = qs.filter(status=status_filter)
    return list(
        qs.select_related('user', 'decided_by')
        .order_by('status', '-day')[:LIST_MAX]
    )


def file_leave(user, *, kind: str, day, note: str = '') -> LeaveRequest:
    """
    Ask for one day off or one sick day.

    Args:
        user: The employee. They become the requester.
        kind: ``leave`` or ``sick``.
        day: datetime.date. Leave is today through 90 days. Sick is
            2 days back through 30 days ahead.
        note: Optional reason, 0–1000 characters.

    Returns:
        LeaveRequest: Status ``pending``.

    Raises:
        ValidationError: Bad kind, day, note, or that day is already
            pending or approved.

    Side effects:
        Writes one row. Texts the people who can decide.
    """
    if kind not in (LeaveRequest.KIND_LEAVE, LeaveRequest.KIND_SICK):
        raise ValidationError({'kind': 'Choose a day off or a sick day.'})
    text = (note or '').strip()
    if len(text) > NOTE_MAX:
        raise ValidationError({'note': f'Keep the note to {NOTE_MAX} characters.'})
    _check_day(kind, day)
    if kind == LeaveRequest.KIND_LEAVE:
        _require_leave_allowance(user, day)
    if LeaveRequest.objects.filter(
        user=user,
        day=day,
        status__in=(LeaveRequest.STATUS_PENDING, LeaveRequest.STATUS_APPROVED),
    ).exists():
        raise ValidationError({'day': 'That day is already requested or approved.'})
    leave = LeaveRequest.objects.create(
        user=user,
        kind=kind,
        day=day,
        note=text,
        status=LeaveRequest.STATUS_PENDING,
    )
    _notify_request(leave)
    return leave


def decide_leave(actor, leave: LeaveRequest, *, decision: str, note: str = '') -> LeaveRequest:
    """
    Approve or reject a pending day.

    Args:
        actor: Manager or director. Not the requester.
        leave: Pending request.
        decision: ``approved`` or ``rejected``.
        note: Reason to staff, 0–1000 characters. Required (non-blank) when
            declining; optional when approving.

    Returns:
        LeaveRequest: Updated row.

    Raises:
        PermissionDenied: This person cannot decide this request.
        ValidationError: It is not pending, the decision is unknown, or a
            decline was sent without a note.

    Side effects:
        Writes the decision. Texts the employee and the directors.
    """
    if decision not in (LeaveRequest.STATUS_APPROVED, LeaveRequest.STATUS_REJECTED):
        raise ValidationError({'decision': 'Choose approved or rejected.'})
    text = (note or '').strip()
    if len(text) > NOTE_MAX:
        raise ValidationError({'note': f'Keep the note to {NOTE_MAX} characters.'})
    if decision == LeaveRequest.STATUS_REJECTED and not text:
        raise ValidationError({'note': 'Add a note to staff when you decline.'})
    if leave.status != LeaveRequest.STATUS_PENDING:
        raise ValidationError({'status': 'This request is already decided.'})
    if not may_decide(actor, leave):
        raise PermissionDenied('You cannot decide this request.')
    leave.status = decision
    leave.decision_note = text
    leave.decided_by = actor
    leave.decided_at = timezone.now()
    leave.save(update_fields=['status', 'decision_note', 'decided_by', 'decided_at'])
    _notify_decision(leave)
    return leave


def update_leave_decision_note(actor, leave: LeaveRequest, *, note: str = '') -> LeaveRequest:
    """
    Change the manager note on a day that is already decided.

    The approve or decline itself stays. Staff still see the updated note.
    A declined day still needs a non-blank note. This does not send SMS.

    Args:
        actor: Manager or director who may decide this request. Not the
            requester.
        leave: Approved or rejected request.
        note: Replacement note, 0–1000 characters. Required (non-blank)
            when the day was declined.

    Returns:
        LeaveRequest: Updated row. ``status``, ``decided_by``, and
        ``decided_at`` are unchanged.

    Raises:
        PermissionDenied: This person cannot decide this request.
        ValidationError: The day is still pending, the note is too long,
            or a declined day was given a blank note.

    Side effects:
        Writes ``decision_note`` only.
    """
    text = (note or '').strip()
    if len(text) > NOTE_MAX:
        raise ValidationError({'note': f'Keep the note to {NOTE_MAX} characters.'})
    if leave.status == LeaveRequest.STATUS_PENDING:
        raise ValidationError({'status': 'Decide this request before editing the note.'})
    if leave.status not in (LeaveRequest.STATUS_APPROVED, LeaveRequest.STATUS_REJECTED):
        raise ValidationError({'status': 'This request cannot take a manager note.'})
    if leave.status == LeaveRequest.STATUS_REJECTED and not text:
        raise ValidationError({'note': 'Add a note to staff when you decline.'})
    if not may_decide(actor, leave):
        raise PermissionDenied('You cannot edit this note.')
    leave.decision_note = text
    leave.save(update_fields=['decision_note'])
    return leave


def _directors(except_user=None):
    """
    Active directors and super admins, at most 30.

    Args:
        except_user: User to skip, or None.

    Returns:
        list[User]. No writes.
    """
    qs = User.objects.filter(is_active=True).filter(
        Q(is_superuser=True)
        | Q(profile__role='director')
        | Q(profile__custom_role__name=ROLE_DIRECTOR)
    ).distinct()
    if except_user is not None:
        qs = qs.exclude(pk=except_user.pk)
    return list(qs.select_related('profile')[:SMS_MAX])


def _managers(except_user=None):
    """
    Active managers who are not directors, at most 30.

    Args:
        except_user: User to skip, or None.

    Returns:
        list[User]. No writes.
    """
    qs = User.objects.filter(is_active=True).filter(
        Q(profile__role='manager') | Q(profile__custom_role__name=ROLE_MANAGER)
    ).exclude(is_superuser=True).exclude(profile__role='director').exclude(
        profile__custom_role__name=ROLE_DIRECTOR
    ).distinct()
    if except_user is not None:
        qs = qs.exclude(pk=except_user.pk)
    return list(qs.select_related('profile')[:SMS_MAX])


def _phone(user) -> str:
    """
    Profile phone, or a blank string.

    Args:
        user: Django user.

    Returns:
        str of 0–20 characters. No writes.
    """
    profile = _profile(user)
    if profile is None:
        return ''
    return (profile.phone_number or '').strip()[:20]


def _send(users, body: str, created_by) -> None:
    """
    Queue one SMS per person who has a phone.

    Args:
        users: Iterable of users. At most 30 are used.
        body: Message, 1–320 characters. Must not contain a phone number
            supplied by this function.
        created_by: Stored on the outbox row.

    Returns:
        None. A missing phone or a send failure does not raise.
    """
    from messaging.customer_notify import dispatch_outbox
    from messaging.models import MessageOutbox

    seen = set()
    text = (body or '').strip()[:320]
    if not text:
        return
    for user in list(users)[:SMS_MAX]:
        phone = _phone(user)
        if not phone or phone in seen:
            continue
        seen.add(phone)
        msg = MessageOutbox.objects.create(
            to_phone=phone,
            body=text,
            template_key='leave_decision',
            created_by=created_by,
        )

        def _later(row=msg):
            try:
                dispatch_outbox(row)
            except Exception:
                logger.exception('Leave SMS failed for outbox %s', row.pk)

        transaction.on_commit(_later)


def _kind_label(kind: str) -> str:
    """
    Human words for a kind code.

    Args:
        kind: ``leave`` or ``sick``.

    Returns:
        str. No writes.
    """
    if kind == LeaveRequest.KIND_SICK:
        return 'sick day'
    return 'day off'


def _notify_request(leave: LeaveRequest) -> None:
    """
    Tell the people who can decide that a day is waiting.

    Args:
        leave: New pending request.

    Returns:
        None. Texts managers, or directors when the requester is a manager.
    """
    people = _directors(leave.user) if is_manager(leave.user) or is_director(leave.user) else _managers(leave.user)
    if not people and (is_manager(leave.user) or not is_director(leave.user)):
        people = _directors(leave.user)
    day = leave.day.strftime('%d %b %Y')
    _send(
        people,
        f'{_name(leave.user)} asked for a {_kind_label(leave.kind)} on {day}. Open Leave in the shop.',
        leave.user,
    )


def _notify_decision(leave: LeaveRequest) -> None:
    """
    Tell the employee and the directors what was decided.

    Args:
        leave: Approved or rejected request.

    Returns:
        None.
    """
    day = leave.day.strftime('%d %b %Y')
    word = 'approved' if leave.status == LeaveRequest.STATUS_APPROVED else 'rejected'
    label = _kind_label(leave.kind)
    _send(
        [leave.user],
        f'Your {label} on {day} was {word}.',
        leave.decided_by,
    )
    _send(
        _directors(),
        f'{_name(leave.user)}\'s {label} on {day} was {word} by {_name(leave.decided_by)}.',
        leave.decided_by,
    )


def _clamp_days(raw) -> int:
    """
    Keep a day-off allowance inside 0–31.

    Args:
        raw: A whole number.

    Returns:
        int: 0–31.

    Raises:
        ValidationError: Not a whole number, or outside 0–31.
    """
    try:
        days = int(raw)
    except (TypeError, ValueError):
        raise ValidationError({'monthly_leave_days': 'Enter a whole number from 0 to 31.'})
    if days < 0 or days > LEAVE_DAY_MAX:
        raise ValidationError({'monthly_leave_days': 'Enter a whole number from 0 to 31.'})
    return days


def leave_limit(user) -> tuple:
    """
    How many day-off requests this person may have in one month.

    Args:
        user: The employee.

    Returns:
        tuple: ``(days, custom)``. ``days`` is 0–31. ``custom`` is True when
        this person has their own number. No writes.
    """
    from accounts.models import UserProfile

    row = UserProfile.objects.filter(user_id=getattr(user, 'pk', None)).values('monthly_leave_days').first()
    custom = None if row is None else row['monthly_leave_days']
    if custom is not None:
        return max(0, min(LEAVE_DAY_MAX, int(custom))), True
    from employees.module_settings import employees_monthly_leave_days

    return employees_monthly_leave_days(), False


def leave_used(user, day) -> int:
    """
    Day-off requests already pending or approved in that month.

    Args:
        user: The employee.
        day: Any date in the month being counted.

    Returns:
        int: 0–31. Sick days and rejected days are not counted. No writes.
    """
    return LeaveRequest.objects.filter(
        user=user,
        kind=LeaveRequest.KIND_LEAVE,
        status__in=(LeaveRequest.STATUS_PENDING, LeaveRequest.STATUS_APPROVED),
        day__year=day.year,
        day__month=day.month,
    ).count()


def allowance_payload(user, day) -> dict:
    """
    This person's day-off allowance for the month of ``day``.

    Args:
        user: The employee.
        day: datetime.date inside the month.

    Returns:
        dict: ``limit`` 0–31, ``used``, ``remaining``, ``custom``, and
        ``month`` as ``YYYY-MM``. No phone. No writes.
    """
    limit, custom = leave_limit(user)
    used = leave_used(user, day)
    return {
        'limit': limit,
        'used': used,
        'remaining': max(0, limit - used),
        'custom': custom,
        'month': f'{day.year:04d}-{day.month:02d}',
    }


def _require_leave_allowance(user, day) -> None:
    """
    Refuse a day off that would pass the monthly number.

    Args:
        user: The employee.
        day: The requested day.

    Returns:
        None.

    Raises:
        ValidationError: Pending and approved days in that month already
        reach the allowance.
    """
    limit, _custom = leave_limit(user)
    used = leave_used(user, day)
    if used >= limit:
        raise ValidationError({
            'day': (
                f'{day.strftime("%B")} allows {limit} day off. '
                f'{used} already requested or approved.'
            ),
        })


def user_may_configure_leave(user) -> bool:
    """
    True when this person may change leave settings (shop / per-person days).

    Args:
        user: Signed-in user.

    Returns:
        bool. Admin / Super Admin only (``user_has_admin_checker_override``).
        ``leave_approve`` alone is not enough — that is for deciding requests.
        No writes.
    """
    from approvals.permissions import user_has_admin_checker_override

    return user_has_admin_checker_override(user)


def allowance_people() -> list:
    """
    Active people and the day-off number that applies to each.

    Returns:
        list[dict]: At most 200 rows with ``id``, ``name``, ``monthly_leave_days``
        (null when they use the shop number), and ``effective`` 0–31.
        No phone numbers. No writes.
    """
    rows = []
    people = (
        User.objects.filter(is_active=True, profile__isnull=False)
        .select_related('profile')
        .order_by('first_name', 'username')[:PEOPLE_MAX]
    )
    for person in people:
        limit, custom = leave_limit(person)
        rows.append({
            'id': person.id,
            'name': _name(person),
            'monthly_leave_days': person.profile.monthly_leave_days if custom else None,
            'effective': limit,
        })
    return rows


def set_shop_leave_days(actor, days: int) -> int:
    """
    Set the day-off number for everyone who does not have their own.

    Args:
        actor: Manager or director. Stored as the setting editor.
        days: 0–31.

    Returns:
        int: The saved number.

    Raises:
        ValidationError: Outside 0–31.

    Side effects:
        Writes the employees.monthly_leave_days setting.
    """
    from settings.settings_service import SettingsService

    value = _clamp_days(days)
    SettingsService.set('employees', 'monthly_leave_days', value, user=actor)
    return value


def set_person_leave_days(actor, user_id, days) -> dict:
    """
    Set or clear one person's day-off number.

    Args:
        actor: Unused except to keep the call explicit. Permission is
            checked by the view.
        user_id: Active user id.
        days: 0–31, or None to use the shop number again.

    Returns:
        dict: That person's allowance row. No phone.

    Raises:
        ValidationError: Unknown person, or a number outside 0–31.

    Side effects:
        Writes ``UserProfile.monthly_leave_days``.
    """
    del actor
    try:
        person = User.objects.select_related('profile').get(pk=int(user_id), is_active=True)
    except (User.DoesNotExist, TypeError, ValueError):
        raise ValidationError({'user_id': 'Choose a person from the list.'})
    profile = _profile(person)
    if profile is None:
        raise ValidationError({'user_id': 'Choose a person from the list.'})
    if days is None or days == '':
        profile.monthly_leave_days = None
    else:
        profile.monthly_leave_days = _clamp_days(days)
    profile.save(update_fields=['monthly_leave_days'])
    limit, custom = leave_limit(person)
    return {
        'id': person.id,
        'name': _name(person),
        'monthly_leave_days': profile.monthly_leave_days if custom else None,
        'effective': limit,
    }


def row_payload(leave: LeaveRequest, viewer) -> dict:
    """
    One request for the API.

    Args:
        leave: Saved request.
        viewer: Signed-in user. Used for ``can_decide`` and ``can_edit_note``.

    Returns:
        dict. Includes requester/manager notes, decision metadata,
        ``can_decide``, and ``can_edit_note``. No phone numbers. No writes.
    """
    return {
        'id': leave.id,
        'user_id': leave.user_id,
        'kind': leave.kind,
        'day': leave.day.isoformat(),
        'note': leave.note or '',
        'status': leave.status,
        'requester_name': _name(leave.user),
        'decision_note': leave.decision_note or '',
        'decided_by_name': _name(leave.decided_by) if leave.decided_by_id else '',
        'decided_at': leave.decided_at.isoformat() if leave.decided_at else '',
        'can_decide': leave.status == LeaveRequest.STATUS_PENDING and may_decide(viewer, leave),
        'can_edit_note': (
            leave.status in (LeaveRequest.STATUS_APPROVED, LeaveRequest.STATUS_REJECTED)
            and may_decide(viewer, leave)
        ),
    }


def team_coverage_payload(viewer, *, week_start: date | None = None) -> dict:
    """
    Monday–Sunday coverage grid for people the viewer may supervise.

    Args:
        viewer: Manager, director, Admin / Super Admin, or superuser.
            Others get an empty staff list.
        week_start: Any date in the week; normalized to Monday. Defaults to
            the Monday of ``nairobi``-local today via ``timezone.localdate``.

    Returns:
        dict: ``week_start``, ``week_end``, ``days`` (7 ISO dates), ``staff``
        (0–100 rows). Each staff row has ``user_id``, ``name``, ``role``, and
        ``cells`` keyed by ISO date with ``status``
        (``working`` / ``asked`` / ``leave`` / ``rest``) plus optional leave id.
        Pending counts as off (``asked``). No phone numbers. No writes.
    """
    today = timezone.localdate()
    anchor = week_start or today
    monday = anchor - timedelta(days=anchor.weekday())
    sunday = monday + timedelta(days=6)
    day_list = [monday + timedelta(days=i) for i in range(7)]
    day_keys = [d.isoformat() for d in day_list]

    if not (
        is_manager(viewer)
        or is_director(viewer)
        or is_leave_overseer(viewer)
        or getattr(viewer, 'is_superuser', False)
    ):
        return {
            'week_start': monday.isoformat(),
            'week_end': sunday.isoformat(),
            'days': day_keys,
            'staff': [],
        }

    people = []
    for person in User.objects.filter(is_active=True).select_related(
        'profile', 'profile__custom_role'
    ).order_by('first_name', 'last_name', 'username')[:PEOPLE_MAX]:
        if not may_view_person_leave(viewer, person) and person.id != viewer.id:
            continue
        people.append(person)

    leaves = list(
        LeaveRequest.objects.filter(
            user_id__in=[p.id for p in people],
            day__gte=monday,
            day__lte=sunday,
            status__in=(
                LeaveRequest.STATUS_PENDING,
                LeaveRequest.STATUS_APPROVED,
            ),
        ).select_related('user')
    )
    by_user_day: dict[tuple[int, str], LeaveRequest] = {}
    for row in leaves:
        by_user_day[(row.user_id, row.day.isoformat())] = row

    staff = []
    for person in people:
        role = ''
        profile = getattr(person, 'profile', None)
        if profile is not None:
            custom = getattr(profile, 'custom_role', None)
            role = (getattr(custom, 'name', '') or getattr(profile, 'role', '') or '')[:80]
        cells = {}
        for key in day_keys:
            d = datetime.strptime(key, '%Y-%m-%d').date()
            hit = by_user_day.get((person.id, key))
            if hit is not None:
                cells[key] = {
                    'status': (
                        'asked'
                        if hit.status == LeaveRequest.STATUS_PENDING
                        else 'leave'
                    ),
                    'leave_id': hit.id,
                    'kind': hit.kind,
                }
            elif d.weekday() >= 5:
                cells[key] = {'status': 'rest', 'leave_id': None, 'kind': ''}
            else:
                cells[key] = {'status': 'working', 'leave_id': None, 'kind': ''}
        staff.append({
            'user_id': person.id,
            'name': _name(person),
            'role': role,
            'cells': cells,
        })

    return {
        'week_start': monday.isoformat(),
        'week_end': sunday.isoformat(),
        'days': day_keys,
        'staff': staff,
    }
