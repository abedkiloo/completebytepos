"""Return / discard / cancel-holding must not leave hanging sale payments."""

from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework_simplejwt.tokens import RefreshToken

from accounts.models import Role, UserProfile
from accounts.role_definitions import ROLE_MANAGER, ROLE_SUPER_ADMIN, ensure_permissions, sync_default_roles
from approvals.models import PendingChange
from approvals.registry import ACTION_SALE_COMPLETE
from products.models import Category, Product
from sales.models import (
    Customer,
    CustomerWalletTransaction,
    DebtSettlementAllocation,
    Sale,
    SaleItem,
)
from sales.sale_completion_approval import (
    clear_sale_tender_fields,
    detach_sale_debt_settlement_allocations,
    discard_returned_sale,
)
from sales.services import SaleService
from utils.tests.api_test_base import SalesAPITestCase


def _mark_returned(sale, *, reason='Wrong items'):
    PendingChange.objects.create(
        action_type=ACTION_SALE_COMPLETE,
        entity_type='sales.Sale',
        entity_id=str(sale.pk),
        entity_repr=sale.sale_number,
        reason=reason,
        status=PendingChange.STATUS_REJECTED,
        rejection_reason=reason,
        original_values={
            'status': 'completed',
            'returned_from_status': 'completed',
        },
    )


class DetachSettlementUnitTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user('pay_clean_u', password='x')
        self.customer = Customer.objects.create(name='Pay Clean', phone='0700111001')
        cat = Category.objects.create(name='PayClean', is_active=True)
        self.product = Product.objects.create(
            name='Item',
            sku='PAY-CLEAN-1',
            category=cat,
            price=Decimal('100'),
            cost=Decimal('40'),
            stock_quantity=10,
            track_stock=True,
            is_active=True,
        )
        self.sale = Sale.objects.create(
            sale_number='S-PAY-CLEAN-1',
            status='completed',
            cashier=self.user,
            customer=self.customer,
            subtotal=Decimal('100'),
            total=Decimal('100'),
            amount_paid=Decimal('100'),
            payment_method='cash',
            payment_reference='KEEP-REF',
            change=Decimal('5'),
            occurred_at=timezone.now(),
        )
        SaleItem.objects.create(
            sale=self.sale,
            product=self.product,
            quantity=1,
            unit_price=Decimal('100'),
            unit_cost=Decimal('40'),
            subtotal=Decimal('100'),
        )
        self.txn = CustomerWalletTransaction.objects.create(
            customer=self.customer,
            transaction_type='credit',
            source_type='debt_settlement',
            amount=Decimal('40'),
            balance_after=Decimal('0'),
            created_by=self.user,
            notes='settlement',
        )
        DebtSettlementAllocation.objects.create(
            wallet_transaction=self.txn,
            sale=self.sale,
            amount=Decimal('40'),
        )

    def test_detach_removes_allocations_keeps_settlement_credit(self):
        removed = detach_sale_debt_settlement_allocations(self.sale)
        self.assertEqual(removed, 1)
        self.assertFalse(DebtSettlementAllocation.objects.filter(sale=self.sale).exists())
        self.txn.refresh_from_db()
        self.assertEqual(self.txn.amount, Decimal('40'))

    def test_clear_tender_zeros_paid_fields(self):
        clear_sale_tender_fields(self.sale)
        self.sale.refresh_from_db()
        self.assertEqual(self.sale.amount_paid, Decimal('0'))
        self.assertEqual(self.sale.change, Decimal('0'))
        self.assertEqual(self.sale.payment_reference, '')

    def test_cancel_holding_clears_tender_and_allocations(self):
        self.sale.status = 'holding'
        self.sale.save(update_fields=['status'])
        discarded = SaleService().cancel_holding_sale(self.sale)
        self.assertEqual(discarded.status, 'discarded')
        self.assertEqual(discarded.amount_paid, Decimal('0'))
        self.assertFalse(DebtSettlementAllocation.objects.filter(sale=self.sale).exists())

    def test_discard_clears_tender_and_allocations(self):
        self.sale.status = 'holding'
        self.sale.save(update_fields=['status'])
        _mark_returned(self.sale)
        discarded = discard_returned_sale(
            self.sale,
            user=self.user,
            reason='Will not rekey',
            confirm=True,
            confirm_sale_number=self.sale.sale_number,
        )
        self.assertEqual(discarded.status, 'discarded')
        self.assertEqual(discarded.amount_paid, Decimal('0'))
        self.assertFalse(DebtSettlementAllocation.objects.filter(sale=self.sale).exists())

    def test_cancelled_holdings_hidden_from_default_list(self):
        self.sale.status = 'cancelled'
        self.sale.amount_paid = Decimal('0')
        self.sale.save(update_fields=['status', 'amount_paid'])
        listed = SaleService().build_queryset({}, request=None)
        self.assertFalse(listed.filter(pk=self.sale.pk).exists())
        cancelled_tab = SaleService().build_queryset({'status': 'cancelled'}, request=None)
        self.assertTrue(cancelled_tab.filter(pk=self.sale.pk).exists())

    def test_detach_stress_many_allocations(self):
        for i in range(25):
            txn = CustomerWalletTransaction.objects.create(
                customer=self.customer,
                transaction_type='credit',
                source_type='debt_settlement',
                amount=Decimal('1'),
                balance_after=Decimal('0'),
                created_by=self.user,
            )
            DebtSettlementAllocation.objects.create(
                wallet_transaction=txn,
                sale=self.sale,
                amount=Decimal('1'),
            )
        removed = detach_sale_debt_settlement_allocations(self.sale)
        self.assertGreaterEqual(removed, 26)
        self.assertFalse(DebtSettlementAllocation.objects.filter(sale=self.sale).exists())


