from rest_framework import viewsets, status, serializers
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated
from django.db import transaction
from django.db.models import Q, Sum
from django.core.exceptions import ValidationError
from django.utils import timezone
from datetime import datetime, timedelta
from decimal import Decimal
from django.http import HttpResponse
from .models import Sale, SaleItem, Invoice, InvoiceItem, Payment, Customer, PaymentPlan, PaymentReminder, CustomerWalletTransaction
from .serializers import (
    SaleSerializer, SaleListSerializer, SaleCreateSerializer, SaleBackfillCreateSerializer,
    HoldingSaleSerializer, CheckoutHoldingSerializer,
    SaleRefundCreateSerializer, SaleRefundSerializer,
    InvoiceSerializer, InvoiceCreateSerializer,
    PaymentSerializer, PaymentCreateSerializer,
    CustomerSerializer, CustomerListSerializer,
    CustomerWalletTransactionSerializer,
    CorrectDebtSettlementAmountSerializer,
    TransferDebtSettlementCustomerSerializer,
    TransferSaleCustomerSerializer,
    TransferSaleStaffSerializer,
    ReceiveWalletPaymentSerializer,
)
from .refunds import SaleRefundService
from products.models import Product, ProductVariant
from products.status_rules import get_operational_product, get_operational_variant
from inventory.models import StockMovement
from settings.utils import get_current_branch, get_current_tenant, is_branch_support_enabled
from .services import SaleService, InvoiceService, PaymentService, CustomerService
from .module_settings import sales_validate_stock_before_sale
from accounts.permissions import IsAdmin, RequireAny, RequirePerm, RequirePermPerAction
from utils.audit_mixin import AuditedModelViewSetMixin
from utils.validation_errors import validation_error_message
from utils.pdf_generator import create_invoice_pdf
import logging

logger = logging.getLogger(__name__)


def _parse_backfill_request_data(request):
    """Normalize JSON or multipart backfill payloads."""
    from sales.multipart_payload import parse_json_items_field

    data = parse_json_items_field(request.data)
    for key in ('customer_id', 'served_by_id'):
        if key in data and data[key] in ('', None, 'null'):
            data[key] = None
    if 'amount_paid' in data and data['amount_paid'] not in (None, ''):
        data['amount_paid'] = data['amount_paid']
    if 'allow_partial_payment' in data:
        data['allow_partial_payment'] = str(data['allow_partial_payment']).lower() in (
            'true',
            '1',
            'yes',
        )
    if 'acknowledge_stock_warnings' in data:
        data['acknowledge_stock_warnings'] = str(
            data['acknowledge_stock_warnings']
        ).lower() in ('true', '1', 'yes')
    if 'create_invoice' in data:
        data['create_invoice'] = str(data['create_invoice']).lower() in ('true', '1', 'yes')
    if 'notify_customer' in data:
        data['notify_customer'] = str(data['notify_customer']).lower() in (
            'true',
            '1',
            'yes',
        )
    elif 'send_customer_sms' in data:
        data['notify_customer'] = str(data['send_customer_sms']).lower() in (
            'true',
            '1',
            'yes',
        )
    return data


def _queue_or_create_backfill(request, validated):
    from sales.backfill_policy import backfill_requires_approval
    from approvals.backfill_integration import queue_sale_backfill

    if backfill_requires_approval():
        pending = queue_sale_backfill(request, validated)
        from approvals.serializers import PendingChangeSerializer

        return Response(
            {'pending_change': PendingChangeSerializer(pending).data},
            status=status.HTTP_202_ACCEPTED,
        )

    result = SaleService().create_sale_from_validated_data(
        validated,
        request.user,
        request,
    )
    sale = result['sale']
    response_data = SaleSerializer(sale, context={'request': request}).data
    invoice = result.get('invoice')
    if invoice:
        response_data['invoice'] = InvoiceSerializer(invoice).data

    from utils.audit_events import log_sale_completed

    log_sale_completed(request, sale, source='backfill')
    return Response(response_data, status=status.HTTP_201_CREATED)


def _resubmit_backfill(request, pending_id: int, validated):
    from approvals.models import PendingChange
    from approvals.backfill_integration import resubmit_sale_backfill
    from approvals.serializers import PendingChangeSerializer

    change = PendingChange.objects.filter(pk=pending_id).first()
    if not change:
        raise ValidationError('Rejected submission not found.')

    change = resubmit_sale_backfill(request, change, validated)
    return Response(
        {'pending_change': PendingChangeSerializer(change).data},
        status=status.HTTP_202_ACCEPTED,
    )


# RBAC maps. Note: SaleViewSet does NOT include 'destroy' here because we
# disable DELETE on Sales at the http_method_names level for audit-trail
# integrity (refunds/voids should be modelled separately, not DB deletes).
SALES_PERMS = RequirePermPerAction('sales', {
    'list': 'view',
    'retrieve': 'view',
    'create': 'create',
    'update': 'update',
    'partial_update': 'update',
    'receipt': 'view',
    'dashboard_summary': 'view',
    'history_summary': 'view',
    'active_holding': 'view',
    'save_holding': 'create',
    'checkout': 'create',
    'open_for_correction': 'create',
    'cancel_holding': 'update',
    'discard_returned': 'approve',
    'refund': 'refund',
    'rollback': 'rollback',
    'unvoid': 'unvoid',
    'backfill': 'create',
    'backfill_preflight': 'create',
    'backfill_import_csv': 'create',
    'backfill_import_template': 'view',
    'export': 'view',
    'daily': 'daily_sales',
    'daily_customer': 'daily_sales',
    'sellers': 'view',
    'staff': 'view',
    'transfer_staff': 'view',
    'complete': 'approve',
    'reject_complete': 'approve',
    'correct_date': 'approve',
})

CUSTOMERS_PERMS = RequirePermPerAction('customers', {
    'list': 'view',
    'retrieve': 'view',
    'create': 'create',
    'update': 'update',
    'partial_update': 'update',
    'destroy': 'delete',
    'wallet_transactions': 'view',
    'lifetime_detail': 'view',
    'kenya_locations': 'view',
})

INVOICES_PERMS = RequirePermPerAction('invoicing', {
    'list': 'view',
    'retrieve': 'view',
    'create': 'create',
    'update': 'update',
    'partial_update': 'update',
    'send': 'update',
    'statistics': 'view',
    'download_pdf': 'view',
    # 'destroy' deliberately omitted - DELETE disabled at http_method_names.
})

PAYMENTS_PERMS = RequirePermPerAction('invoicing', {
    'list': 'view',
    'retrieve': 'view',
    'create': 'create',
    # Payments are immutable financial events - no update or destroy.
})

_SALES_AGENT_ROLES = frozenset({'Sales Personnel', 'Field Sales'})
_SALES_AGENT_LEGACY = frozenset({'sales', 'field_sales', 'field_agent'})


def _sales_agent_cannot_void(user) -> bool:
    """
    Whether this job is a sales person who must not void a sale.

    Args:
        user: Request user. Anonymous, or a user with no profile, returns
            False so the admin check still applies. The custom role name
            is 0–150 characters.

    Returns:
        bool: True for Sales Personnel and Field Sales. No writes.

    Raises:
        None.
    """
    if user is None or not getattr(user, 'is_authenticated', False):
        return False
    profile = getattr(user, 'profile', None)
    if profile is None:
        return False
    custom = getattr(profile, 'custom_role', None)
    name = (getattr(custom, 'name', '') or '').strip() if custom is not None else ''
    if name in _SALES_AGENT_ROLES:
        return True
    legacy = (getattr(profile, 'role', '') or '').strip()
    return legacy in _SALES_AGENT_LEGACY


