from rest_framework import viewsets, status, filters, permissions
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated
from rest_framework.parsers import JSONParser, FormParser, MultiPartParser
from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework.exceptions import ValidationError
from django.db.models import Sum, Count, Q
from django.utils import timezone
from datetime import datetime, timedelta
from .models import ExpenseCategory, Expense
from .serializers import (
    ExpenseCategorySerializer, ExpenseSerializer, ExpenseListSerializer
)
from .services import ExpenseCategoryService, ExpenseService
from utils.list_ordering import NameSavedOrderingFilter
from accounts.permissions import RequireModuleEnabled, RequirePerm, RequirePermPerAction, IsSuperAdmin
from expenses.claims import decide_claim as decide_expense_claim, file_claim
from settings.feature_permissions import RequireModuleFeature
from utils.audit_events import log_approval_event
from utils.audit_helpers import audited_perform_create, audited_perform_update
from approvals.financial_workflow import finalize_financial_create, prepare_financial_update
from utils.audit_mixin import AuditedModelViewSetMixin
from settings.utils import get_current_branch, get_current_tenant, is_branch_support_enabled
import logging

logger = logging.getLogger(__name__)


class _ExpenseClaimFeature(RequireModuleFeature):
    """Gate employee claims on the expenses.employee_claims package toggle."""

    def __init__(self):
        """
        Bind this permission to employee expense claims.

        Returns:
            None.
        """
        super().__init__('expenses', 'employee_claims')
        self.message = 'Employee expense claims are turned off.'


def _user_has_expenses_perm(user, action: str) -> bool:
    if not user or not user.is_authenticated:
        return False
    if user.is_superuser:
        return True
    profile = getattr(user, 'profile', None)
    return bool(profile and profile.has_permission('expenses', action))


_FULL_EXPENSE_ROLES = frozenset({'Super Admin', 'Admin', 'Administrator'})


def expense_list_scope(user) -> str:
    """
    Decide which expense rows this person may list.

    Args:
        user: Authenticated user, or None. A missing profile is treated as
            someone who sees only rows they raised.

    Returns:
        str: ``all`` for an admin or super admin (the whole book, including
        other people's shop expenses). ``claims`` for a manager, or anyone
        who may decide claims (rows they raised, plus every employee claim).
        ``own`` for everyone else (only rows they raised). Exactly one of
        those three words. No writes.

    Raises:
        None.
    """
    if user is None or not getattr(user, 'is_authenticated', False):
        return 'own'
    if getattr(user, 'is_superuser', False):
        return 'all'
    profile = getattr(user, 'profile', None)
    if profile is None:
        return 'own'
    legacy = (getattr(profile, 'role', '') or '').strip()
    if legacy in ('admin', 'super_admin'):
        return 'all'
    custom = getattr(profile, 'custom_role', None)
    name = (getattr(custom, 'name', '') or '').strip() if custom is not None else ''
    if name in _FULL_EXPENSE_ROLES:
        return 'all'
    if legacy == 'manager' or name == 'Manager':
        return 'claims'
    if _user_has_expenses_perm(user, 'claim_approve'):
        return 'claims'
    return 'own'


class CanReadExpenses(permissions.BasePermission):
    """
    Open the expenses list.

    ``expenses.view`` or ``expenses.claim`` may open the list. The queryset
    then limits it: an admin sees the shop book, a manager sees their own
    rows plus employee claims, and everyone else sees only rows they raised.
    """

    message = 'You do not have permission to view expenses.'

    def has_permission(self, request, view):
        """
        Allow a viewer or someone who can file a claim.

        Args:
            request: Authenticated request.
            view: Expense viewset.

        Returns:
            bool. No writes.
        """
        return _user_has_expenses_perm(request.user, 'view') or _user_has_expenses_perm(
            request.user, 'claim'
        )


