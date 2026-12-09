"""Tests for ``python manage.py clear_double_payments``."""

from __future__ import annotations

from decimal import Decimal
from io import StringIO

from django.contrib.auth.models import User
from django.core.management import call_command
from django.test import TestCase
from django.utils import timezone

from sales.models import (
    Customer,
    CustomerWalletTransaction,
    DebtSettlementAllocation,
    Invoice,
    Payment,
    Sale,
)


class ClearDoublePaymentsCommandTests(TestCase):
    """Unit, integration, corrected, and stress tests for clear_double_payments."""

    def setUp(self):
        self.user = User.objects.create_user('dup_cmd_user', password='x')
        self.customer = Customer.objects.create(
            name='Dup Customer', phone='0700222001',
        )
        self.sale = Sale.objects.create(
            sale_number='S-DUP-1',
            status='completed',
            cashier=self.user,
            customer=self.customer,
            subtotal=Decimal('500.00'),
            total=Decimal('500.00'),
            amount_paid=Decimal('500.00'),
            payment_method='mpesa',
            occurred_at=timezone.now(),
        )
        self.invoice = Invoice.objects.create(
            invoice_number='INV-DUP-1',
            sale=self.sale,
            customer=self.customer,
            subtotal=Decimal('500.00'),
            total=Decimal('500.00'),
            amount_paid=Decimal('500.00'),
            balance=Decimal('0.00'),
            status='paid',
            due_date=timezone.localdate(),
        )

    def test_dry_run_does_not_modify_duplicates(self):
        """Safety: dry-run reports duplicates without deleting any rows."""
        CustomerWalletTransaction.objects.create(
            customer=self.customer,
            transaction_type='credit',
            source_type='debt_settlement',
            amount=Decimal('200.00'),
            balance_after=Decimal('0.00'),
            reference='MPESA-DUP-1',
            created_by=self.user,
        )
        CustomerWalletTransaction.objects.create(
            customer=self.customer,
            transaction_type='credit',
            source_type='debt_settlement',
            amount=Decimal('200.00'),
            balance_after=Decimal('0.00'),
            reference='MPESA-DUP-1',
            created_by=self.user,
        )
        out = StringIO()
        call_command('clear_double_payments', stdout=out)
        self.assertIn('Dry-run only', out.getvalue())
        self.assertEqual(
            CustomerWalletTransaction.objects.filter(source_type='debt_settlement').count(),
            2,
        )

    def test_apply_clears_duplicate_settlement_and_reverses_sale_bump(self):
        """Corrected: --apply removes duplicate settlement and restores Sale.amount_paid."""
        self.sale.amount_paid = Decimal('400.00')
        self.sale.save(update_fields=['amount_paid'])
        first = CustomerWalletTransaction.objects.create(
            customer=self.customer,
            transaction_type='credit',
            source_type='debt_settlement',
            amount=Decimal('200.00'),
            balance_after=Decimal('0.00'),
            reference='MPESA-REF-9',
            created_by=self.user,
        )
        second = CustomerWalletTransaction.objects.create(
            customer=self.customer,
            transaction_type='credit',
            source_type='debt_settlement',
            amount=Decimal('200.00'),
            balance_after=Decimal('0.00'),
            reference='MPESA-REF-9',
            created_by=self.user,
        )
        DebtSettlementAllocation.objects.create(
            wallet_transaction=first, sale=self.sale, amount=Decimal('200.00'),
        )
        DebtSettlementAllocation.objects.create(
            wallet_transaction=second, sale=self.sale, amount=Decimal('200.00'),
        )

        out = StringIO()
        call_command('clear_double_payments', '--apply', stdout=out)
        self.assertEqual(
            CustomerWalletTransaction.objects.filter(source_type='debt_settlement').count(),
            1,
        )
        self.assertTrue(CustomerWalletTransaction.objects.filter(pk=first.pk).exists())
        self.sale.refresh_from_db()
        self.assertEqual(self.sale.amount_paid, Decimal('200.00'))

    def test_apply_clears_duplicate_invoice_payments(self):
        """Integration: --apply deletes duplicate Payment rows and recomputes invoice."""
        today = timezone.localdate()
        first = Payment.objects.create(
            invoice=self.invoice,
            amount=Decimal('250.00'),
            payment_method='mpesa',
            reference='REF-INV-1',
            payment_date=today,
        )
        Payment.objects.create(
            invoice=self.invoice,
            amount=Decimal('250.00'),
            payment_method='mpesa',
            reference='REF-INV-1',
            payment_date=today,
        )
        call_command('clear_double_payments', '--apply', stdout=StringIO())
        self.assertEqual(Payment.objects.filter(invoice=self.invoice).count(), 1)
        self.assertTrue(Payment.objects.filter(pk=first.pk).exists())
        self.invoice.refresh_from_db()
        self.assertEqual(self.invoice.amount_paid, Decimal('250.00'))
        self.assertEqual(self.invoice.balance, Decimal('250.00'))
        self.assertEqual(self.invoice.status, 'partial')

    def test_apply_clears_duplicate_sale_wallet_payment_rows(self):
        """Corrected: --apply removes duplicate sale payment/overpayment wallet rows."""
        first = CustomerWalletTransaction.objects.create(
            customer=self.customer,
            sale=self.sale,
            transaction_type='credit',
            source_type='overpayment',
            amount=Decimal('100.00'),
            balance_after=Decimal('100.00'),
            created_by=self.user,
        )
        CustomerWalletTransaction.objects.create(
            customer=self.customer,
            sale=self.sale,
            transaction_type='credit',
            source_type='overpayment',
            amount=Decimal('100.00'),
            balance_after=Decimal('200.00'),
            created_by=self.user,
        )
        call_command(
            'clear_double_payments',
            '--sale-number',
            self.sale.sale_number,
            '--apply',
            stdout=StringIO(),
        )
        remaining = CustomerWalletTransaction.objects.filter(
            sale=self.sale, source_type='overpayment',
        )
        self.assertEqual(remaining.count(), 1)
        self.assertEqual(remaining.first().pk, first.pk)
