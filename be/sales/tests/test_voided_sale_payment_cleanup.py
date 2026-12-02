"""Cleanup hanging payments on voided / rolled-back sales."""

from decimal import Decimal
from io import StringIO

from django.contrib.auth.models import User
from django.core.management import call_command
from django.test import TestCase
from rest_framework import status

from accounts.role_definitions import ensure_permissions, sync_default_roles
from products.models import Category, Product
from sales.models import (
    Customer,
    CustomerWalletTransaction,
    DebtSettlementAllocation,
    Sale,
    SaleItem,
)
from sales.refunds import SaleRefundService
from sales.rollback import rollback_sale
from sales.unvoid import unvoid_sale
from sales.voided_sale_payment_cleanup import (
    cleanup_voided_sale_payments,
    sale_has_hanging_voided_payments,
    voided_sales_with_hanging_payments,
)
from utils.tests.api_test_base import ManagerAPITestCase, SuperAdminAPITestCase


def _cash_sale(*, user, product, sale_number, amount=Decimal('100'), customer=None):
    sale = Sale.objects.create(
        sale_number=sale_number,
        status='completed',
        cashier=user,
        customer=customer,
        subtotal=amount,
        total=amount,
        amount_paid=amount,
        change=Decimal('5'),
        payment_method='cash',
        payment_reference='PAY-REF-1',
    )
    SaleItem.objects.create(
        sale=sale,
        product=product,
        quantity=1,
        unit_price=amount,
        subtotal=amount,
        unit_cost=Decimal('40'),
    )
    return sale


class VoidedSalePaymentCleanupUnitTests(TestCase):
    """Unit: helpers detect and clear hanging tender without touching live sales."""

    def setUp(self):
        ensure_permissions()
        sync_default_roles()
        self.user = User.objects.create_user('void_pay_u', password='x')
        self.cat = Category.objects.create(name='VoidPayCat', is_active=True)
        self.product = Product.objects.create(
            name='Void Pay Item',
            sku='VOID-PAY-1',
            category=self.cat,
            price=Decimal('100'),
            stock_quantity=20,
            track_stock=True,
            is_active=True,
        )
        self.customer = Customer.objects.create(name='Void Pay Cust', phone='0700111222')

    def test_unit_live_sale_not_hanging(self):
        sale = _cash_sale(
            user=self.user,
            product=self.product,
            sale_number='S-VOID-LIVE',
            customer=self.customer,
        )
        self.assertFalse(sale_has_hanging_voided_payments(sale))
        result = cleanup_voided_sale_payments(sale, apply=True)
        self.assertTrue(result['skipped'])
        sale.refresh_from_db()
        self.assertEqual(sale.amount_paid, Decimal('100'))

    def test_unit_dry_run_does_not_write(self):
        sale = _cash_sale(
            user=self.user,
            product=self.product,
            sale_number='S-VOID-DRY',
            customer=self.customer,
        )
        sale.refund_status = 'refunded'
        sale.save(update_fields=['refund_status'])
        self.assertTrue(sale_has_hanging_voided_payments(sale))
        result = cleanup_voided_sale_payments(sale, apply=False)
        self.assertFalse(result['applied'])
        sale.refresh_from_db()
        self.assertEqual(sale.amount_paid, Decimal('100'))

    def test_unit_apply_clears_tender_and_allocations(self):
        sale = _cash_sale(
            user=self.user,
            product=self.product,
            sale_number='S-VOID-APPLY',
            customer=self.customer,
        )
        sale.refund_status = 'refunded'
        sale.save(update_fields=['refund_status'])
        txn = CustomerWalletTransaction.objects.create(
            customer=self.customer,
            transaction_type='credit',
            source_type='debt_settlement',
            amount=Decimal('20'),
            balance_after=Decimal('0'),
            created_by=self.user,
            notes='settlement',
        )
        DebtSettlementAllocation.objects.create(
            wallet_transaction=txn,
            sale=sale,
            amount=Decimal('20'),
        )
        result = cleanup_voided_sale_payments(sale, apply=True)
        self.assertTrue(result['applied'])
        sale.refresh_from_db()
        self.assertEqual(sale.amount_paid, Decimal('0'))
        self.assertEqual(sale.change, Decimal('0'))
        self.assertEqual(sale.payment_reference, '')
        self.assertFalse(DebtSettlementAllocation.objects.filter(sale=sale).exists())
        self.assertIn('[VOIDED_TENDER]', sale.notes)


