"""
HTTP API for one-day leave and sick days.

Signed-in staff with ``employees.leave_request`` may ask. A manager or
director with ``employees.leave_approve`` may decide the requests they
are allowed to see, and may later edit the manager note on a decided day.
The employees.leave_requests feature must be on.
"""

from datetime import datetime

from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsAdminOrSuperAdmin, RequirePerm
from employees.leave import (
    NOTE_MAX,
    allowance_payload,
    allowance_people,
    decide_leave,
    file_leave,
    update_leave_decision_note,
    leave_rows,
    row_payload,
    set_person_leave_days,
    set_shop_leave_days,
    team_coverage_payload,
    user_may_configure_leave,
)
from employees.models import LeaveRequest
from employees.module_settings import employees_monthly_leave_days
from settings.feature_permissions import RequireModuleFeature


class _LeaveFeature(RequireModuleFeature):
    """Gate leave on the employees.leave_requests package toggle."""

    def __init__(self):
        """
        Bind this permission to the leave feature.

        Returns:
            None.
        """
        super().__init__('employees', 'leave_requests')


class LeaveRequestListView(APIView):
    """List the signed-in person's leave and file a new day."""

    permission_classes = [IsAuthenticated, _LeaveFeature, RequirePerm('employees', 'leave_request')]

    def get(self, request):
        """
        Return up to 100 requests this person may see.

        Args:
            request: Authenticated request. Optional query params:
                ``day`` (YYYY-MM-DD) for the allowance month,
                ``user_id`` (positive int) to filter one person,
                ``status`` (``pending`` / ``approved`` / ``rejected``).

        Returns:
            Response: ``{"results": [...], "allowance": {...},
            "can_configure": bool}``. No phone numbers.
        """
        raw_day = str(request.query_params.get('day') or '').strip()[:10]
        try:
            day = datetime.strptime(raw_day, '%Y-%m-%d').date() if raw_day else timezone.localdate()
        except ValueError:
            day = timezone.localdate()

        raw_user = request.query_params.get('user_id')
        user_id = None
        if raw_user not in (None, ''):
            try:
                user_id = int(raw_user)
            except (TypeError, ValueError):
                user_id = None

        status = str(request.query_params.get('status') or '').strip()[:12]
        rows = [
            row_payload(row, request.user)
            for row in leave_rows(request.user, user_id=user_id, status=status or None)
        ]
        return Response({
            'results': rows,
            'allowance': allowance_payload(request.user, day),
            'can_configure': user_may_configure_leave(request.user),
        })

    def post(self, request):
        """
        File one day off or one sick day.

        Args:
            request: JSON ``kind`` (``leave`` or ``sick``), ``day``
                (``YYYY-MM-DD``), and optional ``note`` of 0–1000 characters.

        Returns:
            Response 201 with the pending row.

        Raises:
            ValidationError: The day, kind, or note is not allowed.
        """
        kind = str(request.data.get('kind') or '').strip()[:8]
        raw_day = str(request.data.get('day') or '').strip()[:10]
        try:
            day = datetime.strptime(raw_day, '%Y-%m-%d').date()
        except ValueError:
            raise ValidationError({'day': 'Use a date like 2026-11-20.'})
        leave = file_leave(
            request.user,
            kind=kind,
            day=day,
            note=str(request.data.get('note') or '')[: NOTE_MAX + 1],
        )
        return Response(row_payload(leave, request.user), status=201)


class LeaveDecisionView(APIView):
    """Approve or reject one pending request."""

    permission_classes = [IsAuthenticated, _LeaveFeature, RequirePerm('employees', 'leave_approve')]

    def post(self, request, pk):
        """
        Decide one request.

        Args:
            request: JSON ``decision`` (``approved`` or ``rejected``) and
                optional ``note`` of 0–1000 characters. A note is required
                when declining.
            pk: Leave request id, a positive integer.

        Returns:
            Response 200 with the updated row.

        Raises:
            ValidationError: Unknown id, missing decline note, or already decided.
            PermissionDenied: This person cannot decide this employee.
        """
        try:
            leave = LeaveRequest.objects.select_related('user', 'user__profile').get(pk=pk)
        except (LeaveRequest.DoesNotExist, ValueError, TypeError):
            raise ValidationError({'id': 'That request was not found.'})
        try:
            updated = decide_leave(
                request.user,
                leave,
                decision=str(request.data.get('decision') or '').strip()[:12],
                note=str(request.data.get('note') or '')[: NOTE_MAX + 1],
            )
        except PermissionDenied:
            raise
        return Response(row_payload(updated, request.user))


