"""
Thin HTTP API for warehouse Store stock and two-count transfers.

Every endpoint requires the Store module on (fail-closed) and a store
permission. Shop request/send/receive/return also require Shop/sales on.
"""

from django.core.exceptions import ValidationError
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import BasePermission, IsAuthenticated
from rest_framework.response import Response

from accounts.permissions import RequirePermPerAction
from store.access import (
    shop_module_enabled,
    store_feature_enabled,
    store_module_enabled,
    store_shop_flow_enabled,
)
from store.models import StoreTransfer
from store.serializers import (
    StoreAdjustSerializer,
    StoreCountSerializer,
    StoreMovementSerializer,
    StoreReceiveSerializer,
    StoreSettleSerializer,
    StoreTransferCreateSerializer,
    StoreTransferSerializer,
)
from store.services import StoreService


class RequireStoreModuleEnabled(BasePermission):
    """Fail-closed Store module gate. Missing settings row means off."""

    message = 'The Store module is turned off.'

    def has_permission(self, request, view):
        return store_module_enabled()


STORE_PERMS = RequirePermPerAction('store', {
    'list': 'view',
    'retrieve': 'view',
    'stock': 'view',
    'catalog': 'view',
    'transfers': 'view',
    'movements': 'view',
    'report': 'view',
    'receive': 'receive',
    'adjust': 'adjust',
    'request_goods': 'request',
    'send': 'count',
    'store_count': 'count',
    'store_approve': 'count',
    'shop_count': 'confirm',
    'shop_confirm': 'confirm',
    'start_return': 'confirm',
    'shop_count_out': 'confirm',
    'shop_confirm_out': 'confirm',
    'store_count_in': 'count',
    'store_confirm_in': 'count',
    'settle': 'manage',
})


def _error(exc) -> Response:
    if isinstance(exc, StoreTransfer.DoesNotExist):
        return Response({'error': 'Document not found.'}, status=status.HTTP_404_NOT_FOUND)
    if getattr(exc, 'message_dict', None):
        return Response(exc.message_dict, status=status.HTTP_400_BAD_REQUEST)
    messages = getattr(exc, 'messages', None) or [str(exc)]
    return Response({'error': messages[0]}, status=status.HTTP_400_BAD_REQUEST)


def _feature_off(label: str) -> Response:
    return Response(
        {'error': f'{label} is turned off.'},
        status=status.HTTP_403_FORBIDDEN,
    )