class RollbackClearsPaymentCorrectedTests(TestCase):
    """Corrected functionality: rollback / full void also rolls back payment."""

    def setUp(self):
        ensure_permissions()
        sync_default_roles()
        self.user = User.objects.create_user('rb_pay_u', password='x')
        self.cat = Category.objects.create(name='RbPayCat', is_active=True)
        self.product = Product.objects.create(
            name='Rb Pay Item',
            sku='RB-PAY-1',
            category=self.cat,
            price=Decimal('80'),
            stock_quantity=10,
            track_stock=True,
            is_active=True,
        )
        self.customer = Customer.objects.create(
            name='Rb Pay Cust',
            phone='0700333444',
            wallet_balance=Decimal('-40'),
        )

    def test_corrected_rollback_clears_amount_paid(self):
        sale = _cash_sale(
            user=self.user,
            product=self.product,
            sale_number='S-RB-PAY',
            amount=Decimal('80'),
            customer=self.customer,
        )
        rollback_sale(sale=sale, reason='duplicate till', user=self.user)
        sale.refresh_from_db()
        self.assertEqual(sale.refund_status, 'refunded')
        self.assertEqual(sale.amount_paid, Decimal('0'))
        self.assertEqual(sale.payment_reference, '')
        self.assertFalse(sale_has_hanging_voided_payments(sale))

    def test_corrected_full_void_drops_debt_row_keeps_wallet_net(self):
        sale = Sale.objects.create(
            sale_number='S-VOID-DEBT',
            status='completed',
            cashier=self.user,
            customer=self.customer,
            subtotal=Decimal('80'),
            total=Decimal('80'),
            amount_paid=Decimal('40'),
            payment_method='cash',
        )
        SaleItem.objects.create(
            sale=sale,
            product=self.product,
            quantity=1,
            unit_price=Decimal('80'),
            subtotal=Decimal('80'),
            unit_cost=Decimal('30'),
        )
        CustomerWalletTransaction.objects.create(
            customer=self.customer,
            transaction_type='debit',
            source_type='debt',
            amount=Decimal('40'),
            balance_after=Decimal('-40'),
            sale=sale,
            reference=sale.sale_number,
            notes='Pay later',
            created_by=self.user,
        )
        SaleRefundService().create_refund(
            sale,
            reason='void debt sale',
            user=self.user,
            full=True,
        )
        sale.refresh_from_db()
        self.customer.refresh_from_db()
        self.assertEqual(sale.amount_paid, Decimal('0'))
        self.assertFalse(
            CustomerWalletTransaction.objects.filter(
                sale=sale, source_type='debt'
            ).exists()
        )
        self.assertTrue(
            CustomerWalletTransaction.objects.filter(
                sale=sale, source_type='refund', transaction_type='credit'
            ).exists()
        )
        self.assertEqual(self.customer.wallet_balance, Decimal('0'))

    def test_corrected_unvoid_restores_tender(self):
        sale = _cash_sale(
            user=self.user,
            product=self.product,
            sale_number='S-UNVOID-PAY',
            amount=Decimal('80'),
            customer=self.customer,
        )
        SaleRefundService().create_refund(
            sale, reason='oops void', user=self.user, full=True
        )
        sale.refresh_from_db()
        self.assertEqual(sale.amount_paid, Decimal('0'))
        restored = unvoid_sale(sale=sale, reason='keep sale', user=self.user)
        self.assertEqual(restored.amount_paid, Decimal('80'))
        self.assertEqual(restored.payment_reference, 'PAY-REF-1')


class CleanupCommandIntegrationTests(TestCase):
    """Integration: management command dry-run and apply."""

    def setUp(self):
        ensure_permissions()
        sync_default_roles()
        self.user = User.objects.create_user('cmd_pay_u', password='x')
        self.cat = Category.objects.create(name='CmdPayCat', is_active=True)
        self.product = Product.objects.create(
            name='Cmd Pay Item',
            sku='CMD-PAY-1',
            category=self.cat,
            price=Decimal('50'),
            stock_quantity=10,
            track_stock=True,
            is_active=True,
        )
        self.sale = _cash_sale(
            user=self.user,
            product=self.product,
            sale_number='S-CMD-HANG',
            amount=Decimal('50'),
        )
        self.sale.refund_status = 'refunded'
        self.sale.save(update_fields=['refund_status'])

    def test_integration_command_dry_run(self):
        out = StringIO()
        call_command('cleanup_voided_sale_payments', stdout=out)
        self.sale.refresh_from_db()
        self.assertEqual(self.sale.amount_paid, Decimal('50'))
        self.assertIn('DRY-RUN', out.getvalue())

    def test_integration_command_apply(self):
        out = StringIO()
        call_command(
            'cleanup_voided_sale_payments',
            '--apply',
            '--sale',
            'S-CMD-HANG',
            stdout=out,
        )
        self.sale.refresh_from_db()
        self.assertEqual(self.sale.amount_paid, Decimal('0'))
        self.assertIn('cleaned', out.getvalue().lower())


class CleanupModuleGateTests(TestCase):
    """Module: cleanup only targets voided-like sales (live POS sales untouched)."""

    def setUp(self):
        self.user = User.objects.create_user('mod_pay_u', password='x')
        self.cat = Category.objects.create(name='ModPayCat', is_active=True)
        self.product = Product.objects.create(
            name='Mod Pay Item',
            sku='MOD-PAY-1',
            category=self.cat,
            price=Decimal('30'),
            stock_quantity=5,
            track_stock=True,
            is_active=True,
        )

    def test_module_queryset_excludes_live_completed(self):
        live = _cash_sale(
            user=self.user,
            product=self.product,
            sale_number='S-MOD-LIVE',
            amount=Decimal('30'),
        )
        voided = _cash_sale(
            user=self.user,
            product=self.product,
            sale_number='S-MOD-VOID',
            amount=Decimal('30'),
        )
        voided.refund_status = 'refunded'
        voided.save(update_fields=['refund_status'])
        ids = set(voided_sales_with_hanging_payments().values_list('id', flat=True))
        self.assertIn(voided.id, ids)
        self.assertNotIn(live.id, ids)