class SaleViewSet(AuditedModelViewSetMixin, viewsets.ModelViewSet):
    queryset = Sale.objects.all().select_related('cashier', 'served_by').prefetch_related(
        'items__product', 'items__refund_lines', 'items__layer_allocations'
    )
    serializer_class = SaleSerializer
    permission_classes = [IsAuthenticated, SALES_PERMS]
    audit_module = 'sales'
    # Sales are part of the audit trail - never deletable via the API. Use a
    # void/refund flow instead (modelled separately).
    http_method_names = ['get', 'post', 'put', 'patch', 'head', 'options']
    ordering_aliases = {'name': 'customer__name', 'saved': 'created_at'}
    
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.sale_service = SaleService()
        self.invoice_service = InvoiceService()
        self.refund_service = SaleRefundService()

    def get_serializer_class(self):
        if getattr(self, 'action', None) == 'list':
            return SaleListSerializer
        return SaleSerializer

    def get_queryset(self):
        """Get queryset using service layer - all query logic moved to service"""
        filters = {}
        query_params = self.request.query_params
        
        # Extract all filter parameters
        for param in ['branch_id', 'show_all', 'date_from', 'date_to', 'payment_method', 'search', 'customer_id', 'status', 'cashier_id', 'sale_origin']:
            if param in query_params:
                filters[param] = query_params.get(param)

        # Sales Personnel / Field Sales: never honor a forged cashier_id on list
        # or history — they only see their own (cashier / served_by) sales.
        from sales.visibility import user_sees_all_sales
        if (
            getattr(self.request, 'user', None) is not None
            and getattr(self.request.user, 'is_authenticated', False)
            and not user_sees_all_sales(self.request.user)
        ):
            filters.pop('cashier_id', None)

        # Draft (holding) sales are hidden from list/history by default, but detail
        # routes such as checkout and cancel-holding must resolve them by pk.
        if getattr(self, 'action', None) in (
            'retrieve',
            'update',
            'partial_update',
            'checkout',
            'open_for_correction',
            'cancel_holding',
            'discard_returned',
            'receipt',
            'complete',
            'reject_complete',
            'correct_date',
            'unvoid',
            'refund',
            'rollback',
        ):
            filters['include_holding'] = True
            filters['include_pending_approval'] = True
        
        return self.sale_service.build_queryset(filters, request=self.request)

    @transaction.atomic
    def create(self, request, *args, **kwargs):
        """Create a sale with items and update inventory."""
        serializer = SaleCreateSerializer(
            data=request.data,
            context={'request': request},
        )
        serializer.is_valid(raise_exception=True)

        try:
            result = self.sale_service.create_sale_from_validated_data(
                serializer.validated_data,
                request.user,
                request,
            )
        except ValidationError as e:
            return Response(
                {'error': validation_error_message(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

        sale = result['sale']
        receipt_file = request.FILES.get('payment_receipt_image')
        if receipt_file:
            from sales.sale_payment_receipt import attach_sale_payment_receipt

            try:
                attach_sale_payment_receipt(sale, receipt_file)
            except ValidationError as e:
                return Response(
                    getattr(e, 'message_dict', {'error': validation_error_message(e)}),
                    status=status.HTTP_400_BAD_REQUEST,
                )
        response_data = SaleSerializer(sale, context={'request': request}).data
        invoice = result.get('invoice')
        if invoice:
            response_data['invoice'] = InvoiceSerializer(invoice).data

        if result.get('wallet_balance') is not None:
            response_data['wallet_balance'] = str(result['wallet_balance'])
            response_data['wallet_amount_used'] = str(result['wallet_amount_used'])
            if result.get('wallet_credit_added', Decimal('0')) > 0:
                response_data['wallet_credit_added'] = str(result['wallet_credit_added'])
                response_data['message'] = result.get('message', '')

        if result.get('pending_change') is not None:
            from approvals.serializers import PendingChangeSerializer
            from sales.sale_completion_approval import WAITING_MESSAGE

            response_data['pending_change'] = PendingChangeSerializer(
                result['pending_change']
            ).data
            response_data['message'] = result.get('message') or WAITING_MESSAGE
            return Response(response_data, status=status.HTTP_201_CREATED)

        from utils.audit_events import log_sale_completed

        log_sale_completed(request, sale, source='create')

        return Response(response_data, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=['post'], url_path='backfill')
    @transaction.atomic
    def backfill(self, request):
        """Record a sale that happened offline, using a historical business date."""
        raw = _parse_backfill_request_data(request)
        serializer = SaleBackfillCreateSerializer(data=raw)
        serializer.is_valid(raise_exception=True)
        validated = dict(serializer.validated_data)

        from sales.backfill_policy import validate_backfill_stock_warnings
        from sales.backfill_photo import save_pending_backfill_receipt_photo

        try:
            validated_items = self.sale_service.validate_sale_items(
                validated['items'],
                check_stock=False,
                user=request.user,
            )
            subtotal = sum(item['subtotal'] for item in validated_items)
            tax = Decimal(str(validated.get('tax_amount', 0)))
            discount = Decimal(str(validated.get('discount_amount', 0)))
            delivery = Decimal(str(validated.get('delivery_cost', 0)))
            validated['_preview_total'] = subtotal + tax - discount + delivery
            validate_backfill_stock_warnings(
                validated['occurred_at'],
                validated['items'],
                acknowledged=validated.get('acknowledge_stock_warnings'),
            )
        except ValidationError as e:
            payload = getattr(e, 'message_dict', None) or {'error': validation_error_message(e)}
            return Response(payload, status=status.HTTP_400_BAD_REQUEST)

        photo = request.FILES.get('backfill_receipt_photo')
        if photo:
            try:
                validated['backfill_receipt_photo_path'] = (
                    save_pending_backfill_receipt_photo(photo)
                )
            except ValidationError as e:
                payload = getattr(e, 'message_dict', None) or {
                    'error': validation_error_message(e),
                }
                return Response(payload, status=status.HTTP_400_BAD_REQUEST)

        from sales.backfill_policy import resolve_backfill_served_by

        staff = resolve_backfill_served_by(request.user, validated.get('served_by_id'))
        validated['served_by_id'] = staff.pk

        resubmit_id = raw.get('resubmit_of') or raw.get('resubmit_pending_id')
        if resubmit_id:
            try:
                pending_id = int(resubmit_id)
            except (TypeError, ValueError):
                return Response(
                    {'error': 'Invalid resubmit submission id.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            try:
                return _resubmit_backfill(request, pending_id, validated)
            except ValidationError as e:
                payload = getattr(e, 'message_dict', None) or {'error': validation_error_message(e)}
                return Response(payload, status=status.HTTP_400_BAD_REQUEST)

        try:
            return _queue_or_create_backfill(request, validated)
        except ValidationError as e:
            return Response(
                {'error': validation_error_message(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=['post'], url_path='backfill-preflight')
    def backfill_preflight(self, request):
        """Return stock-count warnings before submitting a past sale."""
        raw = _parse_backfill_request_data(request)
        occurred_at = raw.get('occurred_at')
        items = raw.get('items') or []
        if isinstance(occurred_at, str):
            from django.utils.dateparse import parse_datetime

            occurred_at = parse_datetime(occurred_at)
            if occurred_at and timezone.is_naive(occurred_at):
                occurred_at = timezone.make_aware(occurred_at)

        from sales.backfill_policy import get_backfill_stock_warnings

        warnings = get_backfill_stock_warnings(occurred_at, items)
        return Response({'warnings': warnings})

    @action(detail=False, methods=['get'], url_path='backfill-import-template')
    def backfill_import_template(self, request):
        from sales.backfill_import import backfill_import_template_csv

        response = HttpResponse(content_type='text/csv')
        response['Content-Disposition'] = 'attachment; filename="past_sales_import_template.csv"'
        response.write('\ufeff')
        response.write(backfill_import_template_csv())
        return response

    @action(detail=False, methods=['post'], url_path='backfill-import-csv')
    def backfill_import_csv(self, request):
        if 'file' not in request.FILES:
            return Response({'error': 'No file provided'}, status=status.HTTP_400_BAD_REQUEST)

        from sales.backfill_import import import_backfill_sales_from_csv

        acknowledge = str(request.data.get('acknowledge_stock_warnings', '')).lower() in (
            'true',
            '1',
            'yes',
        )
        try:
            results = import_backfill_sales_from_csv(
                request.FILES['file'],
                user=request.user,
                request=request,
                acknowledge_stock_warnings=acknowledge,
            )
        except Exception as exc:
            return Response({'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        message = (
            f'Import finished: {results["created"]} recorded'
            f'{f", {results["pending"]} pending approval" if results["pending"] else ""}'
        )
        if results['errors']:
            message += f'. {len(results["errors"])} issue(s).'

        return Response({'message': message, **results})

    def update(self, request, *args, **kwargs):
        return self._update_sale(request, partial=False, **kwargs)

    def partial_update(self, request, *args, **kwargs):
        return self._update_sale(request, partial=True, **kwargs)

    def _update_sale(self, request, *, partial, **kwargs):
        """Holding drafts use default update; completed sales are immutable unless optional P3 is on."""
        sale = self.get_object()
        if sale.status == 'completed':
            from approvals.sales_policy import completed_sale_direct_edit_blocked
            from approvals.sales_integration import queue_completed_sale_edit

            if completed_sale_direct_edit_blocked():
                return Response(
                    {'error': 'Completed sales are immutable.'},
                    status=status.HTTP_403_FORBIDDEN,
                )
            serializer = self.get_serializer(sale, data=request.data, partial=partial)
            serializer.is_valid(raise_exception=True)
            proposed = dict(serializer.validated_data)
            try:
                change = queue_completed_sale_edit(
                    request,
                    sale,
                    proposed,
                    reason=request.data.get('reason') or request.data.get('change_reason') or '',
                )
            except ValidationError as e:
                detail = validation_error_message(e)
                return Response(
                    e.message_dict if hasattr(e, 'message_dict') else {'error': detail},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            return Response(
                {
                    'message': 'Change submitted for approval — not yet active.',
                    'pending_change': {
                        'id': change.id,
                        'action_type': change.action_type,
                        'status': change.status,
                    },
                },
                status=status.HTTP_202_ACCEPTED,
            )
        kwargs['partial'] = partial
        return super().update(request, **kwargs)

    @action(detail=True, methods=['get'])
    def receipt(self, request, pk=None):
        """Get receipt data for a sale"""
        sale = self.get_object()
        if sale.status != 'completed':
            from sales.sale_completion_approval import WAITING_MESSAGE

            message = WAITING_MESSAGE if sale.status == 'pending_approval' else (
                'Receipt is available after the sale is completed.'
            )
            return Response({'error': message}, status=status.HTTP_400_BAD_REQUEST)
        serializer = self.get_serializer(sale)
        return Response(serializer.data)

    @action(detail=False, methods=['get'], url_path='dashboard-summary')
    def dashboard_summary(self, request):
        """Lightweight today/week totals for the home screen; month only with reports.view."""
        from accounts.permissions import _has_permission

        today = timezone.now().date()
        start_of_day = timezone.make_aware(datetime.combine(today, datetime.min.time()))
        start_of_month = timezone.make_aware(datetime(today.year, today.month, 1))

        base = self.sale_service.build_queryset({}, request=request).filter(status='completed')
        today_sales = base.filter(created_at__gte=start_of_day)

        from reports.week_summary import week_sales_summary
        from sales.daily_sales import aggregate_paid_debt

        today_mix = aggregate_paid_debt(today_sales)
        payload = {
            'today': {
                'sales_count': today_sales.count(),
                'total': float(today_sales.aggregate(total=Sum('total'))['total'] or 0),
                'total_paid': today_mix['total_paid'],
                'total_debt': today_mix['total_debt'],
                'paid_orders_count': today_mix['paid_orders_count'],
                'debt_orders_count': today_mix['debt_orders_count'],
            },
            'week': week_sales_summary(base, at_field='created_at'),
        }
        if _has_permission(request, 'reports', 'view'):
            month_sales = base.filter(created_at__gte=start_of_month)
            payload['month'] = {
                'total': float(month_sales.aggregate(total=Sum('total'))['total'] or 0),
            }
        return Response(payload)

    @action(detail=False, methods=['get'], url_path='history-summary')
    def history_summary(self, request):
        """
        On-click Sales history totals for the selected period / filters.

        Same filter keys as list. Requires date_from and date_to.
        Requires ``sales.period_totals`` (grantable per role).
        """
        from sales.sales_history_summary import summarize_sales_history
        from sales.visibility import user_can_view_period_totals

        if not user_can_view_period_totals(request.user):
            return Response(
                {'error': 'You need the Period totals permission to calculate this total.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        filters = {}
        for param in (
            'branch_id',
            'show_all',
            'date_from',
            'date_to',
            'payment_method',
            'search',
            'customer_id',
            'status',
            'cashier_id',
            'sale_origin',
        ):
            if param in request.query_params:
                filters[param] = request.query_params.get(param)

        try:
            payload = summarize_sales_history(filters=filters, request=request)
        except ValueError as exc:
            return Response({'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(payload)

    @action(detail=False, methods=['get'], url_path='sellers')
    def sellers(self, request):
        """Staff who sold (cashier or served_by) — options for the "Sold by" filter."""
        from django.contrib.auth.models import User
        from django.db.models import Exists, OuterRef, Q
        from sales.visibility import user_sees_all_sales

        if user_sees_all_sales(request.user):
            # Semi-join on users (typically small) instead of DISTINCT over all sales.
            sold_as = Sale.objects.filter(
                Q(cashier_id=OuterRef('pk')) | Q(served_by_id=OuterRef('pk'))
            )
            users = User.objects.filter(Exists(sold_as)).order_by(
                'first_name', 'last_name', 'username',
            )
        else:
            users = User.objects.filter(id=request.user.id)
        return Response([
            {
                'id': u.id,
                'username': u.username,
                'display_name': u.get_full_name().strip() or u.username,
            }
            for u in users
        ])

    @action(detail=False, methods=['get'], url_path='daily')
    def daily(self, request):
        """
        Daily sales for one business day (``?date=YYYY-MM-DD``).

        Requires sales.daily_sales (explicit role checkbox). Admins / sales.view_all
        still see the store; others see their own sales. Disabled when Module
        Settings → Daily sales tracker is off.
        """
        from settings.module_features import is_module_feature_enabled
        from .daily_sales import get_daily_sales_report

        if not is_module_feature_enabled('sales', 'daily_sales'):
            return Response(
                {'error': 'Daily sales tracker is turned off for this store.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        date_str = request.query_params.get('date')
        payment_status = request.query_params.get('payment_status')
        payment_method = request.query_params.get('payment_method')
        search = request.query_params.get('search')
        ordering = request.query_params.get('ordering', '-occurred_at')
        page = request.query_params.get('page', 1)
        page_size = request.query_params.get('page_size', 25)
        cashier_id = request.query_params.get('cashier_id')

        from sales.visibility import user_sees_all_sales

        # Non-admin users cannot request another cashier's daily report.
        if not user_sees_all_sales(request.user):
            cashier_id = request.user.id
        elif cashier_id not in (None, ''):
            try:
                cashier_id = int(cashier_id)
            except (TypeError, ValueError):
                return Response(
                    {'error': 'Invalid cashier_id'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        else:
            cashier_id = None

        base_qs = self.sale_service.build_queryset(
            {'include_pending_approval': True}, request=request,
        )

        try:
            report = get_daily_sales_report(
                date_str=date_str,
                payment_status=payment_status,
                payment_method=payment_method,
                search=search,
                ordering=ordering,
                page=page,
                page_size=page_size,
                base_queryset=base_qs,
                cashier_id=cashier_id,
                user=request.user,
            )
            return Response(report)
        except (ValueError, TypeError) as exc:
            return Response({'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    @action(
        detail=False,
        methods=['get'],
        url_path=r'daily/customer/(?P<customer_id>[^/.]+)',
    )
    def daily_customer(self, request, customer_id=None):
        """Customer day drill-down from Daily Sales Tracker."""
        from settings.module_features import is_module_feature_enabled
        from .daily_sales import get_customer_day_detail

        if not is_module_feature_enabled('sales', 'daily_sales'):
            return Response(
                {'error': 'Daily sales tracker is turned off for this store.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        date_str = request.query_params.get('date')
        base_qs = self.sale_service.build_queryset({}, request=request)
        try:
            payload = get_customer_day_detail(
                customer_id=int(customer_id),
                date_str=date_str,
                base_queryset=base_qs,
            )
            return Response(payload)
        except (TypeError, ValueError):
            return Response(
                {'error': 'Invalid customer id or date.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except LookupError as exc:
            return Response({'error': str(exc)}, status=status.HTTP_404_NOT_FOUND)

    @action(detail=False, methods=['get'], url_path='export')
    def export(self, request):
        """PDF / Excel / CSV of sales history for the current list filters."""
        from reports.export import (
            UnsupportedExportFormat,
            maybe_export_report,
            normalize_export_format,
        )

        try:
            fmt = normalize_export_format(request.query_params.get('format'))
        except UnsupportedExportFormat as exc:
            return Response({'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        if not fmt:
            return Response(
                {'error': 'Use format=pdf, xlsx, or csv.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        from sales.module_settings import sales_history_export_enabled

        if not sales_history_export_enabled():
            return Response(
                {
                    'error': (
                        'Sales history export is disabled for this package. '
                        'Enable Sales → Sales history export in Module Settings.'
                    )
                },
                status=status.HTTP_403_FORBIDDEN,
            )

        queryset = self.get_queryset()
        from reports.sales_export import maybe_export_sales_workbook
        from sales.history_export import build_sales_history_report

        payload = build_sales_history_report(queryset)
        response = maybe_export_sales_workbook(
            request,
            payload,
            title='Sales history',
            slug='sales-history',
        )
        if response is None:
            response = maybe_export_report(
                request,
                payload,
                title='Sales history',
                slug='sales-history',
            )
        if response is not None and (
            payload.get('summary', {}).get('truncated')
            or payload.get('lines_truncated')
        ):
            response['X-Export-Truncated'] = '1'
            # Prefer sale ticket count when tickets were capped; else line count.
            total = payload.get('summary', {}).get('sales_count')
            if not payload.get('summary', {}).get('truncated'):
                total = payload.get('line_count') or total
            response['X-Export-Total-Count'] = str(total or '')
        return response

    def _resolve_branch(self, request, branch_id=None):
        try:
            return self.sale_service.resolve_sale_branch(request, branch_id)
        except ValidationError:
            return None

    @action(detail=False, methods=['get'], url_path='active-holding')
    def active_holding(self, request):
        """Return the cashier's open holding invoice for the current branch."""
        branch = self._resolve_branch(request)
        holding = self.sale_service.get_active_holding(request.user, branch)
        if not holding:
            return Response({'holding': None})
        return Response({'holding': SaleSerializer(holding).data})

    @action(detail=False, methods=['post'], url_path='holding')
    @transaction.atomic
    def save_holding(self, request):
        """Create or update a holding invoice (draft) without moving stock."""
        serializer = HoldingSaleSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        holding_id = data.get('holding_id')
        existing_holding = None
        if holding_id:
            existing_holding = (
                self.sale_service.model.objects.filter(id=holding_id, status='holding')
                .select_related('customer')
                .first()
            )

        # Holding updates (especially returned corrections) may keep an inactive customer.
        customer = self.sale_service.resolve_customer(
            data.get('customer_id'),
            require_active=existing_holding is None,
        )
        if data.get('customer_id') and customer is None:
            if (
                existing_holding
                and existing_holding.customer_id
                and int(existing_holding.customer_id) == int(data['customer_id'])
            ):
                customer = existing_holding.customer
            if customer is None:
                return Response(
                    {'error': 'Customer not found'},
                    status=status.HTTP_404_NOT_FOUND,
                )
        elif (
            data.get('customer_id') is None
            and existing_holding is not None
            and existing_holding.customer_id
        ):
            from sales.sale_completion_approval import sale_needs_salesperson_action

            # Correction syncs often omit customer_id — never wipe the returned sale's customer.
            if sale_needs_salesperson_action(existing_holding):
                customer = existing_holding.customer

        try:
            branch = self.sale_service.resolve_sale_branch(request, data.get('branch_id'))
        except ValidationError as e:
            return Response(
                {'error': validation_error_message(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        created = not data.get('holding_id')
        try:
            from sales.client_channel import resolve_client_channel

            amount_paid_raw = data.get('amount_paid')
            holding = self.sale_service.save_holding_sale(
                request.user,
                data.get('items', []),
                branch=branch,
                customer=customer,
                tax_amount=Decimal(str(data.get('tax_amount', 0))),
                discount_amount=Decimal(str(data.get('discount_amount', 0))),
                notes=data.get('notes', ''),
                holding_id=data.get('holding_id'),
                client_channel=resolve_client_channel(request, data),
                payment_method=data.get('payment_method') or None,
                payment_reference=data.get('payment_reference'),
                amount_paid=(
                    Decimal(str(amount_paid_raw))
                    if amount_paid_raw is not None and amount_paid_raw != ''
                    else None
                ),
            )
        except ValidationError as e:
            return Response(
                {'error': validation_error_message(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

        from utils.audit_events import log_holding_saved

        log_holding_saved(request, holding, created=created)

        return Response(SaleSerializer(holding).data)

    @action(detail=True, methods=['post'])
    @transaction.atomic
    def checkout(self, request, pk=None):
        """Complete a holding sale: stock, accounting, receipt."""
        holding = self.get_object()
        serializer = CheckoutHoldingSerializer(
            data=request.data,
            context={'request': request},
        )
        serializer.is_valid(raise_exception=True)

        try:
            branch = holding.branch or self.sale_service.resolve_sale_branch(request)
        except ValidationError as e:
            return Response(
                {'error': validation_error_message(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            from sales.client_channel import resolve_client_channel

            sale = self.sale_service.complete_holding_sale(
                holding,
                payment_method=serializer.validated_data['payment_method'],
                payment_reference=serializer.validated_data.get('payment_reference', ''),
                mpesa_destination=serializer.validated_data.get('mpesa_destination', ''),
                amount_paid=Decimal(str(serializer.validated_data.get('amount_paid', 0))),
                user=request.user,
                branch=branch,
                allow_partial=serializer.validated_data.get('allow_partial_payment', False),
                excess_payment_choice=serializer.validated_data.get('excess_payment_choice', 'change'),
                use_wallet=serializer.validated_data.get('use_wallet', False),
                wallet_amount=Decimal(str(serializer.validated_data.get('wallet_amount', 0))),
                client_channel=resolve_client_channel(request, serializer.validated_data),
                request=request,
                confirm_unchanged=bool(
                    serializer.validated_data.get('confirm_unchanged')
                ),
            )
            receipt_file = request.FILES.get('payment_receipt_image')
            if receipt_file:
                from sales.sale_payment_receipt import attach_sale_payment_receipt

                attach_sale_payment_receipt(sale, receipt_file)
        except ValidationError as e:
            return Response(
                {'error': validation_error_message(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

        response_data = SaleSerializer(sale).data
        if sale.status == 'pending_approval':
            from approvals.serializers import PendingChangeSerializer
            from sales.sale_completion_approval import (
                WAITING_MESSAGE,
                pending_sale_complete_change,
            )

            pending = pending_sale_complete_change(sale)
            if pending:
                response_data['pending_change'] = PendingChangeSerializer(pending).data
            response_data['message'] = WAITING_MESSAGE
            return Response(response_data, status=status.HTTP_201_CREATED)

        from utils.audit_events import log_sale_completed

        log_sale_completed(request, sale, source='checkout')

        return Response(response_data, status=status.HTTP_200_OK)

    @action(detail=True, methods=['post'])
    @transaction.atomic
    def complete(self, request, pk=None):
        """Manager/admin: complete a cashier sale waiting for approval."""
        from approvals.service import approve_change
        from sales.sale_completion_approval import (
            approve_queued_sale,
            payload_requests_customer_sms,
            pending_sale_complete_change,
        )

        sale = self.get_object()
        if sale.status != 'pending_approval':
            return Response(
                {'error': 'This sale is not waiting for approval.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # Opt-in only for posted corrections — first approvals always SMS.
        notify_raw = request.data.get(
            'notify_customer', request.data.get('send_customer_sms'),
        )
        notify_customer = (
            payload_requests_customer_sms({'notify_customer': notify_raw})
            if notify_raw is not None
            else None
        )
        try:
            change = pending_sale_complete_change(sale)
            if change:
                if notify_customer is not None:
                    payload = dict(change.apply_payload or {})
                    payload['notify_customer'] = notify_customer
                    change.apply_payload = payload
                    change.save(update_fields=['apply_payload'])
                approve_change(change, request.user, request=request)
                sale.refresh_from_db()
            else:
                from approvals.permissions import (
                    PAST_DATED_ADMIN_ONLY_MESSAGE,
                    POSTED_CORRECTION_ADMIN_ONLY_MESSAGE,
                    user_has_admin_checker_override,
                    user_may_approve_dated_item,
                )
                from sales.sale_completion_approval import sale_was_returned_from_completed

                if not user_may_approve_dated_item(request.user, sale.occurred_at):
                    raise ValidationError(PAST_DATED_ADMIN_ONLY_MESSAGE)
                if (
                    sale_was_returned_from_completed(sale)
                    and not user_has_admin_checker_override(request.user)
                ):
                    raise ValidationError(POSTED_CORRECTION_ADMIN_ONLY_MESSAGE)
                approve_queued_sale(
                    sale, request.user, notify_customer=notify_customer,
                )
                sale.refresh_from_db()
                if sale.status == 'completed':
                    from utils.audit_events import log_sale_completed

                    log_sale_completed(request, sale, source='complete')
        except ValidationError as e:
            return Response(
                {'error': validation_error_message(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

        return Response(SaleSerializer(sale).data)

    @action(detail=True, methods=['post'], url_path='open-for-correction')
    @transaction.atomic
    def open_for_correction(self, request, pk=None):
        """Cashier/Terminal: open a returned sale in Correction Mode (heals stuck rejects)."""
        from sales.sale_completion_approval import ensure_sale_openable_for_pos_correction

        sale = self.get_object()
        try:
            sale = ensure_sale_openable_for_pos_correction(sale)
        except ValidationError as e:
            return Response(
                {'error': validation_error_message(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response(SaleSerializer(sale).data)

    @action(detail=True, methods=['post'], url_path='reject-complete')
    @transaction.atomic
    def reject_complete(self, request, pk=None):
        """Manager/admin: reject a cashier sale waiting for approval."""
        from approvals.service import reject_change
        from sales.sale_completion_approval import (
            pending_sale_complete_change,
            return_queued_sale_for_correction,
        )

        sale = self.get_object()
        reason = (
            request.data.get('rejection_reason')
            or request.data.get('reason')
            or ''
        )
        try:
            if sale.status in ('awaiting_payment', 'completed'):
                from sales.sale_completion_approval import (
                    _truthy_flag,
                    admin_return_sale_for_correction,
                )

                admin_return_sale_for_correction(
                    sale,
                    user=request.user,
                    reason=str(reason),
                    clear_payment=_truthy_flag(request.data.get('clear_payment')),
                )
                sale.refresh_from_db()
                return Response(SaleSerializer(sale).data)
            if sale.status != 'pending_approval':
                return Response(
                    {'error': 'This sale is not waiting for approval.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            change = pending_sale_complete_change(sale)
            if change:
                reject_change(change, request.user, str(reason), request=request)
                sale.refresh_from_db()
            else:
                from approvals.permissions import (
                    PAST_DATED_ADMIN_ONLY_MESSAGE,
                    POSTED_CORRECTION_ADMIN_ONLY_MESSAGE,
                    user_has_admin_checker_override,
                    user_may_approve_dated_item,
                )
                from sales.sale_completion_approval import sale_was_returned_from_completed

                if not user_may_approve_dated_item(request.user, sale.occurred_at):
                    raise ValidationError(PAST_DATED_ADMIN_ONLY_MESSAGE)
                if (
                    sale_was_returned_from_completed(sale)
                    and not user_has_admin_checker_override(request.user)
                ):
                    raise ValidationError(POSTED_CORRECTION_ADMIN_ONLY_MESSAGE)
                if not str(reason).strip():
                    raise ValidationError(
                        {'rejection_reason': 'Rejection reason is required.'}
                    )
                return_queued_sale_for_correction(sale)
                from sales.sale_completion_approval import (
                    notify_sale_returned_for_correction,
                    record_rejected_sale_complete_change,
                )

                record_rejected_sale_complete_change(
                    sale,
                    checker=request.user,
                    reason=str(reason).strip(),
                    previous_status='pending_approval',
                )
                notify_sale_returned_for_correction(
                    sale, request.user, str(reason).strip()
                )
                sale.refresh_from_db()
        except ValidationError as e:
            payload = {'error': validation_error_message(e)}
            extra = getattr(e, 'message_dict', None)
            if isinstance(extra, dict):
                payload.update(extra)
            return Response(payload, status=status.HTTP_400_BAD_REQUEST)
        return Response(SaleSerializer(sale).data)

    @action(detail=True, methods=['post'], url_path='correct-date')
    @transaction.atomic
    def correct_date(self, request, pk=None):
        """Manager/admin: move this sale onto another business date."""
        from sales.sale_date import correct_sale_occurred_at, parse_sale_date_payload
        from utils.audit_events import log_sale_date_corrected

        sale = self.get_object()
        try:
            occurred_at = parse_sale_date_payload(
                request.data, current=sale.occurred_at
            )
            previous = sale.occurred_at
            sale = correct_sale_occurred_at(sale, occurred_at, user=request.user)
        except ValidationError as e:
            payload = {'error': validation_error_message(e)}
            extra = getattr(e, 'message_dict', None)
            if isinstance(extra, dict):
                payload.update(extra)
            return Response(payload, status=status.HTTP_400_BAD_REQUEST)
        log_sale_date_corrected(request, sale, previous=previous)
        sale.refresh_from_db()
        return Response(SaleSerializer(sale).data)

    @action(
        detail=True,
        methods=['post'],
        url_path='transfer-customer',
        permission_classes=[
            IsAuthenticated,
            RequirePerm('debt_management', 'correct'),
        ],
    )
    @transaction.atomic
    def transfer_customer(self, request, pk=None):
        """
        Move one completed sale onto the customer it was for.

        Body:
            customer_id (required) — active customer id, 1–2^31-1.
            send_sms (optional) — text that customer. Default false.
            reason (optional) — note, 0–200 characters.

        Payments keyed on the old customer stay there. The response has
        customer names and wallet balances, and does not include phone numbers.
        """
        from sales.module_settings import sales_transfer_sale_customer_enabled
        from sales.sale_customer_transfer import transfer_sale_customer

        if not sales_transfer_sale_customer_enabled():
            return Response(
                {'error': 'Moving a sale to another customer is turned off.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        sale = self.get_object()
        serializer = TransferSaleCustomerSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            result = transfer_sale_customer(
                sale_id=sale.pk,
                target_customer_id=data['customer_id'],
                user=request.user,
                reason=data.get('reason', ''),
                send_sms=bool(data.get('send_sms')),
            )
        except ValidationError as exc:
            return Response(
                {'error': validation_error_message(exc)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        sale = result['sale']
        source = result['from_customer']
        target = result['to_customer']
        try:
            from utils.audit_events import log_sale_customer_transferred

            log_sale_customer_transferred(
                request,
                sale=sale,
                from_customer=source,
                to_customer=target,
                reason=data.get('reason', ''),
                sms_sent=bool(result['sms_sent']),
            )
        except Exception:
            pass
        return Response(
            {
                'sale_id': sale.id,
                'sale_number': sale.sale_number,
                'from_customer_id': source.id if source else None,
                'to_customer_id': target.id,
                'from_customer_name': source.name if source else '',
                'to_customer_name': target.name,
                'from_wallet_balance': str(source.wallet_balance) if source else None,
                'to_wallet_balance': str(target.wallet_balance),
                'sms_sent': bool(result['sms_sent']),
            }
        )

    @action(detail=False, methods=['get'], url_path='staff')
    def staff(self, request):
        """
        Names an admin can move a sale to.

        Args:
            request: Optional ``q``, 0–80 characters.

        Returns:
            Up to 20 ``{id, display_name}`` rows. No phone numbers.
        """
        from sales.module_settings import sales_transfer_sale_staff_enabled
        from sales.sale_staff_transfer import staff_choices, user_may_move_sale_staff

        if not sales_transfer_sale_staff_enabled():
            return Response(
                {'error': 'Moving a sale to another salesperson is turned off.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if not user_may_move_sale_staff(request.user):
            return Response(
                {'error': 'Only an admin can move a sale to another salesperson.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        return Response(staff_choices(request.query_params.get('q') or ''))

    @action(
        detail=True,
        methods=['post'],
        url_path='transfer-staff',
    )
    def transfer_staff(self, request, pk=None):
        """
        Move one completed sale onto another salesperson.

        Args:
            request: ``user_id`` (required) and optional ``reason``, 0–200
                characters.
            pk: Sale id, a positive integer.

        Returns:
            The sale number and the old and new names. No phone numbers.

        The customer, amount, stock, and payments stay. A locked pay for
        that month refuses the move.
        """
        from django.core.exceptions import PermissionDenied
        from sales.module_settings import sales_transfer_sale_staff_enabled
        from sales.sale_staff_transfer import _staff_name, transfer_sale_staff

        if not sales_transfer_sale_staff_enabled():
            return Response(
                {'error': 'Moving a sale to another salesperson is turned off.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        serializer = TransferSaleStaffSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        sale = self.get_object()
        try:
            result = transfer_sale_staff(
                sale_id=sale.pk,
                target_user_id=data['user_id'],
                user=request.user,
                reason=data.get('reason', ''),
            )
        except PermissionDenied as exc:
            return Response({'error': str(exc)}, status=status.HTTP_403_FORBIDDEN)
        except ValidationError as exc:
            return Response(
                {'error': validation_error_message(exc)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        moved = result['sale']
        previous = result['from_staff']
        target = result['to_staff']
        try:
            from utils.audit_events import log_sale_staff_transferred

            log_sale_staff_transferred(
                request,
                sale=moved,
                from_staff=previous,
                to_staff=target,
                reason=data.get('reason', ''),
            )
        except Exception:
            pass
        return Response(
            {
                'sale_id': moved.id,
                'sale_number': moved.sale_number,
                'from_staff_id': previous.id if previous else None,
                'to_staff_id': target.id,
                'from_staff_name': _staff_name(previous),
                'to_staff_name': _staff_name(target),
            }
        )

    @action(detail=True, methods=['post'])
    @transaction.atomic
    def refund(self, request, pk=None):
        """
        Void or refund a completed sale.

        A Sales Personnel or Field Sales user cannot do this, even when
        their role still lists the permission. Everyone else must be an
        admin or super admin. Stock, money, and the receipt change only
        after that check passes.

        Args:
            request: Reason 1–500 characters, plus a full flag or line
                quantities. A sales agent is refused before those are read.
            pk: Sale id, 1–2_147_483_647.

        Returns:
            Response 201 with the refund, or 403 when this person cannot
            void. The sale is unchanged on 403.

        Raises:
            ValidationError: The sale cannot be refunded.
        """
        from approvals.permissions import user_has_admin_checker_override

        if _sales_agent_cannot_void(request.user):
            return Response(
                {'error': 'A sales person cannot void a sale.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if not user_has_admin_checker_override(request.user):
            return Response(
                {
                    'error': 'Only an Admin or Super Admin can void or refund a sale.',
                },
                status=status.HTTP_403_FORBIDDEN,
            )

        sale = self.get_object()
        serializer = SaleRefundCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        try:
            refund = self.refund_service.create_refund(
                sale,
                reason=data['reason'],
                user=request.user,
                items=data.get('items'),
                full=data.get('full', False),
            )
        except ValidationError as e:
            payload = getattr(e, 'message_dict', None) or {'error': validation_error_message(e)}
            return Response(payload, status=status.HTTP_400_BAD_REQUEST)

        from utils.audit_events import log_sale_refunded

        sale.refresh_from_db()
        log_sale_refunded(request, sale, refund)
        return Response(
            SaleRefundSerializer(refund).data,
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=['post'])
    @transaction.atomic
    def rollback(self, request, pk=None):
        """Full sale reversal. Admin / Super Admin only."""
        from approvals.permissions import user_has_admin_checker_override
        from sales.rollback import rollback_sale

        if not user_has_admin_checker_override(request.user):
            return Response(
                {
                    'error': 'Only an Admin or Super Admin can roll back a sale.',
                },
                status=status.HTTP_403_FORBIDDEN,
            )

        sale = self.get_object()
        reason = (request.data.get('reason') or '').strip()

        try:
            refund = rollback_sale(sale=sale, reason=reason, user=request.user)
        except ValidationError as e:
            payload = getattr(e, 'message_dict', None) or {'error': validation_error_message(e)}
            return Response(payload, status=status.HTTP_400_BAD_REQUEST)

        from utils.audit_events import log_sale_rolled_back

        sale.refresh_from_db()
        log_sale_rolled_back(request, sale, refund)
        return Response(
            SaleRefundSerializer(refund).data,
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=['post'])
    @transaction.atomic
    def unvoid(self, request, pk=None):
        """Restore a full void/rollback, or reopen a cancelled sale (needs sales.unvoid)."""
        from sales.unvoid import sale_is_uncancellable, sale_is_unvoidable, uncancel_sale, unvoid_sale
        from utils.audit_events import log_sale_unvoided

        sale = self.get_object()
        reason = (request.data.get('reason') or '').strip()
        try:
            if sale_is_unvoidable(sale):
                restored = unvoid_sale(sale=sale, reason=reason, user=request.user)
                action_kind = 'unvoid'
            elif sale_is_uncancellable(sale):
                restored = uncancel_sale(sale=sale, reason=reason, user=request.user)
                action_kind = 'uncancel'
            else:
                return Response(
                    {
                        'error': (
                            'This sale is not fully voided or cancelled, so it cannot be restored here.'
                        ),
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )
        except ValidationError as e:
            payload = getattr(e, 'message_dict', None) or {'error': validation_error_message(e)}
            return Response(payload, status=status.HTTP_400_BAD_REQUEST)

        log_sale_unvoided(request, restored, kind=action_kind, reason=reason)
        return Response(SaleSerializer(restored).data)

    @action(detail=True, methods=['post'], url_path='cancel-holding')
    @transaction.atomic
    def cancel_holding(self, request, pk=None):
        """Discard a holding invoice without completing it."""
        holding = self.get_object()
        try:
            self.sale_service.cancel_holding_sale(holding)
        except ValidationError as e:
            return Response(
                {'error': validation_error_message(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        from utils.audit_events import log_holding_cancelled

        log_holding_cancelled(request, holding)
        return Response({
            'message': 'Holding invoice discarded and removed from history.',
            'sale_number': holding.sale_number,
            'status': holding.status,
        })

    @action(detail=True, methods=['post'], url_path='discard-returned')
    @transaction.atomic
    def discard_returned(self, request, pk=None):
        """
        Permanently remove a returned-for-correction sale from history.

        Body: ``confirm=true``, ``confirm_sale_number`` (exact), ``reason``.
        Books/stock were already reversed on return — this only hides the row.
        """
        from sales.sale_completion_approval import (
            discard_returned_sale,
            sale_can_be_permanently_discarded,
        )
        from utils.audit_events import log_sale_discarded

        sale = self.get_object()
        if not sale_can_be_permanently_discarded(sale):
            from sales.sale_completion_approval import DISCARD_NOT_ALLOWED

            return Response(
                {'error': DISCARD_NOT_ALLOWED},
                status=status.HTTP_400_BAD_REQUEST,
            )
        data = request.data if hasattr(request, 'data') else {}
        confirm_raw = data.get('confirm', False)
        confirm = confirm_raw in (True, 'true', '1', 1, 'yes', 'on')
        try:
            discarded = discard_returned_sale(
                sale,
                user=request.user,
                reason=data.get('reason') or '',
                confirm=confirm,
                confirm_sale_number=data.get('confirm_sale_number') or '',
            )
        except ValidationError as e:
            return Response(
                {'error': validation_error_message(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        log_sale_discarded(request, discarded, reason=data.get('reason') or '')
        return Response(
            {
                'message': (
                    f'Sale {discarded.sale_number} was permanently removed. '
                    'It will not appear in sales history or reports.'
                ),
                'sale_number': discarded.sale_number,
                'status': discarded.status,
            }
        )


class CustomerViewSet(AuditedModelViewSetMixin, viewsets.ModelViewSet):
    queryset = Customer.objects.all()
    serializer_class = CustomerSerializer
    permission_classes = [IsAuthenticated, CUSTOMERS_PERMS]
    audit_module = 'customers'
    ordering = ['name']
    ordering_aliases = {'saved': 'created_at'}
    # Purchase intelligence ranks (RFM-lite) — name/saved aliases still work via filter.
    ordering_fields = [
        'name',
        'created_at',
        'purchase_count',
        'lifetime_sales_value',
        'last_purchased_at',
        'engagement_tier',
        'buyer_segment',
    ]

    def get_permissions(self):
        # Field staff who can register dukas may also edit them from the app.
        if getattr(self, 'action', None) in ('update', 'partial_update'):
            return [
                IsAuthenticated(),
                RequireAny(
                    RequirePerm('customers', 'update'),
                    RequirePerm('customers', 'create'),
                )(),
            ]
        return super().get_permissions()

    @staticmethod
    def _feature_disabled_response(feature_label: str):
        return Response(
            {'error': f'{feature_label} is disabled in store settings.'},
            status=status.HTTP_403_FORBIDDEN,
        )

    def get_serializer_class(self):
        if self.action == 'list':
            return CustomerListSerializer
        return CustomerSerializer

    def perform_create(self, serializer):
        from messaging.customer_notify import notify_customer_welcome
        from utils.audit_helpers import audited_perform_create

        customer = audited_perform_create(self, serializer)
        update_fields = []
        if self.request.user and self.request.user.is_authenticated:
            customer.created_by = self.request.user
            update_fields.append('created_by')
        if update_fields:
            customer.save(update_fields=update_fields)

        # Keep delivery / field sales in sync with the registration map pin.
        # Site failures are swallowed inside sync so create still returns 201.
        from sales.customer_site_sync import sync_default_customer_site

        sync_default_customer_site(customer, user=customer.created_by)

        notify_customer_welcome(customer, user=self.request.user)

    @transaction.atomic
    def create(self, request, *args, **kwargs):
        """Create a customer with proper error handling"""
        from sales.customer_module_settings import customers_enable_create

        try:
            create_enabled = customers_enable_create()
        except Exception as e:
            logger.error('Could not read customer create setting: %s', e, exc_info=True)
            create_enabled = True
        if not create_enabled:
            return self._feature_disabled_response('Creating customers')
        try:
            serializer = self.get_serializer(data=request.data)
            serializer.is_valid(raise_exception=True)
            self.perform_create(serializer)
            headers = self.get_success_headers(serializer.data)
            return Response(serializer.data, status=status.HTTP_201_CREATED, headers=headers)
        except serializers.ValidationError:
            # Re-raise validation errors so DRF can handle them properly
            raise
        except Exception as e:
            logger.error(f"Error creating customer: {e}", exc_info=True)
            # DB errors mark the atomic block dirty; without this, exiting the
            # block raises TransactionManagementError → HTML 500 to the app.
            transaction.set_rollback(True)
            return Response(
                {'error': f'Failed to create customer: {str(e) or e.__class__.__name__}'},
                status=status.HTTP_400_BAD_REQUEST
            )
    
    @transaction.atomic
    def update(self, request, *args, **kwargs):
        """
        Update a customer, including GPS pin snaps from edit forms.

        When latitude/longitude are sent, the default ``CustomerSite`` is
        created or moved so field deliveries follow the edited pin.
        """
        from sales.customer_module_settings import customers_enable_edit
        from sales.customer_site_sync import sync_default_customer_site

        if not customers_enable_edit():
            return self._feature_disabled_response('Editing customers')
        try:
            partial = kwargs.pop('partial', False)
            instance = self.get_object()
            serializer = self.get_serializer(instance, data=request.data, partial=partial)
            serializer.is_valid(raise_exception=True)
            customer = serializer.save()
            sync_default_customer_site(
                customer,
                user=request.user if getattr(request, 'user', None) else None,
            )
            return Response(serializer.data)
        except serializers.ValidationError:
            # Re-raise validation errors so DRF can handle them properly
            raise
        except Exception as e:
            logger.error(f"Error updating customer: {e}", exc_info=True)
            transaction.set_rollback(True)
            return Response(
                {'error': f'Failed to update customer: {str(e) or e.__class__.__name__}'},
                status=status.HTTP_400_BAD_REQUEST
            )

    def destroy(self, request, *args, **kwargs):
        from sales.customer_module_settings import customers_enable_delete

        if not customers_enable_delete():
            return self._feature_disabled_response('Deleting customers')
        return super().destroy(request, *args, **kwargs)

    @action(detail=False, methods=['get'], url_path='kenya-locations')
    def kenya_locations(self, request):
        """
        County → sub-county → ward tree for customer registration and filters.

        Returns:
            Payload from ``admin_units_payload`` (defaults + counties map).
        """
        from sales.kenya_admin import admin_units_payload

        return Response(admin_units_payload())

    def get_queryset(self):
        """
        Customer list/detail queryset with branch, search, and location filters.

        List query params (in addition to existing search/engagement filters):
            county, sub_county, ward — Kenya admin units (canonical match).
            location_status — ``valid`` | ``invalid`` (blank/mismatched catalog).
        """
        from django.db.models import Sum

        from sales.customer_location_filters import apply_customer_location_filters
        from sales.visibility import apply_customer_visibility

        queryset = Customer.objects.all().select_related('branch')
        queryset = apply_customer_visibility(queryset, self.request.user)
        if getattr(self, 'action', None) == 'list':
            # Avoid N+1 Customer.total_outstanding (per-row invoice aggregate).
            queryset = queryset.annotate(
                annotated_outstanding=Sum('invoices__balance'),
            )

        # Filter by branch if specified (customers can be shared, so this is optional)
        branch_id = self.request.query_params.get('branch_id', None)
        if branch_id:
            queryset = queryset.filter(branch_id=branch_id)
        
        is_active = self.request.query_params.get('is_active', None)
        customer_type = self.request.query_params.get('customer_type', None)
        search = self.request.query_params.get('search', None)
        created_on = (self.request.query_params.get('created_on') or '').strip()

        if created_on:
            if created_on == 'today':
                queryset = queryset.filter(created_at__date=timezone.localdate())
            else:
                try:
                    day = datetime.strptime(created_on, '%Y-%m-%d').date()
                    queryset = queryset.filter(created_at__date=day)
                except ValueError:
                    queryset = queryset.none()
        
        if is_active is not None:
            try:
                queryset = queryset.filter(is_active=is_active.lower() == 'true')
            except (AttributeError, ValueError):
                pass  # Ignore invalid is_active value
        
        if customer_type:
            queryset = queryset.filter(customer_type=customer_type)

        engagement_tier = (self.request.query_params.get('engagement_tier') or '').strip()
        if engagement_tier in ('buyer', 'prospect'):
            queryset = queryset.filter(engagement_tier=engagement_tier)

        buyer_segment = (self.request.query_params.get('buyer_segment') or '').strip()
        if buyer_segment:
            from sales.customer_intelligence import BUYER_SEGMENTS

            if buyer_segment in BUYER_SEGMENTS:
                queryset = queryset.filter(buyer_segment=buyer_segment)
        
        if search:
            try:
                from sales.customer_search import apply_customer_search

                queryset = apply_customer_search(queryset, search)
            except Exception:
                # If search fails, return empty queryset rather than crashing
                queryset = queryset.none()

        queryset = apply_customer_location_filters(queryset, self.request.query_params)
        return queryset

    def list(self, request, *args, **kwargs):
        """
        List customers and the balance totals for the summary cards.

        Args:
            request: May include ``balance`` of ``wallet_debt``,
                ``wallet_credit``, or ``invoice``. Other list filters still
                apply. The totals
                ignore ``balance`` so the cards keep the full matching set.
            *args: Unused DRF args.
            **kwargs: Unused DRF kwargs.

        Returns:
            Response: Paginated customers plus ``balance_summary``. Wallet
            or invoice figures are zero when that display flag is off, and
            the matching filter is ignored. No writes.

        Raises:
            None beyond the view permissions. Anonymous callers are 401.
            Users without ``customers.view`` are 403.
        """
        from sales.customer_balance import (
            apply_customer_balance_filter,
            customer_balance_summary,
            normalize_balance_filter,
        )
        from sales.customer_module_settings import (
            customers_show_outstanding_balance,
            customers_show_wallet_balance,
        )

        queryset = self.filter_queryset(self.get_queryset())
        wallet_visible = customers_show_wallet_balance()
        invoice_visible = customers_show_outstanding_balance()
        summary = customer_balance_summary(
            queryset,
            include_wallet=wallet_visible,
            include_invoice=invoice_visible,
        )
        balance = normalize_balance_filter(
            request.query_params.get('balance'),
            wallet_visible=wallet_visible,
            invoice_visible=invoice_visible,
        )
        queryset = apply_customer_balance_filter(queryset, balance)
        page = self.paginate_queryset(queryset)
        if page is not None:
            serializer = self.get_serializer(page, many=True)
            response = self.get_paginated_response(serializer.data)
            response.data['balance_summary'] = summary
            return response
        serializer = self.get_serializer(queryset, many=True)
        return Response({'results': serializer.data, 'balance_summary': summary})

    @action(
        detail=False,
        methods=['get'],
        url_path='debt-summary',
        permission_classes=[IsAuthenticated, RequirePerm('debt_management', 'view')],
    )
    def debt_summary(self, request):
        """Dashboard cards + aging buckets for Debt Management."""
        from sales.customer_module_settings import customers_show_wallet_balance
        from sales.debt_management import build_debt_summary, serialize_debt_summary

        if not customers_show_wallet_balance():
            return self._feature_disabled_response('Wallet balance')
        return Response(serialize_debt_summary(build_debt_summary(user=request.user)))

    @action(
        detail=False,
        methods=['get'],
        url_path='debtors',
        permission_classes=[IsAuthenticated, RequirePerm('debt_management', 'view')],
    )
    def debtors(self, request):
        """Paginated customers with wallet debt (negative balance)."""
        from sales.customer_module_settings import customers_show_wallet_balance
        from sales.debt_management import list_debtors

        if not customers_show_wallet_balance():
            return self._feature_disabled_response('Wallet balance')
        try:
            page = int(request.query_params.get('page', 1))
        except (TypeError, ValueError):
            page = 1
        try:
            page_size = int(request.query_params.get('page_size', 25))
        except (TypeError, ValueError):
            page_size = 25
        results, count = list_debtors(
            search=request.query_params.get('search'),
            aging_bucket=request.query_params.get('aging_bucket') or None,
            ordering=request.query_params.get('ordering') or '-debt_amount',
            page=page,
            page_size=page_size,
            user=request.user,
        )
        return Response(
            {
                'count': count,
                'page': max(1, page),
                'page_size': min(100, max(1, page_size)),
                'results': results,
            }
        )

    @action(
        detail=False,
        methods=['get'],
        url_path='debtor-count',
        permission_classes=[IsAuthenticated, RequirePerm('debt_management', 'view')],
    )
    def debtor_count(self, request):
        """Lightweight count for nav badge."""
        from sales.customer_module_settings import customers_show_wallet_balance
        from sales.debt_management import debtor_count as count_debtors

        if not customers_show_wallet_balance():
            return Response({'count': 0})
        return Response({'count': count_debtors(user=request.user)})

    @action(
        detail=False,
        methods=['get'],
        url_path='debt-collections',
        permission_classes=[IsAuthenticated, RequirePerm('debt_management', 'view')],
    )
    def debt_collections(self, request):
        """Debt payments received on a given local day (who paid, how much)."""
        from sales.customer_module_settings import customers_show_wallet_balance
        from sales.debt_management import list_debt_collections, parse_collection_date

        if not customers_show_wallet_balance():
            return self._feature_disabled_response('Wallet balance')
        try:
            on_date = parse_collection_date(request.query_params.get('date'))
        except ValueError as exc:
            return Response({'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        try:
            page = int(request.query_params.get('page', 1))
        except (TypeError, ValueError):
            page = 1
        try:
            page_size = int(request.query_params.get('page_size', 50))
        except (TypeError, ValueError):
            page_size = 50
        payload = list_debt_collections(
            on_date=on_date, page=page, page_size=page_size, user=request.user,
        )
        return Response(payload)

    @action(
        detail=False,
        methods=['get'],
        url_path='payments-trail',
        permission_classes=[IsAuthenticated, RequirePerm('debt_management', 'payments_trail')],
    )
    def payments_trail(self, request):
        """
        Store-wide money-in trail with paid-towards targets and debt balancing.

        ``payment_method`` limits the page to one totals card. It is a method
        key of 0–32 letters, digits, or underscores. Blank returns every method.
        """
        from sales.customer_module_settings import customers_show_wallet_balance
        from sales.payments_trail import list_payments_trail

        if not customers_show_wallet_balance():
            return self._feature_disabled_response('Wallet balance')
        try:
            page = int(request.query_params.get('page', 1))
        except (TypeError, ValueError):
            page = 1
        try:
            page_size = int(request.query_params.get('page_size', 20))
        except (TypeError, ValueError):
            page_size = 20
        try:
            payload = list_payments_trail(
                kind=request.query_params.get('kind'),
                date_from=request.query_params.get('date_from'),
                date_to=request.query_params.get('date_to'),
                search=request.query_params.get('search'),
                mpesa_destination=request.query_params.get('mpesa_destination'),
                payment_method=request.query_params.get('payment_method'),
                page=page,
                page_size=page_size,
                user=request.user,
            )
        except ValueError as exc:
            return Response({'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(payload)

    @action(
        detail=False,
        methods=['get'],
        url_path='payments-trail/summary',
        permission_classes=[IsAuthenticated, RequirePerm('debt_management', 'payments_trail')],
    )
    def payments_trail_summary(self, request):
        """
        Totals for the selected Payments trail date range / filters.

        Requires ``sales.period_totals``. Roles with payments_trail can still
        list rows without this grant.
        """
        from sales.customer_module_settings import customers_show_wallet_balance
        from sales.payments_trail import summarize_payments_trail
        from sales.visibility import user_can_view_period_totals

        if not user_can_view_period_totals(request.user):
            return Response(
                {'error': 'You need the Period totals permission to calculate this total.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if not customers_show_wallet_balance():
            return self._feature_disabled_response('Wallet balance')
        try:
            payload = summarize_payments_trail(
                kind=request.query_params.get('kind'),
                date_from=request.query_params.get('date_from'),
                date_to=request.query_params.get('date_to'),
                search=request.query_params.get('search'),
                mpesa_destination=request.query_params.get('mpesa_destination'),
                user=request.user,
            )
        except ValueError as exc:
            return Response({'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(payload)

    @action(
        detail=False,
        methods=['get'],
        url_path='payments-trail/export',
        permission_classes=[IsAuthenticated, RequirePerm('debt_management', 'payments_trail')],
    )
    def payments_trail_export(self, request):
        """
        Excel download of Payments trail money-in for the current filters.

        ``payment_method`` uses the same key as the list, so a clicked card
        downloads only those payments.
        """
        from sales.customer_module_settings import customers_show_wallet_balance
        from sales.module_settings import sales_payments_trail_export_enabled
        from sales.payments_trail import build_payments_trail_export
        from sales.payments_trail_export import payments_trail_export_response

        if not customers_show_wallet_balance():
            return self._feature_disabled_response('Wallet balance')
        if not sales_payments_trail_export_enabled():
            return Response(
                {
                    'error': (
                        'Payments trail Excel is disabled for this package. '
                        'Enable Sales → Payments trail Excel in Module Settings.'
                    )
                },
                status=status.HTTP_403_FORBIDDEN,
            )
        try:
            payload = build_payments_trail_export(
                kind=request.query_params.get('kind'),
                date_from=request.query_params.get('date_from'),
                date_to=request.query_params.get('date_to'),
                search=request.query_params.get('search'),
                mpesa_destination=request.query_params.get('mpesa_destination'),
                payment_method=request.query_params.get('payment_method'),
                user=request.user,
            )
        except ValueError as exc:
            return Response({'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        response = payments_trail_export_response(
            request,
            payload,
            title='Payments trail',
            slug='payments-trail',
        )
        if response is None:
            return Response(
                {'error': 'Use format=xlsx.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return response

    @action(detail=True, methods=['get'], url_path='detail')
    def lifetime_detail(self, request, pk=None):
        """Lifetime customer profile: standing, orders, and debt/payment trail."""
        from sales.customer_detail import get_customer_detail

        # Enforce Field Sales ownership via get_queryset visibility filters.
        self.get_object()

        try:
            orders_page = int(request.query_params.get('orders_page', 1))
        except (TypeError, ValueError):
            orders_page = 1
        try:
            orders_page_size = int(request.query_params.get('orders_page_size', 25))
        except (TypeError, ValueError):
            orders_page_size = 25
        try:
            ledger_page = int(request.query_params.get('ledger_page', 1))
        except (TypeError, ValueError):
            ledger_page = 1
        try:
            ledger_page_size = int(request.query_params.get('ledger_page_size', 50))
        except (TypeError, ValueError):
            ledger_page_size = 50

        try:
            payload = get_customer_detail(
                customer_id=int(pk),
                orders_page=orders_page,
                orders_page_size=orders_page_size,
                ledger_page=ledger_page,
                ledger_page_size=ledger_page_size,
                orders_ordering=request.query_params.get('orders_ordering'),
                ledger_ordering=request.query_params.get('ledger_ordering'),
                base_sales_queryset=SaleService().build_queryset({}, request=request),
            )
        except (LookupError, Customer.DoesNotExist):
            return Response({'error': 'Customer not found.'}, status=status.HTTP_404_NOT_FOUND)
        except (TypeError, ValueError):
            return Response({'error': 'Invalid customer id.'}, status=status.HTTP_400_BAD_REQUEST)
        return Response(payload)

    @action(detail=True, methods=['get'], url_path='wallet-transactions')
    def wallet_transactions(self, request, pk=None):
        from sales.customer_module_settings import customers_show_wallet_balance
        from sales.customer_detail import serialize_ledger_entry

        if not customers_show_wallet_balance():
            return self._feature_disabled_response('Wallet balance')
        customer = self.get_object()
        limit = min(int(request.query_params.get('limit', 50)), 100)
        transactions = (
            CustomerWalletTransaction.objects.filter(customer=customer)
            .exclude(source_type='other')
            .select_related('sale', 'created_by')
            .order_by('-created_at')[:limit]
        )
        # Prefer rich debt-trail rows; keep list shape for existing clients.
        return Response([serialize_ledger_entry(txn) for txn in transactions])

    @transaction.atomic
    @action(
        detail=True,
        methods=['post'],
        url_path='receive-wallet-payment',
        permission_classes=[IsAuthenticated, RequirePerm('debt_management', 'update')],
    )
    def receive_wallet_payment(self, request, pk=None):
        """
        Record a debt collection (or queue it for manager approval).

        Always returns JSON — never HTML 500 from a dirty atomic block — so the
        mobile app can show the real error instead of a generic fallback.
        """
        from sales.customer_module_settings import (
            customers_enable_wallet_payment,
            customers_show_wallet_balance,
        )

        if not customers_show_wallet_balance():
            return self._feature_disabled_response('Wallet balance')
        if not customers_enable_wallet_payment():
            return self._feature_disabled_response('Recording wallet payments')

        def _validation_response(exc):
            transaction.set_rollback(True)
            payload = getattr(exc, 'message_dict', None) or {
                'error': validation_error_message(exc)
            }
            return Response(payload, status=status.HTTP_400_BAD_REQUEST)

        try:
            customer = self.get_object()
            serializer = ReceiveWalletPaymentSerializer(data=request.data)
            serializer.is_valid(raise_exception=True)
            data = serializer.validated_data
            from approvals.permissions import user_can_check
            from approvals.registry import ACTION_DEBT_COLLECTION
            from approvals.serializers import PendingChangeSerializer
            from sales.debt_collection_approval import queue_debt_collection
            from sales.debt_management import ensure_wallet_matches_unpaid_sales
            from sales.debt_receipt_photo import save_pending_debt_receipt_photo

            # Underpaid POS sales must sit on the wallet before a settlement credit.
            ensure_wallet_matches_unpaid_sales(customer, user=request.user)
            customer.refresh_from_db()

            receipt_image = data.get('receipt_image')
            occurred_at = data.get('occurred_at')
            resubmit_of = data.get('resubmit_of')

            if resubmit_of is not None:
                from approvals.models import PendingChange
                from sales.debt_collection_approval import resubmit_debt_collection

                try:
                    change = PendingChange.objects.get(pk=int(resubmit_of))
                except (PendingChange.DoesNotExist, TypeError, ValueError):
                    return Response(
                        {'error': 'Returned collection not found.'},
                        status=status.HTTP_404_NOT_FOUND,
                    )
                receipt_path = ''
                if receipt_image is not None:
                    try:
                        receipt_path = save_pending_debt_receipt_photo(receipt_image)
                    except ValidationError as exc:
                        return _validation_response(exc)
                try:
                    pending = resubmit_debt_collection(
                        request,
                        change,
                        customer,
                        amount=data['amount'],
                        payment_method=data['payment_method'],
                        reference=data.get('reference', ''),
                        notes=data.get('notes', ''),
                        payer_name=data.get('payer_name', ''),
                        payer_phone=data.get('payer_phone', ''),
                        mpesa_destination=data.get('mpesa_destination', ''),
                        occurred_at=occurred_at,
                        receipt_image_path=receipt_path,
                    )
                except ValidationError as exc:
                    return _validation_response(exc)
                return Response(
                    {
                        'message': (
                            'Corrected debt collection sent back for manager approval — '
                            'the customer wallet stays unchanged until it is approved.'
                        ),
                        'pending_change': PendingChangeSerializer(pending).data,
                        'wallet_balance': str(customer.wallet_balance),
                    },
                    status=status.HTTP_202_ACCEPTED,
                )

            if not user_can_check(request.user, ACTION_DEBT_COLLECTION):
                receipt_path = ''
                if receipt_image is not None:
                    try:
                        receipt_path = save_pending_debt_receipt_photo(receipt_image)
                    except ValidationError as exc:
                        return _validation_response(exc)
                try:
                    pending = queue_debt_collection(
                        request,
                        customer,
                        amount=data['amount'],
                        payment_method=data['payment_method'],
                        reference=data.get('reference', ''),
                        notes=data.get('notes', ''),
                        payer_name=data.get('payer_name', ''),
                        payer_phone=data.get('payer_phone', ''),
                        mpesa_destination=data.get('mpesa_destination', ''),
                        occurred_at=occurred_at,
                        receipt_image_path=receipt_path,
                    )
                except ValidationError as exc:
                    return _validation_response(exc)
                return Response(
                    {
                        'message': (
                            'Debt collection submitted for manager approval — '
                            'the customer wallet stays unchanged until it is approved.'
                        ),
                        'pending_change': PendingChangeSerializer(pending).data,
                        'wallet_balance': str(customer.wallet_balance),
                    },
                    status=status.HTTP_202_ACCEPTED,
                )

            service = CustomerService()
            try:
                txn = service.record_wallet_payment(
                    customer=customer,
                    amount=data['amount'],
                    payment_method=data['payment_method'],
                    reference=data.get('reference', ''),
                    notes=data.get('notes', ''),
                    user=request.user if request.user.is_authenticated else None,
                    payer_name=data.get('payer_name', ''),
                    payer_phone=data.get('payer_phone', ''),
                    mpesa_destination=data.get('mpesa_destination', ''),
                    occurred_at=occurred_at,
                    receipt_image=receipt_image,
                )
            except ValidationError as exc:
                return _validation_response(exc)
            customer.refresh_from_db()
            try:
                from utils.audit_events import log_debt_settlement_posted

                log_debt_settlement_posted(
                    request,
                    customer=customer,
                    txn=txn,
                    amount=data['amount'],
                    payment_method=data['payment_method'],
                    reference=data.get('reference', ''),
                    via='direct',
                )
            except Exception:
                pass
            return Response(
                {
                    'transaction': CustomerWalletTransactionSerializer(
                        txn, context={'request': request}
                    ).data,
                    'wallet_balance': str(customer.wallet_balance),
                },
                status=status.HTTP_201_CREATED,
            )
        except serializers.ValidationError:
            raise
        except ValidationError as exc:
            return _validation_response(exc)
        except Exception as e:
            logger.error('Error recording wallet payment: %s', e, exc_info=True)
            transaction.set_rollback(True)
            return Response(
                {
                    'error': (
                        f'Failed to record payment: '
                        f'{str(e) or e.__class__.__name__}'
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(
        detail=False,
        methods=['get'],
        url_path=r'wallet-settlements/(?P<txn_id>[0-9]+)',
        permission_classes=[
            IsAuthenticated,
            RequirePerm('debt_management', 'view'),
        ],
    )
    def wallet_settlement_detail(self, request, txn_id=None):
        """
        Full detail for one posted debt collection (proof, payer, till/bank).

        Used by the payment detail dialog after a settlement is received.
        """
        from sales.customer_module_settings import customers_show_wallet_balance
        from sales.models import CustomerWalletTransaction
        from sales.payments_trail import get_wallet_settlement_detail

        if not customers_show_wallet_balance():
            return self._feature_disabled_response('Wallet balance')
        try:
            payload = get_wallet_settlement_detail(int(txn_id), user=request.user)
        except CustomerWalletTransaction.DoesNotExist:
            return Response(
                {'error': 'Settlement not found.'},
                status=status.HTTP_404_NOT_FOUND,
            )
        except PermissionError:
            return Response(
                {'error': 'You cannot view this settlement.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        except (TypeError, ValueError):
            return Response(
                {'error': 'Invalid settlement id.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response(payload)

    @transaction.atomic
    @action(
        detail=False,
        methods=['patch'],
        url_path=r'wallet-settlements/(?P<txn_id>[0-9]+)/amount',
        permission_classes=[
            IsAuthenticated,
            # Explicit debt_management.correct only — not bare Django is_staff.
            RequirePerm('debt_management', 'correct'),
        ],
    )
    def correct_wallet_settlement_amount(self, request, txn_id=None):
        """
        Admin-only: edit cash collected on a posted debt settlement.

        Body:
            amount (required) — new collection amount (>= 0.01).
            reason (optional) — short note for audit.
        """
        from sales.customer_module_settings import customers_show_wallet_balance
        from sales.debt_settlement_correction import correct_debt_settlement_amount

        if not customers_show_wallet_balance():
            return self._feature_disabled_response('Wallet balance')

        serializer = CorrectDebtSettlementAmountSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        try:
            existing = CustomerWalletTransaction.objects.get(pk=txn_id)
        except CustomerWalletTransaction.DoesNotExist:
            return Response(
                {'error': 'Settlement not found.'},
                status=status.HTTP_404_NOT_FOUND,
            )
        old_amount = existing.amount

        try:
            txn = correct_debt_settlement_amount(
                txn_id=int(txn_id),
                new_amount=data['amount'],
                user=request.user,
                reason=data.get('reason', ''),
            )
        except CustomerWalletTransaction.DoesNotExist:
            return Response(
                {'error': 'Settlement not found.'},
                status=status.HTTP_404_NOT_FOUND,
            )
        except ValidationError as exc:
            return Response(
                {'error': validation_error_message(exc)},
                status=status.HTTP_400_BAD_REQUEST,
            )

        customer = txn.customer
        customer.refresh_from_db()
        try:
            from utils.audit_events import log_debt_settlement_corrected

            log_debt_settlement_corrected(
                request,
                customer=customer,
                txn=txn,
                old_amount=old_amount,
                new_amount=data['amount'],
                reason=data.get('reason', ''),
            )
        except Exception:
            pass
        return Response(
            {
                'transaction': CustomerWalletTransactionSerializer(txn).data,
                'wallet_balance': str(customer.wallet_balance),
                'old_amount': str(old_amount),
                'new_amount': str(data['amount']),
            }
        )

    @transaction.atomic
    @action(
        detail=False,
        methods=['post'],
        url_path=r'wallet-settlements/(?P<txn_id>[0-9]+)/transfer-customer',
        permission_classes=[
            IsAuthenticated,
            RequirePerm('debt_management', 'correct'),
        ],
    )
    def transfer_wallet_settlement_customer(self, request, txn_id=None):
        """
        Move a posted debt repayment onto the customer who actually paid.

        Body:
            customer_id (required) — active customer id, 1–2^31-1.
            move_sales (optional) — also move the sales this repayment paid.
            reason (optional) — note, 0–200 characters.

        The response has wallet balances and sale ids. It does not include
        phone numbers.
        """
        from sales.customer_module_settings import (
            customers_show_wallet_balance,
            customers_transfer_customer_on_collection_enabled,
        )
        from sales.debt_settlement_correction import transfer_debt_settlement_customer

        if not customers_show_wallet_balance():
            return self._feature_disabled_response('Wallet balance')
        if not customers_transfer_customer_on_collection_enabled():
            return self._feature_disabled_response('Moving a repayment to another customer')

        serializer = TransferDebtSettlementCustomerSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            result = transfer_debt_settlement_customer(
                txn_id=int(txn_id),
                target_customer_id=data['customer_id'],
                user=request.user,
                reason=data.get('reason', ''),
                move_sales=bool(data.get('move_sales')),
                send_sms=bool(data.get('send_sms')),
            )
        except CustomerWalletTransaction.DoesNotExist:
            return Response(
                {'error': 'Settlement not found.'},
                status=status.HTTP_404_NOT_FOUND,
            )
        except ValidationError as exc:
            return Response(
                {'error': validation_error_message(exc)},
                status=status.HTTP_400_BAD_REQUEST,
            )

        txn = result['transaction']
        source = result['from_customer']
        target = result['to_customer']
        try:
            from utils.audit_events import log_debt_settlement_transferred

            log_debt_settlement_transferred(
                request,
                txn=txn,
                from_customer=source,
                to_customer=target,
                moved_sale_ids=result['moved_sale_ids'],
                reason=data.get('reason', ''),
            )
        except Exception:
            pass
        return Response(
            {
                'transaction': CustomerWalletTransactionSerializer(txn).data,
                'from_customer_id': source.id,
                'to_customer_id': target.id,
                'from_customer_name': source.name,
                'to_customer_name': target.name,
                'from_wallet_balance': str(source.wallet_balance),
                'to_wallet_balance': str(target.wallet_balance),
                'moved_sale_ids': result['moved_sale_ids'],
                'sms_sent': bool(result.get('sms_sent')),
            }
        )


class InvoiceViewSet(AuditedModelViewSetMixin, viewsets.ModelViewSet):
    queryset = Invoice.objects.all().select_related('sale', 'created_by').prefetch_related(
        'items__product', 'items__variant', 'payments'
    )
    serializer_class = InvoiceSerializer
    permission_classes = [IsAuthenticated, INVOICES_PERMS]
    audit_module = 'invoicing'
    # Invoices are part of the audit trail - never deletable via the API.
    http_method_names = ['get', 'post', 'put', 'patch', 'head', 'options']
    ordering = ['-created_at']
    ordering_aliases = {'name': 'customer_name', 'saved': 'created_at'}
    
    def get_queryset(self):
        queryset = Invoice.objects.all().select_related('sale', 'created_by', 'branch').prefetch_related(
            'items__product', 'items__variant', 'payments__recorded_by'
        )
        
        # Filter by branch if specified (skip if show_all is true)
        show_all = self.request.query_params.get('show_all', 'false').lower() == 'true'
        branch_id = self.request.query_params.get('branch_id', None)
        
        if not show_all:
            if not branch_id:
                # Try to get from current branch
                current_branch = get_current_branch(self.request)
                if current_branch:
                    branch_id = current_branch.id
            
            if branch_id:
                queryset = queryset.filter(branch_id=branch_id)
        
        status_filter = self.request.query_params.get('status', None)
        date_from = self.request.query_params.get('date_from', None)
        date_to = self.request.query_params.get('date_to', None)
        search = self.request.query_params.get('search', None)
        overdue = self.request.query_params.get('overdue', None)
        
        if status_filter:
            queryset = queryset.filter(status=status_filter)
        if date_from:
            queryset = queryset.filter(created_at__gte=date_from)
        if date_to:
            queryset = queryset.filter(created_at__lte=date_to)
        if overdue == 'true':
            queryset = queryset.filter(status='overdue')
        if search:
            queryset = queryset.filter(
                Q(invoice_number__icontains=search) |
                Q(customer_name__icontains=search) |
                Q(customer_email__icontains=search) |
                Q(customer_phone__icontains=search)
            )
        
        return queryset
    
    @transaction.atomic
    def create(self, request, *args, **kwargs):
        """Create an invoice from a sale or manually"""
        from sales.invoicing_access import invoice_creation_allowed

        if not invoice_creation_allowed():
            return Response(
                {'error': 'Invoice creation is disabled in module settings.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        serializer = InvoiceCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        
        sale_id = serializer.validated_data.get('sale_id', None)
        
        if sale_id:
            # Create invoice from sale
            try:
                sale = Sale.objects.get(id=sale_id)
            except Sale.DoesNotExist:
                return Response(
                    {'error': 'Sale not found'},
                    status=status.HTTP_404_NOT_FOUND
                )
            
            # Check if invoice already exists for this sale
            if Invoice.objects.filter(sale=sale).exists():
                return Response(
                    {'error': 'Invoice already exists for this sale'},
                    status=status.HTTP_400_BAD_REQUEST
                )
            
            customer_id = serializer.validated_data.get('customer_id', None)
            customer = None
            if customer_id:
                try:
                    customer = Customer.objects.get(id=customer_id, is_active=True)
                except Customer.DoesNotExist:
                    return Response(
                        {'error': 'Customer not found'},
                        status=status.HTTP_404_NOT_FOUND
                    )
            
            customer_name = serializer.validated_data.get('customer_name', '')
            customer_email = serializer.validated_data.get('customer_email', '')
            customer_phone = serializer.validated_data.get('customer_phone', '')
            customer_address = serializer.validated_data.get('customer_address', '')
            due_date = serializer.validated_data.get('due_date', None)
            notes = serializer.validated_data.get('notes', '')
            
            # Use customer details if customer is provided
            if customer:
                customer_name = customer.name
                customer_email = customer.email
                customer_phone = customer.phone
                customer_address = customer.address
            
            # Get sale items before creating invoice to ensure they exist
            sale_items = sale.items.all()
            if not sale_items.exists():
                return Response(
                    {'error': 'Cannot create invoice from a sale with no items'},
                    status=status.HTTP_400_BAD_REQUEST
                )
            
            # Get branch from sale or current branch
            branch = sale.branch if sale.branch else get_current_branch(request)
            
            invoice = Invoice.objects.create(
                sale=sale,
                branch=branch,
                customer=customer,
                customer_name=customer_name,
                customer_email=customer_email,
                customer_phone=customer_phone,
                customer_address=customer_address,
                subtotal=sale.subtotal,
                tax_amount=sale.tax_amount,
                discount_amount=sale.discount_amount,
                total=sale.total,
                due_date=due_date,
                issued_date=timezone.now().date(),
                status='sent',
                created_by=request.user,
                notes=notes
            )
            
            # Create invoice items from sale items - ensure all items are copied
            for sale_item in sale_items:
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
        else:
            # Create invoice manually
            customer_id = serializer.validated_data.get('customer_id', None)
            customer = None
            if customer_id:
                try:
                    customer = Customer.objects.get(id=customer_id, is_active=True)
                except Customer.DoesNotExist:
                    return Response(
                        {'error': 'Customer not found'},
                        status=status.HTTP_404_NOT_FOUND
                    )
            
            items_data = serializer.validated_data.get('items', [])
            
            # Validate that invoice has at least one item
            if not items_data or len(items_data) == 0:
                return Response(
                    {'error': 'An invoice must have at least one item'},
                    status=status.HTTP_400_BAD_REQUEST
                )
            
            subtotal = Decimal(str(serializer.validated_data['subtotal']))
            tax_amount = Decimal(str(serializer.validated_data.get('tax_amount', 0)))
            discount_amount = Decimal(str(serializer.validated_data.get('discount_amount', 0)))
            total = subtotal + tax_amount - discount_amount
            
            # Use customer details if customer is provided
            customer_name = serializer.validated_data.get('customer_name', '')
            customer_email = serializer.validated_data.get('customer_email', '')
            customer_phone = serializer.validated_data.get('customer_phone', '')
            customer_address = serializer.validated_data.get('customer_address', '')
            
            if customer:
                customer_name = customer.name
                customer_email = customer.email
                customer_phone = customer.phone
                customer_address = customer.address
            
            # Get current branch
            current_branch = get_current_branch(request)
            branch_id = serializer.validated_data.get('branch_id', None)
            if branch_id:
                from settings.models import Branch
                try:
                    branch = Branch.objects.get(id=branch_id, is_active=True)
                except Branch.DoesNotExist:
                    branch = current_branch
            else:
                branch = current_branch
            
            invoice = Invoice.objects.create(
                branch=branch,
                customer=customer,
                customer_name=customer_name,
                customer_email=customer_email,
                customer_phone=customer_phone,
                customer_address=customer_address,
                subtotal=subtotal,
                tax_amount=tax_amount,
                discount_amount=discount_amount,
                total=total,
                due_date=serializer.validated_data.get('due_date', None),
                issued_date=timezone.now().date(),
                status='draft',
                created_by=request.user,
                notes=serializer.validated_data.get('notes', '')
            )
            
            from sales.invoice_items import normalize_invoice_items, resolve_product_id

            items_data = normalize_invoice_items(items_data)

            # Create invoice items - validate each item
            created_items = []
            for item_data in items_data:
                product_id = resolve_product_id(item_data)
                if not product_id:
                    return Response(
                        {'error': 'Each invoice item must have a product_id'},
                        status=status.HTTP_400_BAD_REQUEST
                    )
                
                variant_id = item_data.get('variant_id', None)
                quantity = item_data.get('quantity', 1)
                if quantity <= 0:
                    return Response(
                        {'error': 'Invoice item quantity must be greater than 0'},
                        status=status.HTTP_400_BAD_REQUEST
                    )
                
                unit_price = Decimal(str(item_data.get('unit_price', 0)))
                if unit_price < 0:
                    return Response(
                        {'error': 'Invoice item unit price cannot be negative'},
                        status=status.HTTP_400_BAD_REQUEST
                    )
                
                description = item_data.get('description', '')
                
                try:
                    product = get_operational_product(product_id)
                except Product.DoesNotExist:
                    return Response(
                        {'error': f'Product with id {product_id} not found or is inactive'},
                        status=status.HTTP_404_NOT_FOUND
                    )
                
                variant = None
                if variant_id:
                    try:
                        variant = get_operational_variant(variant_id, product)
                    except ProductVariant.DoesNotExist:
                        return Response(
                            {'error': f'Variant with id {variant_id} not found or is inactive for product {product.name}'},
                            status=status.HTTP_404_NOT_FOUND
                        )
                
                invoice_item = InvoiceItem.objects.create(
                    invoice=invoice,
                    product=product,
                    variant=variant,
                    size=variant.size if variant else None,
                    color=variant.color if variant else None,
                    quantity=quantity,
                    unit_price=unit_price,
                    subtotal=quantity * unit_price,
                    description=description
                )
                created_items.append(invoice_item)
            
            # Verify that at least one item was created
            if not created_items:
                invoice.delete()  # Rollback invoice creation
                return Response(
                    {'error': 'Failed to create invoice items. Please check your items data.'},
                    status=status.HTTP_400_BAD_REQUEST
                )
        
        # Accounting: draft invoices do not post until sent (settlement is via payments).
        response_serializer = InvoiceSerializer(invoice)
        return Response(response_serializer.data, status=status.HTTP_201_CREATED)
    
    @action(detail=True, methods=['post'])
    def send(self, request, pk=None):
        """Mark invoice as sent and recognize receivable in accounting."""
        from sales.invoicing_access import invoice_tracking_allowed

        if not invoice_tracking_allowed():
            return Response(
                {'error': 'Invoice tracking is disabled in module settings.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        invoice = self.get_object()
        if invoice.status == 'draft':
            invoice.status = 'sent'
            invoice.save()
            if not invoice.sale:
                try:
                    from accounting.views import create_invoice_journal_entry

                    create_invoice_journal_entry(invoice)
                except Exception as e:
                    logger.error(f"Error creating journal entry for invoice: {e}")
        return Response(InvoiceSerializer(invoice).data)
    
    @action(detail=True, methods=['get'])
    def statistics(self, request, pk=None):
        """Get invoice statistics"""
        invoice = self.get_object()
        return Response({
            'total': float(invoice.total),
            'amount_paid': float(invoice.amount_paid),
            'balance': float(invoice.balance),
            'payment_percentage': float(invoice.payment_percentage),
            'is_fully_paid': invoice.is_fully_paid,
            'is_overdue': invoice.is_overdue,
            'payments_count': invoice.payments.count()
        })
    
    @action(detail=True, methods=['get'])
    def download_pdf(self, request, pk=None):
        """Download invoice as PDF"""
        invoice = self.get_object()
        try:
            pdf_buffer = create_invoice_pdf(invoice)
        except Exception as e:
            logger.exception('Invoice PDF generation failed for %s', invoice.invoice_number)
            return Response(
                {'error': f'Could not generate PDF: {e}'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        response = HttpResponse(pdf_buffer.read(), content_type='application/pdf')
        response['Content-Disposition'] = (
            f'attachment; filename="Invoice_{invoice.invoice_number}.pdf"'
        )
        return response


class PaymentViewSet(AuditedModelViewSetMixin, viewsets.ModelViewSet):
    queryset = Payment.objects.all().select_related('invoice', 'recorded_by')
    serializer_class = PaymentSerializer
    permission_classes = [IsAuthenticated, PAYMENTS_PERMS]
    audit_module = 'invoicing'
    # Payments are immutable financial events - never mutable via the API.
    http_method_names = ['get', 'post', 'head', 'options']
    ordering = ['-payment_date', '-created_at']
    
    def get_queryset(self):
        queryset = Payment.objects.all().select_related('invoice', 'recorded_by')
        invoice_id = self.request.query_params.get('invoice', None)
        date_from = self.request.query_params.get('date_from', None)
        date_to = self.request.query_params.get('date_to', None)
        
        if invoice_id:
            queryset = queryset.filter(invoice_id=invoice_id)
        if date_from:
            queryset = queryset.filter(payment_date__gte=date_from)
        if date_to:
            queryset = queryset.filter(payment_date__lte=date_to)
        
        return queryset
    
    @transaction.atomic
    def create(self, request, *args, **kwargs):
        """Create a payment against an invoice (settlement)."""
        from sales.invoicing_access import payment_tracking_allowed

        if not payment_tracking_allowed():
            return Response(
                {'error': 'Payment tracking is disabled in module settings.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        payload = dict(request.data)
        if 'invoice' in payload and 'invoice_id' not in payload:
            payload['invoice_id'] = payload['invoice']

        serializer = PaymentCreateSerializer(data=payload)
        serializer.is_valid(raise_exception=True)
        
        invoice_id = serializer.validated_data['invoice_id']
        amount = Decimal(str(serializer.validated_data['amount']))
        
        try:
            invoice = Invoice.objects.get(id=invoice_id)
        except Invoice.DoesNotExist:
            return Response(
                {'error': 'Invoice not found'},
                status=status.HTTP_404_NOT_FOUND
            )
        
        if amount <= 0:
            return Response(
                {'error': 'Payment amount must be greater than zero.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Check if payment exceeds balance (partial payments allowed)
        if amount > invoice.balance:
            return Response(
                {'error': f'Payment amount ({amount}) exceeds invoice balance ({invoice.balance})'},
                status=status.HTTP_400_BAD_REQUEST
            )
        
        # Create payment
        payment = Payment.objects.create(
            invoice=invoice,
            amount=amount,
            payment_method=serializer.validated_data.get('payment_method', 'cash'),
            payment_date=serializer.validated_data.get('payment_date', timezone.now().date()),
            reference=serializer.validated_data.get('reference', ''),
            notes=serializer.validated_data.get('notes', ''),
            recorded_by=request.user
        )
        
        # Invoice amount_paid and status will be updated automatically via save() method
        
        # Create journal entry for payment
        try:
            from accounting.views import create_payment_journal_entry
            create_payment_journal_entry(payment)
        except Exception as e:
            logger.error(f"Error creating journal entry for payment: {e}")
        
        response_serializer = PaymentSerializer(payment)
        return Response(response_serializer.data, status=status.HTTP_201_CREATED)