class CanUpdateExpense(permissions.BasePermission):
    """
    expenses.update — edit any non-voided expense (admin default, grantable).

    Creators with expenses.create may still edit their own pending/rejected rows.
    An employee with expenses.claim may edit their own pending or rejected claim.
    """

    message = 'You do not have permission to edit this expense.'

    def has_permission(self, request, view):
        if _user_has_expenses_perm(request.user, 'update'):
            return True
        if _user_has_expenses_perm(request.user, 'create'):
            return True
        return _user_has_expenses_perm(request.user, 'claim')

    def has_object_permission(self, request, view, obj):
        if _user_has_expenses_perm(request.user, 'update'):
            return getattr(obj, 'status', None) != 'voided'
        if getattr(obj, 'status', None) not in ('pending', 'rejected'):
            return False
        if obj.created_by_id != getattr(request.user, 'id', None):
            return False
        if _user_has_expenses_perm(request.user, 'create'):
            return True
        return bool(getattr(obj, 'is_claim', False)) and _user_has_expenses_perm(
            request.user, 'claim'
        )


EXPENSE_CATEGORY_PERMS = RequirePermPerAction('expenses', {
    'list': 'view',
    'retrieve': 'view',
    'create': 'create',
    # Category maintenance uses create; expense row edits use expenses.update.
    'update': 'create',
    'partial_update': 'create',
    'destroy': 'delete',
})

EXPENSES_PERMS = RequirePermPerAction('expenses', {
    'list': 'view',
    'retrieve': 'view',
    'create': 'create',
    'destroy': 'delete',
    'void': 'delete',
    'statistics': 'view',
    'approve': 'approve',
    'reject': 'approve',
    'redo': 'approve',
    # update / partial_update / resubmit use CanUpdateExpense via get_permissions
})


class ExpenseCategoryViewSet(AuditedModelViewSetMixin, viewsets.ModelViewSet):
    queryset = ExpenseCategory.objects.all()
    serializer_class = ExpenseCategorySerializer
    permission_classes = [IsAuthenticated, EXPENSE_CATEGORY_PERMS]
    audit_module = 'expense_categories'
    filter_backends = [filters.SearchFilter, NameSavedOrderingFilter]
    search_fields = ['name', 'description']
    ordering_fields = ['name', 'created_at']
    ordering = ['name']
    
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.category_service = ExpenseCategoryService()

    def get_permissions(self):
        """Only super admins may hard-delete expense categories."""
        if self.action == 'destroy':
            return [IsAuthenticated(), IsSuperAdmin()]
        return super().get_permissions()

    def get_queryset(self):
        """Get queryset using service layer"""
        filters = {}
        if 'is_active' in self.request.query_params:
            filters['is_active'] = self.request.query_params.get('is_active')
        if 'search' in self.request.query_params:
            filters['search'] = self.request.query_params.get('search')
        return self.category_service.build_queryset(filters)

    def create(self, request, *args, **kwargs):
        """
        Create category, or reuse an existing name (reactivate if inactive).
        Avoids 400 duplicate errors when the UI tries to re-add a seeded category.
        """
        name = (request.data.get('name') or '').strip()
        if name:
            existing = ExpenseCategory.objects.filter(name__iexact=name).first()
            if existing:
                changed = False
                if not existing.is_active:
                    existing.is_active = True
                    changed = True
                description = request.data.get('description')
                if description is not None and description != existing.description:
                    existing.description = description
                    changed = True
                if changed:
                    existing.save()
                serializer = self.get_serializer(existing)
                return Response(serializer.data, status=status.HTTP_200_OK)
        return super().create(request, *args, **kwargs)

    def destroy(self, request, *args, **kwargs):
        category = self.get_object()
        try:
            self.category_service.delete_unused_category(category)
        except DjangoValidationError as e:
            messages = getattr(e, 'messages', None) or [str(e)]
            return Response({'error': messages[0]}, status=status.HTTP_400_BAD_REQUEST)
        return Response(status=status.HTTP_204_NO_CONTENT)


