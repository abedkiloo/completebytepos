"""Abandoned cancelled holdings must not appear as sales history."""

from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from django.utils import timezone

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
