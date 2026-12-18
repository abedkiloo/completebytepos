"""Return + clear_payment must not credit till/collection cash onto the wallet."""

from decimal import Decimal
from io import StringIO
from unittest.mock import patch

from django.contrib.auth.models import User
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework_simplejwt.tokens import RefreshToken

from accounts.models import Role, UserProfile
from accounts.role_definitions import ROLE_MANAGER, ROLE_SALES, ROLE_SUPER_ADMIN, ensure_permissions, sync_default_roles
from products.models import Category, Product
from sales.models import (
    Customer,
    CustomerWalletTransaction,
    DebtSettlementAllocation,
    Sale,
    SaleItem,
)
from sales.sale_completion_approval import (
    admin_return_sale_for_correction,
    reverse_sale_settlement_allocations,
    reverse_sale_wallet_effects,
)
from sales.services import SaleService
from utils.tests.api_test_base import SalesAPITestCase


class ReverseSettlementAllocationUnitTests(TestCase):
    """Unit: reverse_sale_settlement_allocations money math."""

    def setUp(self):
        self.user = User.objects.create_user('unit_rev_set', password='x')
        self.customer = Customer.objects.create(
            name='Unit Rev', phone='0700444001', wallet_balance=Decimal('-800.00'),
        )
        cat = Category.objects.create(name='UnitRev', is_active=True)
        self.product = Product.objects.create(
            name='U', sku='UNIT-REV-1', category=cat, price=Decimal('3000'),
            cost=Decimal('1000'), stock_quantity=10, track_stock=True, is_active=True,
        )
        self.sale = Sale.objects.create(
            sale_number='S-UNIT-REV-1', status='completed', sale_type='pos',
            cashier=self.user, customer=self.customer,
            subtotal=Decimal('3000'), total=Decimal('3000'),
            amount_paid=Decimal('2200'), payment_method='cash',
            occurred_at=timezone.now(),
        )
        SaleItem.objects.create(
            sale=self.sale, product=self.product, quantity=1,
            unit_price=Decimal('3000'), unit_cost=Decimal('1000'),
            subtotal=Decimal('3000'),
        )
        self.settle = CustomerWalletTransaction.objects.create(
            customer=self.customer, transaction_type='credit',
            source_type='debt_settlement', amount=Decimal('2200.00'),
            balance_after=Decimal('-800.00'), created_by=self.user,
        )
        DebtSettlementAllocation.objects.create(
            wallet_transaction=self.settle, sale=self.sale, amount=Decimal('2200.00'),
        )

    def test_unit_reverse_zeros_wallet_chunk_and_deletes_settlement(self):
        total = reverse_sale_settlement_allocations(self.sale, reason='fix')
        self.assertEqual(total, Decimal('2200.00'))
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.wallet_balance, Decimal('-3000.00'))
        self.assertFalse(
            CustomerWalletTransaction.objects.filter(pk=self.settle.pk).exists()
        )
        self.assertFalse(
            DebtSettlementAllocation.objects.filter(sale=self.sale).exists()
        )

    def test_unit_partial_allocation_keeps_remaining_settlement(self):
        other = Sale.objects.create(
            sale_number='S-UNIT-REV-2', status='completed', sale_type='pos',
            cashier=self.user, customer=self.customer,
            subtotal=Decimal('500'), total=Decimal('500'),
            amount_paid=Decimal('500'), payment_method='cash',
            occurred_at=timezone.now(),
        )
        self.settle.amount = Decimal('2700.00')
        self.settle.save(update_fields=['amount'])
        DebtSettlementAllocation.objects.create(
            wallet_transaction=self.settle, sale=other, amount=Decimal('500.00'),
        )
        total = reverse_sale_settlement_allocations(self.sale, reason='partial')
        self.assertEqual(total, Decimal('2200.00'))
        self.settle.refresh_from_db()
        self.assertEqual(self.settle.amount, Decimal('500.00'))
        self.assertTrue(
            DebtSettlementAllocation.objects.filter(sale=other).exists()
        )

    def test_unit_none_sale_returns_zero(self):
        self.assertEqual(reverse_sale_settlement_allocations(None), Decimal('0.00'))