class CleanupStressTests(TestCase):
    """Stress: many hanging voided sales clean in one batch."""

    def setUp(self):
        self.user = User.objects.create_user('stress_pay_u', password='x')
        self.cat = Category.objects.create(name='StressPayCat', is_active=True)
        self.product = Product.objects.create(
            name='Stress Pay Item',
            sku='STRESS-PAY-1',
            category=self.cat,
            price=Decimal('10'),
            stock_quantity=500,
            track_stock=True,
            is_active=True,
        )

    def test_stress_cleanup_many_voided_sales(self):
        sales = []
        for i in range(40):
            sale = _cash_sale(
                user=self.user,
                product=self.product,
                sale_number=f'S-STRESS-V-{i}',
                amount=Decimal('10'),
            )
            sale.refund_status = 'refunded'
            sale.save(update_fields=['refund_status'])
            sales.append(sale)
        for sale in sales:
            cleanup_voided_sale_payments(sale, apply=True)
        for sale in sales:
            sale.refresh_from_db()
            self.assertEqual(sale.amount_paid, Decimal('0'))
            self.assertFalse(sale_has_hanging_voided_payments(sale))


class CleanupSecurityTests(ManagerAPITestCase):
    """Security: managers cannot void/rollback; cleanup refuses live sales."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cls.cat = Category.objects.create(name='SecPayCat', is_active=True)
        cls.product = Product.objects.create(
            name='Sec Pay Item',
            sku='SEC-PAY-1',
            category=cls.cat,
            price=Decimal('60'),
            stock_quantity=5,
            track_stock=True,
            is_active=True,
        )
        cls.sale = Sale.objects.create(
            sale_number='S-SEC-PAY',
            cashier=cls.manager_user,
            status='completed',
            subtotal=Decimal('60'),
            total=Decimal('60'),
            amount_paid=Decimal('60'),
            payment_method='cash',
        )
        SaleItem.objects.create(
            sale=cls.sale,
            product=cls.product,
            quantity=1,
            unit_price=Decimal('60'),
            subtotal=Decimal('60'),
        )

    def test_security_manager_cannot_rollback(self):
        resp = self.client.post(
            f'/api/sales/{self.sale.id}/rollback/',
            {'reason': 'try rollback'},
            format='json',
        )
        self.assertEqual(resp.status_code, status.HTTP_403_FORBIDDEN)
        self.sale.refresh_from_db()
        self.assertEqual(self.sale.amount_paid, Decimal('60'))

    def test_security_unauthenticated_cannot_rollback(self):
        client = self.client.__class__()
        resp = client.post(
            f'/api/sales/{self.sale.id}/rollback/',
            {'reason': 'anon'},
            format='json',
        )
        self.assertIn(resp.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))

    def test_security_cleanup_skips_non_voided(self):
        result = cleanup_voided_sale_payments(self.sale, apply=True)
        self.assertTrue(result['skipped'])
        self.assertEqual(result['reason'], 'not_voided_like')
        self.sale.refresh_from_db()
        self.assertEqual(self.sale.amount_paid, Decimal('60'))


class AdminRollbackPaymentAPITests(SuperAdminAPITestCase):
    """Integration API: admin rollback zeros tender."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cls.cat = Category.objects.create(name='AdminRbPay', is_active=True)
        cls.product = Product.objects.create(
            name='Admin Rb Pay',
            sku='ADM-RB-PAY',
            category=cls.cat,
            price=Decimal('25'),
            stock_quantity=5,
            track_stock=True,
            is_active=True,
        )
        cls.sale = Sale.objects.create(
            sale_number='S-ADM-RB-PAY',
            cashier=cls.admin,
            status='completed',
            subtotal=Decimal('25'),
            total=Decimal('25'),
            amount_paid=Decimal('25'),
            payment_method='cash',
            payment_reference='KEEP',
        )
        SaleItem.objects.create(
            sale=cls.sale,
            product=cls.product,
            quantity=1,
            unit_price=Decimal('25'),
            subtotal=Decimal('25'),
        )

    def test_integration_admin_rollback_clears_payment(self):
        resp = self.client.post(
            f'/api/sales/{self.sale.id}/rollback/',
            {'reason': 'Duplicate checkout'},
            format='json',
        )
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.data)
        self.sale.refresh_from_db()
        self.assertEqual(self.sale.refund_status, 'refunded')
        self.assertEqual(self.sale.amount_paid, Decimal('0'))
        self.assertEqual(self.sale.payment_reference, '')