class LeaveDecisionNoteView(APIView):
    """Edit the manager note after a day is approved or declined."""

    permission_classes = [IsAuthenticated, _LeaveFeature, RequirePerm('employees', 'leave_approve')]

    def patch(self, request, pk):
        """
        Replace the manager note on a decided request.

        Args:
            request: JSON ``note`` of 0–1000 characters. A declined day
                still needs a non-blank note.
            pk: Leave request id, a positive integer.

        Returns:
            Response 200 with the updated row. Status is unchanged.

        Raises:
            ValidationError: Unknown id, pending day, blank decline note,
                or a note longer than 1000 characters.
            PermissionDenied: This person cannot decide this employee.
        """
        try:
            leave = LeaveRequest.objects.select_related('user', 'user__profile').get(pk=pk)
        except (LeaveRequest.DoesNotExist, ValueError, TypeError):
            raise ValidationError({'id': 'That request was not found.'})
        updated = update_leave_decision_note(
            request.user,
            leave,
            note=str(request.data.get('note') or '')[: NOTE_MAX + 1],
        )
        return Response(row_payload(updated, request.user))


class LeaveCoverageView(APIView):
    """Monday–Sunday team coverage for managers and directors."""

    permission_classes = [IsAuthenticated, _LeaveFeature, RequirePerm('employees', 'leave_approve')]

    def get(self, request):
        """
        Return a week coverage grid.

        Args:
            request: Authenticated approver. Optional ``week_start``
                (YYYY-MM-DD); any day in the week is normalized to Monday.

        Returns:
            Response: ``week_start``, ``week_end``, ``days``, ``staff``.
            No phone numbers.
        """
        raw = str(request.query_params.get('week_start') or '').strip()[:10]
        week_start = None
        if raw:
            try:
                week_start = datetime.strptime(raw, '%Y-%m-%d').date()
            except ValueError:
                week_start = None
        return Response(team_coverage_payload(request.user, week_start=week_start))


class LeaveAllowanceView(APIView):
    """Read and change the monthly day-off number (Admin / Super Admin only)."""

    permission_classes = [IsAuthenticated, _LeaveFeature, IsAdminOrSuperAdmin]

    def get(self, request):
        """
        Return the shop number and up to 200 people.

        Args:
            request: Authenticated Admin or Super Admin.

        Returns:
            Response: ``shop_days`` 0–31 and ``people``. No phone numbers.
        """
        if not user_may_configure_leave(request.user):
            raise PermissionDenied('Only an Admin or Super Admin can open leave settings.')
        return Response({
            'shop_days': employees_monthly_leave_days(),
            'people': allowance_people(),
        })

    def patch(self, request):
        """
        Change the shop number, or one person's number.

        Args:
            request: JSON ``monthly_leave_days`` 0–31. Include ``user_id``
                to change one person. Send ``monthly_leave_days`` as null
                with ``user_id`` to use the shop number again.

        Returns:
            Response 200 with the saved shop number or the person's row.

        Raises:
            PermissionDenied: Caller is not Admin / Super Admin.
            ValidationError: The number is outside 0–31 or the person is unknown.
        """
        if not user_may_configure_leave(request.user):
            raise PermissionDenied('Only an Admin or Super Admin can change leave settings.')
        if request.data.get('user_id') not in (None, ''):
            row = set_person_leave_days(
                request.user,
                request.data.get('user_id'),
                request.data.get('monthly_leave_days', None),
            )
            return Response(row)
        saved = set_shop_leave_days(request.user, request.data.get('monthly_leave_days'))
        return Response({'shop_days': saved})