class ReturnClearPaymentWalletCorrectedTests(TestCase):
    """Corrected functionality: underpaid return must not leave free wallet credit."""

    def setUp(self):
        self.admin = User.objects.create_user('ret_wallet_admin', password='x', is_staff=True)
        self.admin.is_superuser = True
        self.admin.save()
        cat = Category.objects.create(name='RetWallet', is_active=True)
        self.product = Product.objects.create(
            name='Item', sku='RET-WALLET-1', category=cat,
            price=Decimal('3000'), cost=Decimal('1000'),
            stock_quantity=50, track_stock=True, is_active=True,
        )
        self.customer = Customer.objects.create(
            name='Underpaid', phone='0700333001', wallet_balance=Decimal('0.00'),
        )
        self.svc = SaleService()

    def _completed_underpaid(self, *, paid=Decimal('2200.00'), total=Decimal('3000.00')):
        sale = Sale.objects.create(
            sale_number='S-RET-WALLET-1', status='completed', sale_type='pos',
            cashier=self.admin, customer=self.customer,
            subtotal=total, total=total, amount_paid=paid,
            payment_method='cash', change=Decimal('0'),
            occurred_at=timezone.now(),
        )
        SaleItem.objects.create(
            sale=sale, product=self.product, quantity=1,
            unit_price=total, unit_cost=Decimal('1000'), subtotal=total,
        )
        unpaid = (total - paid).quantize(Decimal('0.01'))
        self.svc._apply_sale_payment(
            self.customer, sale, self.admin,
            {
                'wallet_amount_used': Decimal('0'),
                'wallet_credit_added': Decimal('0'),
                'change': Decimal('0'),
                'pending_debt': unpaid,
                'amount_paid_recorded': paid,
            },
        )
        self.customer.refresh_from_db()
        return sale

    @patch('sales.sale_completion_approval.notify_sale_returned_for_correction')
    @patch('accounting.reversal.reverse_source_documents')
    def test_till_underpay_return_clear_payment_leaves_wallet_zero(
        self, _rev_docs, _notify,
    ):
        """Receipt 3000 / keyed 2200 → return+clear must not put 2200 on wallet."""
        sale = self._completed_underpaid()
        self.assertEqual(self.customer.wallet_balance, Decimal('-800.00'))

        admin_return_sale_for_correction(
            sale,
            user=self.admin,
            reason='Agent keyed 2200 instead of 3000',
            clear_payment=True,
        )
        self.customer.refresh_from_db()
        sale.refresh_from_db()

        self.assertEqual(sale.status, 'holding')
        self.assertEqual(sale.amount_paid, Decimal('0.00'))
        self.assertEqual(self.customer.wallet_balance, Decimal('0.00'))
        self.assertFalse(
            CustomerWalletTransaction.objects.filter(customer=self.customer).exists()
        )

    @patch('sales.sale_completion_approval.notify_sale_returned_for_correction')
    @patch('accounting.reversal.reverse_source_documents')
    def test_settlement_allocated_return_must_not_leave_free_credit(
        self, _rev_docs, _notify,
    ):
        """Collection on the sale must not become free wallet credit after return."""
        sale = Sale.objects.create(
            sale_number='S-RET-WALLET-2', status='completed', sale_type='pos',
            cashier=self.admin, customer=self.customer,
            subtotal=Decimal('3000'), total=Decimal('3000'),
            amount_paid=Decimal('0'), payment_method='cash',
            change=Decimal('0'), occurred_at=timezone.now(),
        )
        SaleItem.objects.create(
            sale=sale, product=self.product, quantity=1,
            unit_price=Decimal('3000'), unit_cost=Decimal('1000'),
            subtotal=Decimal('3000'),
        )
        self.svc._apply_sale_payment(
            self.customer, sale, self.admin,
            {
                'wallet_amount_used': Decimal('0'),
                'wallet_credit_added': Decimal('0'),
                'change': Decimal('0'),
                'pending_debt': Decimal('3000'),
                'amount_paid_recorded': Decimal('0'),
            },
        )
        self.customer.refresh_from_db()
        self.customer.wallet_balance += Decimal('2200.00')
        self.customer.save(update_fields=['wallet_balance', 'updated_at'])
        settle = CustomerWalletTransaction.objects.create(
            customer=self.customer, transaction_type='credit',
            source_type='debt_settlement', amount=Decimal('2200.00'),
            balance_after=self.customer.wallet_balance, created_by=self.admin,
            notes='Collection',
        )
        sale.amount_paid = Decimal('2200.00')
        sale.save(update_fields=['amount_paid', 'updated_at'])
        DebtSettlementAllocation.objects.create(
            wallet_transaction=settle, sale=sale, amount=Decimal('2200.00'),
        )
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.wallet_balance, Decimal('-800.00'))

        admin_return_sale_for_correction(
            sale,
            user=self.admin,
            reason='Fix sale payment',
            clear_payment=True,
        )
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.wallet_balance, Decimal('0.00'))
        self.assertFalse(
            CustomerWalletTransaction.objects.filter(
                customer=self.customer, source_type='debt_settlement',
            ).exists()
        )

    def test_reverse_wallet_effects_stress_many_allocations(self):
        sale = Sale.objects.create(
            sale_number='S-RET-STRESS', status='completed', sale_type='pos',
            cashier=self.admin, customer=self.customer,
            subtotal=Decimal('3000'), total=Decimal('3000'),
            amount_paid=Decimal('0'), payment_method='cash',
            occurred_at=timezone.now(),
        )
        CustomerWalletTransaction.objects.create(
            customer=self.customer, transaction_type='debit', source_type='debt',
            amount=Decimal('3000.00'), balance_after=Decimal('-3000.00'),
            sale=sale, created_by=self.admin,
        )
        self.customer.wallet_balance = Decimal('-3000.00')
        self.customer.save(update_fields=['wallet_balance'])
        for i in range(50):
            self.customer.wallet_balance += Decimal('10.00')
            self.customer.save(update_fields=['wallet_balance'])
            txn = CustomerWalletTransaction.objects.create(
                customer=self.customer, transaction_type='credit',
                source_type='debt_settlement', amount=Decimal('10.00'),
                balance_after=self.customer.wallet_balance, created_by=self.admin,
            )
            DebtSettlementAllocation.objects.create(
                wallet_transaction=txn, sale=sale, amount=Decimal('10.00'),
            )
        reverse_sale_wallet_effects(sale, user=self.admin, reason='stress')
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.wallet_balance, Decimal('0.00'))
        self.assertFalse(DebtSettlementAllocation.objects.filter(sale=sale).exists())