class AdminReturnClearsPaymentAPITests(SalesAPITestCase):
    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        ensure_permissions()
        sync_default_roles()
        from settings.test_utils import enable_maker_checker

        enable_maker_checker()
        cat = Category.objects.create(name='RetPay', is_active=True)
        cls.product = Product.objects.create(
            name='RetPay Item',
            sku='RETPAY-1',
            category=cat,
            price=Decimal('100'),
            cost=Decimal('40'),
            stock_quantity=20,
            track_stock=True,
            is_active=True,
        )
        cls.manager_user = User.objects.create_user('retpay_mgr', password='x')
        UserProfile.objects.create(
            user=cls.manager_user,
            role='manager',
            custom_role=Role.objects.get(name=ROLE_MANAGER),
            is_active=True,
        )

    def _manager_client(self):
        client = self.client.__class__()
        token = RefreshToken.for_user(self.manager_user)
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')
        return client

    def _admin_client(self):
        admin = User.objects.create_user('retpay_admin', password='x', is_staff=True)
        UserProfile.objects.create(
            user=admin,
            role='super_admin',
            custom_role=Role.objects.get(name=ROLE_SUPER_ADMIN),
            is_active=True,
        )
        client = self.client.__class__()
        token = RefreshToken.for_user(admin)
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')
        return client

    def _sale_payload(self):
        return {
            'items': [{'product_id': self.product.id, 'quantity': 1, 'unit_price': '100.00'}],
            'payment_method': 'cash',
            'amount_paid': '100.00',
            'client_channel': 'web',
        }

    def test_corrected_admin_return_preserves_keyed_payment_by_default(self):
        """Corrected: returning a paid sale for updates keeps amount_paid pre-filled."""
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        sale_id = created.data['id']
        approve = self._manager_client().post(
            f'/api/sales/{sale_id}/complete/', {}, format='json',
        )
        self.assertEqual(approve.status_code, status.HTTP_200_OK, approve.data)
        admin = self._admin_client()
        returned = admin.post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Fix item qty'},
            format='json',
        )
        self.assertEqual(returned.status_code, status.HTTP_200_OK, returned.data)
        sale = Sale.objects.get(pk=sale_id)
        self.assertEqual(sale.status, 'holding')
        self.assertEqual(sale.amount_paid, Decimal('100.00'))

    def test_admin_return_clears_payment_when_explicitly_requested(self):
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        sale_id = created.data['id']
        approve = self._manager_client().post(
            f'/api/sales/{sale_id}/complete/', {}, format='json',
        )
        self.assertEqual(approve.status_code, status.HTTP_200_OK, approve.data)
        admin = self._admin_client()
        returned = admin.post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Sale was not paid', 'clear_payment': True},
            format='json',
        )
        self.assertEqual(returned.status_code, status.HTTP_200_OK, returned.data)
        sale = Sale.objects.get(pk=sale_id)
        self.assertEqual(sale.status, 'holding')
        self.assertEqual(sale.amount_paid, Decimal('0'))
        self.assertEqual(sale.payment_reference, '')

    def test_manager_cannot_admin_return_completed(self):
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale_id = created.data['id']
        self._manager_client().post(f'/api/sales/{sale_id}/complete/', {}, format='json')
        blocked = self._manager_client().post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Should fail'},
            format='json',
        )
        self.assertIn(
            blocked.status_code,
            (status.HTTP_400_BAD_REQUEST, status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND),
        )


class CancelHoldingSecurityTests(SalesAPITestCase):
    def test_sales_staff_can_cancel_own_holding_only(self):
        holding = Sale.objects.create(
            sale_number='S-HOLD-SEC',
            status='holding',
            cashier=self.sales_user,
            subtotal=Decimal('50'),
            total=Decimal('50'),
            amount_paid=Decimal('50'),
            payment_method='cash',
            payment_reference='SEC',
            change=Decimal('0'),
        )
        res = self.client.post(f'/api/sales/{holding.id}/cancel-holding/', {}, format='json')
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)
        holding.refresh_from_db()
        self.assertEqual(holding.status, 'discarded')
        self.assertEqual(holding.amount_paid, Decimal('0'))
        self.assertEqual(holding.payment_reference, '')
