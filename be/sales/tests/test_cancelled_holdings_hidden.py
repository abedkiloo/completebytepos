"""Abandoned register drafts must be purged from sales history entirely."""

from decimal import Decimal

from django.contrib.auth.models import User
from django.core.exceptions import ValidationError
from django.test import TestCase
from django.utils import timezone

from approvals.models import PendingChange
from approvals.registry import ACTION_SALE_COMPLETE
from products.models import Category, Product
from sales.models import Sale
from sales.services import SaleService


class CancelledHoldingsHiddenTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user('hide_cancel', password='x')
        cat = Category.objects.create(name='HideCancel', is_active=True)
        self.product = Product.objects.create(
            name='Hide Item',
            sku='HIDE-1',
            category=cat,
            price=Decimal('10'),
            cost=Decimal('4'),
            stock_quantity=5,
            track_stock=True,
            is_active=True,
        )
        self.cancelled = Sale.objects.create(
            sale_number='S-CANCELLED-HIDE',
            status='cancelled',
            cashier=self.user,
            subtotal=Decimal('10'),
            total=Decimal('10'),
            amount_paid=Decimal('0'),
            payment_method='cash',
            occurred_at=timezone.now(),
        )
        self.completed = Sale.objects.create(
            sale_number='S-DONE-SHOW',
            status='completed',
            cashier=self.user,
            subtotal=Decimal('10'),
            total=Decimal('10'),
            amount_paid=Decimal('10'),
            payment_method='cash',
            occurred_at=timezone.now(),
        )

    def test_default_list_hides_cancelled(self):
        qs = SaleService().build_queryset({}, request=None)
        ids = set(qs.values_list('pk', flat=True))
        self.assertNotIn(self.cancelled.pk, ids)
        self.assertIn(self.completed.pk, ids)

    def test_cancelled_tab_still_lists_them(self):
        qs = SaleService().build_queryset({'status': 'cancelled'}, request=None)
        self.assertTrue(qs.filter(pk=self.cancelled.pk).exists())

    def test_corrected_abandon_holding_is_discarded_not_on_cancelled_tab(self):
        """Resume decline / clear cart must purge the draft from every history tab."""
        holding = Sale.objects.create(
            sale_number='S-ABANDON-PURGE',
            status='holding',
            cashier=self.user,
            subtotal=Decimal('10'),
            total=Decimal('10'),
            amount_paid=Decimal('0'),
            payment_method='cash',
            occurred_at=timezone.now(),
        )
        purged = SaleService().cancel_holding_sale(holding)
        self.assertEqual(purged.status, 'discarded')

        default_list = SaleService().build_queryset({}, request=None)
        self.assertFalse(default_list.filter(pk=holding.pk).exists())

        cancelled_tab = SaleService().build_queryset(
            {'status': 'cancelled'}, request=None
        )
        self.assertFalse(cancelled_tab.filter(pk=holding.pk).exists())

        discarded_only = SaleService().build_queryset(
            {'status': 'discarded'}, request=None
        )
        self.assertTrue(discarded_only.filter(pk=holding.pk).exists())

    def test_security_returned_correction_cannot_be_purged_via_cancel_holding(self):
        holding = Sale.objects.create(
            sale_number='S-RETURN-HOLD',
            status='holding',
            cashier=self.user,
            subtotal=Decimal('10'),
            total=Decimal('10'),
            amount_paid=Decimal('0'),
            payment_method='cash',
            occurred_at=timezone.now(),
        )
        PendingChange.objects.create(
            action_type=ACTION_SALE_COMPLETE,
            entity_type='sales.Sale',
            entity_id=str(holding.pk),
            entity_repr=holding.sale_number,
            reason='Fix payment split',
            status=PendingChange.STATUS_REJECTED,
            rejection_reason='Fix payment split',
            original_values={
                'status': 'completed',
                'returned_from_status': 'completed',
            },
        )
        with self.assertRaises(ValidationError):
            SaleService().cancel_holding_sale(holding)
        holding.refresh_from_db()
        self.assertEqual(holding.status, 'holding')

    def test_stress_many_abandons_all_purged_from_history(self):
        ids = []
        for i in range(20):
            sale = Sale.objects.create(
                sale_number=f'S-PURGE-{i}',
                status='holding',
                cashier=self.user,
                subtotal=Decimal('10'),
                total=Decimal('10'),
                amount_paid=Decimal('0'),
                payment_method='cash',
                occurred_at=timezone.now(),
            )
            SaleService().cancel_holding_sale(sale)
            ids.append(sale.pk)

        default_list = SaleService().build_queryset({}, request=None)
        cancelled_tab = SaleService().build_queryset(
            {'status': 'cancelled'}, request=None
        )
        for pk in ids:
            self.assertFalse(default_list.filter(pk=pk).exists())
            self.assertFalse(cancelled_tab.filter(pk=pk).exists())
        self.assertEqual(
            Sale.objects.filter(pk__in=ids, status='discarded').count(),
            20,
        )
