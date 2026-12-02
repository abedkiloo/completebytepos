"""Timeout retries with the same Idempotency-Key must not duplicate sales."""

import json
from decimal import Decimal

from rest_framework import status

from accounts.role_definitions import ensure_permissions, sync_default_roles
from products.models import Category, Product
from sales.models import Customer, Sale
from utils.tests.api_test_base import SalesAPITestCase


def _json(response):
    if hasattr(response, 'data'):
        return response.data
    return json.loads(response.content.decode('utf-8'))


class SaleCheckoutIdempotencyTests(SalesAPITestCase):
    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        ensure_permissions()
        sync_default_roles()
        cat = Category.objects.create(name='Idem Cat', is_active=True)
        cls.product = Product.objects.create(
            name='Idem Item',
            sku='IDEM-1',
            category=cat,
            price=Decimal('50'),
            cost=Decimal('20'),
            stock_quantity=100,
            track_stock=True,
            is_active=True,
        )

    def _payload(self):
        return {
            'items': [
                {
                    'product_id': self.product.id,
                    'quantity': 1,
                    'unit_price': '50.00',
                }
            ],
            'payment_method': 'cash',
            'amount_paid': '50.00',
            'client_channel': 'web',
        }

    def test_duplicate_create_with_same_key_replays_one_sale(self):
        from idempotency.models import IdempotencyRecord

        key = 'sale-create-idem-1'
        first = self.client.post(
            '/api/sales/',
            self._payload(),
            format='json',
            headers={'Idempotency-Key': key},
        )
        self.assertEqual(first.status_code, status.HTTP_201_CREATED, _json(first))
        sale_id = _json(first)['id']
        self.assertEqual(
            IdempotencyRecord.objects.filter(key=key).count(),
            1,
            list(IdempotencyRecord.objects.filter(key=key).values('path', 'user_id', 'method')),
        )
        second = self.client.post(
            '/api/sales/',
            self._payload(),
            format='json',
            headers={'Idempotency-Key': key},
        )
        self.assertEqual(second.status_code, status.HTTP_201_CREATED, _json(second))
        self.assertEqual(second.get('X-Idempotency-Replayed'), 'true')
        self.assertEqual(_json(second)['id'], sale_id)
        self.assertEqual(Sale.objects.filter(pk=sale_id).count(), 1)

    def test_same_key_different_body_conflicts(self):
        key = 'sale-create-idem-conflict'
        first = self.client.post(
            '/api/sales/',
            self._payload(),
            format='json',
            headers={'Idempotency-Key': key},
        )
        self.assertEqual(first.status_code, status.HTTP_201_CREATED, _json(first))
        other = dict(self._payload())
        other['amount_paid'] = '40.00'
        other['allow_partial_payment'] = True
        conflict = self.client.post(
            '/api/sales/',
            other,
            format='json',
            headers={'Idempotency-Key': key},
        )
        self.assertEqual(conflict.status_code, status.HTTP_409_CONFLICT)

    def test_customer_create_idempotency_stress(self):
        key = 'customer-create-idem-1'
        body = {
            'name': 'Idem Customer',
            'phone': '0700999888',
        }
        first = self.client.post(
            '/api/sales/customers/',
            body,
            format='json',
            headers={'Idempotency-Key': key},
        )
        self.assertIn(
            first.status_code,
            (status.HTTP_201_CREATED, status.HTTP_200_OK),
            _json(first),
        )
        cid = _json(first).get('id')
        second = self.client.post(
            '/api/sales/customers/',
            body,
            format='json',
            headers={'Idempotency-Key': key},
        )
        self.assertEqual(second.get('X-Idempotency-Replayed'), 'true')
        self.assertEqual(_json(second).get('id'), cid)
        self.assertEqual(Customer.objects.filter(pk=cid).count(), 1)
        # Stress: many replays still one customer
        for i in range(20):
            again = self.client.post(
                '/api/sales/customers/',
                body,
                format='json',
                headers={'Idempotency-Key': key},
            )
            self.assertEqual(again.get('X-Idempotency-Replayed'), 'true')
            self.assertEqual(_json(again).get('id'), cid)
        self.assertEqual(Customer.objects.filter(pk=cid).count(), 1)

    def test_anonymous_cannot_create_sale_even_with_key(self):
        self.client.credentials()
        res = self.client.post(
            '/api/sales/',
            self._payload(),
            format='json',
            HTTP_IDEMPOTENCY_KEY='anon-key',
        )
        self.assertIn(
            res.status_code,
            (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN),
        )