class ExpenseViewSet(AuditedModelViewSetMixin, viewsets.ModelViewSet):
    queryset = Expense.objects.all().select_related('category', 'created_by', 'approved_by')
    serializer_class = ExpenseSerializer
    permission_classes = [IsAuthenticated, EXPENSES_PERMS]
    parser_classes = [JSONParser, MultiPartParser, FormParser]
    audit_module = 'expenses'
    filter_backends = [filters.SearchFilter, NameSavedOrderingFilter]
    search_fields = ['expense_number', 'description', 'vendor', 'receipt_number']
    ordering_fields = ['expense_date', 'amount', 'created_at']
    ordering = ['-expense_date', '-created_at']
    
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.expense_service = ExpenseService()

    def get_permissions(self):
        """
        Choose the permission class for this action.

        Returns:
            list: List and retrieve allow view or claim. Filing a claim
            needs ``expenses.claim``. Deciding one needs
            ``expenses.claim_approve``. Both claim actions need the
            expenses module and the employee_claims feature.
        """
        action = getattr(self, 'action', None)
        if action in ('list', 'retrieve'):
            return [IsAuthenticated(), CanReadExpenses()]
        if action == 'claim':
            return [
                IsAuthenticated(),
                RequireModuleEnabled('expenses')(),
                _ExpenseClaimFeature(),
                RequirePerm('expenses', 'claim')(),
            ]
        if action == 'decide_claim':
            return [
                IsAuthenticated(),
                RequireModuleEnabled('expenses')(),
                _ExpenseClaimFeature(),
                RequirePerm('expenses', 'claim_approve')(),
            ]
        if action in ('update', 'partial_update', 'resubmit'):
            return [
                IsAuthenticated(),
                RequireModuleEnabled('expenses')(),
                CanUpdateExpense(),
            ]
        return super().get_permissions()

    def get_serializer_class(self):
        if getattr(self, 'action', None) == 'list':
            return ExpenseListSerializer
        return ExpenseSerializer

    def get_queryset(self):
        """
        Expenses this person may see.

        An admin or super admin sees the shop book. A manager sees rows
        they raised plus every employee claim. Everyone else sees only
        rows they raised. Filters still apply inside that set.
        """
        filters = {}
        query_params = self.request.query_params
        
        # Extract all filter parameters
        for param in [
            'branch_id',
            'show_all',
            'category',
            'status',
            'date_from',
            'date_to',
            'decided_from',
            'decided_to',
            'payment_method',
            'approved_by',
            'created_by',
            'include_in_trading_profit',
        ]:
            if param in query_params:
                filters[param] = query_params.get(param)
        
        queryset = self.expense_service.build_queryset(filters, request=self.request)
        user = self.request.user
        scope = expense_list_scope(user)
        if scope == 'all':
            return queryset
        if scope == 'claims':
            return queryset.filter(Q(created_by=user) | Q(is_claim=True))
        return queryset.filter(created_by=user)

    def perform_create(self, serializer):
        """
        Persist a new expense after maker-checker checks.

        Args:
            serializer: Validated ``ExpenseSerializer``.

        Returns:
            None. Sets ``serializer.instance`` via audited create.

        Raises:
            ValidationError: Maker-checker reason missing when required.
        """
        from approvals.financial_workflow import require_proposal_reason

        # Refuse before INSERT so a missing reason does not leave an orphan row.
        require_proposal_reason(self.request)
        branch = None
        if is_branch_support_enabled():
            branch = get_current_branch(self.request)
        instance = audited_perform_create(
            self,
            serializer,
            created_by=self.request.user,
            branch=branch,
        )
        finalize_financial_create(self.request, instance)

    def perform_update(self, serializer):
        from expenses.models import Expense
        from rest_framework.exceptions import ValidationError as DRFValidationError

        if getattr(serializer.instance, 'source', None) == Expense.SOURCE_PAYROLL:
            raise DRFValidationError(
                'Payroll salary expenses are read-only. Change the locked payroll run instead.'
            )
        allow_finalized = _user_has_expenses_perm(self.request.user, 'update')
        prepare_financial_update(
            self.request,
            serializer.instance,
            allow_finalized=allow_finalized,
        )
        audited_perform_update(self, serializer)

    @action(detail=False, methods=['post'], url_path='claims')
    def claim(self, request):
        """
        File one expense claim for the signed-in employee.

        Args:
            request: Amount, description, and optional date, category,
                payment method, notes, and receipt photo. The date is today
                back through 30 days. Amount is 0.01–99999999.99.

        Returns:
            Response 201 with the pending claim. It appears in Expenses.

        Raises:
            ValidationError: A field is outside the claim bounds.
        """
        branch = None
        if is_branch_support_enabled():
            branch = get_current_branch(request)
        try:
            expense = file_claim(
                request.user,
                request.data,
                image=request.FILES.get('image'),
                branch=branch,
            )
        except ValidationError as e:
            detail = getattr(e, 'detail', None) or str(e)
            return Response({'error': detail}, status=status.HTTP_400_BAD_REQUEST)
        from utils.audit_events import log_expense_write
        log_expense_write(request, expense, kind='filed')
        return Response(self.get_serializer(expense).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'], url_path='decide-claim')
    def decide_claim(self, request, pk=None):
        """
        Approve or return one employee claim.

        Args:
            request: ``decision`` is ``approved`` or ``rejected``. A return
                needs ``rejection_reason`` of 1–300 characters.
            pk: Expense id, a positive integer.

        Returns:
            Response 200 with the updated expense.

        Raises:
            PermissionDenied: The caller cannot decide this claim.
            ValidationError: It is not a pending claim, or the reason is missing.
        """
        from rest_framework.exceptions import PermissionDenied

        expense = self.get_object()
        try:
            decided = decide_expense_claim(
                request.user,
                expense,
                request.data.get('decision'),
                request.data.get('rejection_reason') or request.data.get('reason') or '',
            )
        except PermissionDenied as e:
            return Response({'error': str(e.detail)}, status=status.HTTP_403_FORBIDDEN)
        except ValidationError as e:
            detail = getattr(e, 'detail', None) or str(e)
            return Response({'error': detail}, status=status.HTTP_400_BAD_REQUEST)
        from utils.audit_events import log_expense_write
        log_expense_write(request, decided, kind='decided')
        return Response(self.get_serializer(decided).data)

    @action(detail=True, methods=['post'])
    def approve(self, request, pk=None):
        """Approve an expense - thin view, business logic in service"""
        expense = self.get_object()
        try:
            approved_expense = self.expense_service.approve_expense(expense, request.user)
            log_approval_event(request, approved_expense, module='expenses')
            serializer = self.get_serializer(approved_expense)
            return Response(serializer.data)
        except (ValidationError, DjangoValidationError) as e:
            detail = getattr(e, 'detail', None) or str(e)
            return Response({'error': detail}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=True, methods=['post'])
    def reject(self, request, pk=None):
        expense = self.get_object()
        from approvals.financial_workflow import require_rejection_reason

        try:
            reason = require_rejection_reason(request)
            rejected = self.expense_service.reject_expense(expense, request.user, reason)
            log_approval_event(request, rejected, module='expenses')
            return Response(self.get_serializer(rejected).data)
        except (ValidationError, DjangoValidationError) as e:
            payload = getattr(e, 'message_dict', None)
            if payload:
                return Response(payload, status=status.HTTP_400_BAD_REQUEST)
            detail = getattr(e, 'detail', None) or str(e)
            return Response({'error': detail}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=True, methods=['post'])
    def redo(self, request, pk=None):
        """
        Admin sets whether this expense must be entered again.

        Args:
            request: Body ``needs_redo`` true or false.
            pk: Expense id, 1–2^31-1.

        Returns:
            The expense row. ``needs_redo`` is the saved flag.

        Raises:
            400: ``needs_redo`` was not true or false.
        """
        expense = self.get_object()
        raw = request.data.get('needs_redo')
        if isinstance(raw, bool):
            flag = raw
        elif str(raw).strip().lower() in ('1', 'true', 'yes'):
            flag = True
        elif str(raw).strip().lower() in ('0', 'false', 'no'):
            flag = False
        else:
            return Response(
                {'error': 'Choose whether this expense needs to be redone.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        expense.needs_redo = flag
        expense.save(update_fields=['needs_redo', 'updated_at'])
        from utils.audit_events import log_expense_write
        log_expense_write(request, expense, kind='redo')
        return Response(self.get_serializer(expense).data)

    @action(detail=True, methods=['post'])
    def resubmit(self, request, pk=None):
        expense = self.get_object()
        try:
            queued = self.expense_service.resubmit_expense(expense, request.user)
            from utils.audit_events import log_expense_write
            log_expense_write(request, queued, kind='resubmitted')
            return Response(self.get_serializer(queued).data)
        except (ValidationError, DjangoValidationError) as e:
            detail = getattr(e, 'detail', None) or str(e)
            return Response({'error': detail}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=True, methods=['post'])
    def void(self, request, pk=None):
        """Void an expense and reverse posted journals."""
        expense = self.get_object()
        reason = (request.data.get('reason') or '').strip()
        try:
            voided = self.expense_service.void_expense(
                expense, reason=reason, user=request.user
            )
            from utils.audit_events import log_expense_write
            log_expense_write(request, voided, kind='voided')
        except (ValidationError, DjangoValidationError) as e:
            payload = getattr(e, 'message_dict', None)
            if payload:
                return Response(payload, status=status.HTTP_400_BAD_REQUEST)
            detail = getattr(e, 'detail', None) or str(e)
            return Response({'error': detail}, status=status.HTTP_400_BAD_REQUEST)
        return Response(self.get_serializer(voided).data)

    @action(detail=False, methods=['get'])
    def statistics(self, request):
        """
        Expense totals for the current filters (same queryset as the list).

        Query params: date_from, date_to, category, status, payment_method, search, …
        Returns total_amount / expense_count for that set, plus approved-only
        total_expenses for the same date/branch window.
        """
        qs = self.filter_queryset(self.get_queryset())
        agg = qs.aggregate(total=Sum('amount'), count=Count('id'))
        approved_total = (
            qs.filter(status__in=('approved', 'paid')).aggregate(total=Sum('amount'))['total']
            or 0
        )

        current_branch = get_current_branch(request)
        date_from = request.query_params.get('date_from') or None
        date_to = request.query_params.get('date_to') or None
        if expense_list_scope(request.user) == 'all':
            legacy = self.expense_service.get_expense_statistics(
                branch=current_branch,
                date_from=date_from,
                date_to=date_to,
            )
        else:
            # Totals stay inside the same rows the list shows.
            approved = qs.filter(status='approved')
            today = timezone.localdate()
            month_start = today.replace(day=1)
            legacy = {
                'total_expenses': float(
                    approved.aggregate(total=Sum('amount'))['total'] or 0
                ),
                'month_expenses': float(
                    approved.filter(expense_date__gte=month_start).aggregate(
                        total=Sum('amount')
                    )['total'] or 0
                ),
                'by_category': list(
                    approved.values('category__name').annotate(
                        total=Sum('amount'), count=Count('id'),
                    )
                ),
                'by_status': list(
                    qs.values('status').annotate(total=Sum('amount'), count=Count('id'))
                ),
            }

        return Response(
            {
                **legacy,
                'total_amount': float(agg['total'] or 0),
                'expense_count': int(agg['count'] or 0),
                # Posted spend in the filtered set (approved + paid)
                'posted_total': float(approved_total),
                'date_from': date_from,
                'date_to': date_to,
            }
        )