class StoreViewSet(viewsets.ViewSet):
    """Warehouse Store API under ``/api/store/``."""

    permission_classes = [IsAuthenticated, RequireStoreModuleEnabled, STORE_PERMS]

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.service = StoreService()

    def list(self, request):
        """GET ``/api/store/`` lists Store stock."""
        return self.stock(request)

    @action(detail=False, methods=['get'])
    def stock(self, request):
        """On-hand warehouse lines with store, in transit, and shop qty."""
        if not store_feature_enabled('store_stock'):
            return _feature_off('Store stock')
        data = self.service.list_stock(
            search=request.query_params.get('search', ''),
            page=request.query_params.get('page', 1),
            page_size=request.query_params.get('page_size', 50),
        )
        return Response(data)

    @action(detail=False, methods=['get'])
    def catalog(self, request):
        """
        Shop catalog lines Store can use.

        Names, SKUs, and variants come from Products. Store does not keep
        dummy or warehouse-only products.
        """
        data = self.service.list_catalog(
            search=request.query_params.get('search', ''),
            page=request.query_params.get('page', 1),
            page_size=request.query_params.get('page_size', 200),
        )
        return Response(data)

    @action(detail=False, methods=['post'])
    def receive(self, request):
        """Receive a purchase or opening count into Store."""
        if not store_feature_enabled('store_receive'):
            return _feature_off('Receive into store')
        serializer = StoreReceiveSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            movement = self.service.receive(
                **serializer.validated_data,
                user=request.user,
                request=request,
            )
        except ValidationError as exc:
            return _error(exc)
        return Response(StoreMovementSerializer(movement).data, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=['post'])
    def adjust(self, request):
        """Signed Store quantity adjustment."""
        if not store_feature_enabled('store_stock'):
            return _feature_off('Store stock')
        serializer = StoreAdjustSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            movement = self.service.adjust(
                **serializer.validated_data,
                user=request.user,
                request=request,
            )
        except ValidationError as exc:
            return _error(exc)
        return Response(StoreMovementSerializer(movement).data, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=['get'])
    def transfers(self, request):
        """List transfer documents. Optional ``status`` and ``kind`` filters."""
        qs = StoreTransfer.objects.select_related('created_by').prefetch_related(
            'lines__product', 'lines__variant__size', 'lines__variant__color',
        )
        status_filter = request.query_params.get('status')
        kind = request.query_params.get('kind')
        if status_filter:
            qs = qs.filter(status=status_filter)
        if kind:
            qs = qs.filter(kind=kind)
        return Response(StoreTransferSerializer(qs[:200], many=True).data)

    def retrieve(self, request, pk=None):
        """One transfer document."""
        try:
            transfer = StoreTransfer.objects.select_related('created_by').prefetch_related(
                'lines__product', 'lines__variant__size', 'lines__variant__color',
            ).get(pk=pk)
        except StoreTransfer.DoesNotExist:
            return Response({'error': 'Document not found.'}, status=status.HTTP_404_NOT_FOUND)
        return Response(StoreTransferSerializer(transfer).data)

    def _create_flow(self, request, *, feature, shop_flow, method):
        if shop_flow:
            if not store_shop_flow_enabled(feature):
                return _feature_off('Store and shop flow')
        elif not store_feature_enabled(feature):
            return _feature_off('Store feature')
        serializer = StoreTransferCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            transfer = method(
                lines=serializer.validated_data['lines'],
                notes=serializer.validated_data.get('notes', ''),
                user=request.user,
                request=request,
            )
        except ValidationError as exc:
            return _error(exc)
        return Response(StoreTransferSerializer(transfer).data, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=['post'], url_path='request')
    def request_goods(self, request):
        """Shop requests goods from Store."""
        return self._create_flow(
            request,
            feature='store_requests',
            shop_flow=True,
            method=self.service.create_request,
        )

    @action(detail=False, methods=['post'])
    def send(self, request):
        """Store starts a send with no request."""
        return self._create_flow(
            request,
            feature='store_dispatch',
            shop_flow=True,
            method=self.service.create_send,
        )

    @action(detail=False, methods=['post'], url_path='return')
    def start_return(self, request):
        """Shop starts a return of slow stock."""
        return self._create_flow(
            request,
            feature='store_returns',
            shop_flow=True,
            method=self.service.create_return,
        )

    def _run_transfer(self, request, pk, fn, *, shop_flow=False, count=False):
        if shop_flow and not shop_module_enabled():
            return _feature_off('Shop')
        try:
            if count:
                serializer = StoreCountSerializer(data=request.data)
                serializer.is_valid(raise_exception=True)
                transfer = fn(
                    int(pk),
                    counts=serializer.validated_data['counts'],
                    user=request.user,
                    request=request,
                )
            else:
                transfer = fn(int(pk), user=request.user, request=request)
        except (ValidationError, StoreTransfer.DoesNotExist) as exc:
            return _error(exc)
        transfer = StoreTransfer.objects.select_related('created_by').prefetch_related(
            'lines__product', 'lines__variant__size', 'lines__variant__color',
        ).get(pk=transfer.pk)
        return Response(StoreTransferSerializer(transfer).data)

    @action(detail=True, methods=['post'], url_path='store-count')
    def store_count(self, request, pk=None):
        if not store_shop_flow_enabled('store_dispatch') and not store_shop_flow_enabled('store_requests'):
            return _feature_off('Count and approve')
        return self._run_transfer(request, pk, self.service.store_count, shop_flow=True, count=True)

    @action(detail=True, methods=['post'], url_path='store-approve')
    def store_approve(self, request, pk=None):
        if not store_shop_flow_enabled('store_dispatch') and not store_shop_flow_enabled('store_requests'):
            return _feature_off('Count and approve')
        return self._run_transfer(request, pk, self.service.store_approve, shop_flow=True)

    @action(detail=True, methods=['post'], url_path='shop-count')
    def shop_count(self, request, pk=None):
        if not store_shop_flow_enabled('store_dispatch') and not store_shop_flow_enabled('store_requests'):
            return _feature_off('Shop receive')
        return self._run_transfer(request, pk, self.service.shop_count, shop_flow=True, count=True)

    @action(detail=True, methods=['post'], url_path='shop-confirm')
    def shop_confirm(self, request, pk=None):
        if not store_shop_flow_enabled('store_dispatch') and not store_shop_flow_enabled('store_requests'):
            return _feature_off('Shop receive')
        return self._run_transfer(request, pk, self.service.shop_confirm, shop_flow=True)

    @action(detail=True, methods=['post'], url_path='shop-count-out')
    def shop_count_out(self, request, pk=None):
        if not store_shop_flow_enabled('store_returns'):
            return _feature_off('Return to store')
        return self._run_transfer(request, pk, self.service.shop_count_out, shop_flow=True, count=True)

    @action(detail=True, methods=['post'], url_path='shop-confirm-out')
    def shop_confirm_out(self, request, pk=None):
        if not store_shop_flow_enabled('store_returns'):
            return _feature_off('Return to store')
        return self._run_transfer(request, pk, self.service.shop_confirm_out, shop_flow=True)

    @action(detail=True, methods=['post'], url_path='store-count-in')
    def store_count_in(self, request, pk=None):
        if not store_shop_flow_enabled('store_returns'):
            return _feature_off('Return to store')
        return self._run_transfer(request, pk, self.service.store_count_in, shop_flow=True, count=True)

    @action(detail=True, methods=['post'], url_path='store-confirm-in')
    def store_confirm_in(self, request, pk=None):
        if not store_shop_flow_enabled('store_returns'):
            return _feature_off('Return to store')
        return self._run_transfer(request, pk, self.service.store_confirm_in, shop_flow=True)

    @action(detail=True, methods=['post'])
    def settle(self, request, pk=None):
        if not store_module_enabled():
            return _feature_off('Store')
        serializer = StoreSettleSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            transfer = self.service.settle_variance(
                int(pk),
                notes=serializer.validated_data.get('notes', ''),
                user=request.user,
                request=request,
            )
        except (ValidationError, StoreTransfer.DoesNotExist) as exc:
            return _error(exc)
        transfer = StoreTransfer.objects.select_related('created_by').prefetch_related(
            'lines__product', 'lines__variant__size', 'lines__variant__color',
        ).get(pk=transfer.pk)
        return Response(StoreTransferSerializer(transfer).data)

    @action(detail=False, methods=['get'])
    def report(self, request):
        """Store vs shop comparison report."""
        if not store_feature_enabled('store_reports'):
            return _feature_off('Store reports')
        return Response(self.service.report())