class ClawbackSpuriousWalletCreditCommandTests(TestCase):
    """Repair path for wallets already left with free credit."""

    def setUp(self):
        self.customer = Customer.objects.create(
            name='Claw', phone='0700555001', wallet_balance=Decimal('2200.00'),
        )

    def test_dry_run_does_not_change_balance(self):
        out = StringIO()
        call_command(
            'clawback_spurious_wallet_credit',
            customer_id=self.customer.pk,
            amount='2200',
            stdout=out,
        )
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.wallet_balance, Decimal('2200.00'))
        self.assertIn('DRY-RUN', out.getvalue())

    def test_apply_posts_manual_debit(self):
        call_command(
            'clawback_spurious_wallet_credit',
            customer_id=self.customer.pk,
            amount='2200',
            apply=True,
        )
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.wallet_balance, Decimal('0.00'))
        debit = CustomerWalletTransaction.objects.get(
            customer=self.customer, source_type='manual', transaction_type='debit',
        )
        self.assertEqual(debit.amount, Decimal('2200.00'))

    def test_unknown_customer_errors(self):
        with self.assertRaises(CommandError):
            call_command(
                'clawback_spurious_wallet_credit',
                customer_id=999999,
                amount='10',
            )


class ReturnClearPaymentWalletSecurityTests(SalesAPITestCase):
    """Security: only admin may return; managers/sales cannot."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        ensure_permissions()
        sync_default_roles()
        from settings.test_utils import enable_maker_checker

        enable_maker_checker()
        cat = Category.objects.create(name='SecRetWallet', is_active=True)
        cls.product = Product.objects.create(
            name='Sec Item', sku='SEC-RET-W-1', category=cat,
            price=Decimal('100'), cost=Decimal('40'),
            stock_quantity=20, track_stock=True, is_active=True,
        )
        cls.manager_user = User.objects.create_user('sec_ret_mgr', password='x')
        UserProfile.objects.create(
            user=cls.manager_user, role='manager',
            custom_role=Role.objects.get(name=ROLE_MANAGER), is_active=True,
        )
        cls.sales_extra = User.objects.create_user('sec_ret_sales', password='x')
        UserProfile.objects.create(
            user=cls.sales_extra, role='sales',
            custom_role=Role.objects.get(name=ROLE_SALES), is_active=True,
        )

    def _token_client(self, user):
        client = self.client.__class__()
        token = RefreshToken.for_user(user)
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')
        return client

    def _admin_client(self):
        admin = User.objects.create_user('sec_ret_admin', password='x', is_staff=True)
        UserProfile.objects.create(
            user=admin, role='super_admin',
            custom_role=Role.objects.get(name=ROLE_SUPER_ADMIN), is_active=True,
        )
        return self._token_client(admin)

    def _create_completed_sale(self):
        customer = Customer.objects.create(
            name='Sec Cust', phone='0700666001', wallet_balance=Decimal('0'),
        )
        created = self.client.post(
            '/api/sales/',
            {
                'items': [{'product_id': self.product.id, 'quantity': 1, 'unit_price': '100.00'}],
                'payment_method': 'cash',
                'amount_paid': '60.00',
                'allow_partial_payment': True,
                'customer_id': customer.id,
                'client_channel': 'web',
            },
            format='json',
        )
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        sale_id = created.data['id']
        approved = self._token_client(self.manager_user).post(
            f'/api/sales/{sale_id}/complete/', {}, format='json',
        )
        self.assertEqual(approved.status_code, status.HTTP_200_OK, approved.data)
        return sale_id, customer

    def test_unauthenticated_return_denied(self):
        sale_id, _ = self._create_completed_sale()
        anon = self.client.__class__()
        res = anon.post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'x', 'clear_payment': True},
            format='json',
        )
        self.assertIn(res.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))

    def test_manager_cannot_return_completed(self):
        sale_id, _ = self._create_completed_sale()
        res = self._token_client(self.manager_user).post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Should fail', 'clear_payment': True},
            format='json',
        )
        self.assertIn(
            res.status_code,
            (status.HTTP_400_BAD_REQUEST, status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND),
        )

    def test_sales_cannot_return_completed(self):
        sale_id, _ = self._create_completed_sale()
        res = self._token_client(self.sales_extra).post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Should fail', 'clear_payment': True},
            format='json',
        )
        self.assertIn(
            res.status_code,
            (status.HTTP_400_BAD_REQUEST, status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND),
        )

    def test_admin_return_clear_payment_integration_wallet_stays_zero(self):
        sale_id, customer = self._create_completed_sale()
        customer.refresh_from_db()
        self.assertEqual(customer.wallet_balance, Decimal('-40.00'))
        res = self._admin_client().post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Fix paid amount', 'clear_payment': True},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)
        customer.refresh_from_db()
        sale = Sale.objects.get(pk=sale_id)
        self.assertEqual(sale.status, 'holding')
        self.assertEqual(sale.amount_paid, Decimal('0'))
        self.assertEqual(customer.wallet_balance, Decimal('0.00'))
