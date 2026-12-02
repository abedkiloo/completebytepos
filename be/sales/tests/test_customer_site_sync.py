"""Unit / module tests for default CustomerSite sync on GPS edits."""

from decimal import Decimal
from unittest.mock import patch

from django.contrib.auth.models import User
from django.test import TestCase

from agents.models import CustomerSite
from sales.customer_site_sync import sync_default_customer_site
from sales.models import Customer


class CustomerSiteSyncUnitTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user('site_sync_u', password='x')
        self.customer = Customer.objects.create(
            name='Sync Duka',
            phone='0712999000',
            latitude=Decimal('-1.2900000'),
            longitude=Decimal('36.8200000'),
            location_accuracy=Decimal('12.00'),
            created_by=self.user,
        )

    def test_unit_creates_default_site(self):
        site = sync_default_customer_site(self.customer, user=self.user)
        self.assertIsNotNone(site)
        self.assertTrue(site.is_default)
        self.assertEqual(site.latitude, self.customer.latitude)

    def test_unit_updates_existing_default_site(self):
        first = sync_default_customer_site(self.customer, user=self.user)
        self.customer.latitude = Decimal('-1.3000000')
        self.customer.longitude = Decimal('36.8300000')
        self.customer.save(update_fields=['latitude', 'longitude'])
        second = sync_default_customer_site(self.customer, user=self.user)
        self.assertEqual(first.pk, second.pk)
        self.assertEqual(CustomerSite.objects.filter(customer=self.customer).count(), 1)
        self.assertEqual(second.latitude, Decimal('-1.3000000'))

    def test_unit_skips_when_coords_missing(self):
        bare = Customer.objects.create(name='No GPS', phone='0712999001')
        self.assertIsNone(sync_default_customer_site(bare))

    def test_module_swallows_site_create_failure(self):
        with patch(
            'agents.models.CustomerSite.objects.create',
            side_effect=RuntimeError('boom'),
        ):
            # Force create path by ensuring no default site exists.
            CustomerSite.objects.filter(customer=self.customer).delete()
            self.assertIsNone(sync_default_customer_site(self.customer, user=self.user))
