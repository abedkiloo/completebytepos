"""Security tests for the Store warehouse API."""

from decimal import Decimal

from django.contrib.auth.models import User
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from accounts.models import Role, UserProfile
from accounts.role_definitions import ROLE_SALES, ensure_permissions, sync_default_roles
from products.models import Category, Color, Product, ProductVariant, Size
from store.tests.helpers import enable_store_module
from utils.tests.api_test_base import ManagerAPITestCase


class StoreSecurityTests(ManagerAPITestCase):
    """Authn, authz, privilege, and error non-leakage for Store."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        ensure_permissions()
        sync_default_roles()
        cat = Category.objects.create(name='Store Sec Cat', is_active=True)
        cls.product = Product.objects.create(
            name='Secure Soap',
            sku='STORE-SEC-1',
            category=cat,
            price=Decimal('18.00'),
            cost=Decimal('9.00'),
            stock_quantity=3,
            track_stock=True,
            is_active=True,
        )
        size = Size.objects.create(name='Secure L', code='SL', is_active=True)
        color = Color.objects.create(name='Secure Navy', is_active=True)
        cls.variant_product = Product.objects.create(
            name='Secure Shirt',
            sku='STORE-SEC-SHIRT',
            category=cat,
            price=Decimal('40.00'),
            cost=Decimal('20.00'),
            stock_quantity=2,
            track_stock=True,
            has_variants=True,
            is_active=True,
        )
        cls.variant = ProductVariant.objects.create(
            product=cls.variant_product,
            size=size,
            color=color,
            sku='STORE-SEC-SHIRT-L',
            stock_quantity=2,
            is_active=True,
        )
        cls.sales_user = User.objects.create_user(username='store_sales', password='sales123')
        UserProfile.objects.create(
            user=cls.sales_user,
            role='cashier',
            custom_role=Role.objects.get(name=ROLE_SALES),
            is_active=True,
        )
        cls.outsider = User.objects.create_user(username='store_outsider', password='out123')
        UserProfile.objects.create(
            user=cls.outsider,
            role='cashier',
            is_active=True,
        )

    def setUp(self):
        super().setUp()
        enable_store_module()

    def _client_for(self, user):
        client = APIClient()
        token = RefreshToken.for_user(user)
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')
        return client

    def test_unauthenticated_store_stock_denied(self):
        bare = APIClient()
        response = bare.get('/api/store/stock/')
        self.assertIn(response.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))

    def test_user_without_store_permission_denied(self):
        client = self._client_for(self.outsider)
        response = client.get('/api/store/stock/')
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_sales_cannot_receive_or_approve(self):
        client = self._client_for(self.sales_user)
        receive = client.post(
            '/api/store/receive/',
            {'product_id': self.product.id, 'quantity': 2},
            format='json',
        )
        self.assertEqual(receive.status_code, status.HTTP_403_FORBIDDEN)
        send = client.post(
            '/api/store/send/',
            {'lines': [{'product_id': self.product.id, 'quantity': 1}]},
            format='json',
        )
        self.assertEqual(send.status_code, status.HTTP_403_FORBIDDEN)

    def test_sales_can_request_goods(self):
        client = self._client_for(self.sales_user)
        response = client.post(
            '/api/store/request/',
            {'lines': [{'product_id': self.product.id, 'quantity': 1}]},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)

    def test_sales_cannot_settle_variance(self):
        created = self.client.post(
            '/api/store/receive/',
            {'product_id': self.product.id, 'quantity': 2},
            format='json',
        )
        self.assertEqual(created.status_code, status.HTTP_201_CREATED)
        send = self.client.post(
            '/api/store/send/',
            {'lines': [{'product_id': self.product.id, 'quantity': 2}]},
            format='json',
        )
        doc_id = send.data['id']
        line_id = send.data['lines'][0]['id']
        self.client.post(
            f'/api/store/{doc_id}/store-count/',
            {'counts': [{'line_id': line_id, 'quantity': 2}]},
            format='json',
        )
        self.client.post(f'/api/store/{doc_id}/store-approve/')
        self.client.post(
            f'/api/store/{doc_id}/shop-count/',
            {'counts': [{'line_id': line_id, 'quantity': 1}]},
            format='json',
        )
        self.client.post(f'/api/store/{doc_id}/shop-confirm/')
        sales = self._client_for(self.sales_user)
        settle = sales.post(f'/api/store/{doc_id}/settle/', {'notes': 'no'}, format='json')
        self.assertEqual(settle.status_code, status.HTTP_403_FORBIDDEN)

    def test_delete_store_document_rejected(self):
        send = self.client.post(
            '/api/store/receive/',
            {'product_id': self.product.id, 'quantity': 1},
            format='json',
        )
        self.assertEqual(send.status_code, status.HTTP_201_CREATED)
        response = self.client.delete('/api/store/1/')
        self.assertIn(
            response.status_code,
            (status.HTTP_405_METHOD_NOT_ALLOWED, status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND),
        )

    def test_unauthenticated_catalog_denied(self):
        bare = APIClient()
        response = bare.get('/api/store/catalog/')
        self.assertIn(response.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))

    def test_user_without_store_permission_cannot_read_catalog(self):
        client = self._client_for(self.outsider)
        response = client.get('/api/store/catalog/')
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_sales_can_read_shop_catalog_but_cannot_receive_variant(self):
        client = self._client_for(self.sales_user)
        catalog = client.get('/api/store/catalog/', {'search': 'Secure Shirt'})
        self.assertEqual(catalog.status_code, status.HTTP_200_OK)
        receive = client.post(
            '/api/store/receive/',
            {
                'product_id': self.variant_product.id,
                'variant_id': self.variant.id,
                'quantity': 1,
            },
            format='json',
        )
        self.assertEqual(receive.status_code, status.HTTP_403_FORBIDDEN)

    def test_catalog_error_does_not_leak_cost(self):
        response = self.client.get('/api/store/catalog/', {'search': 'missing-sku-xyz'})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        body = str(response.data).lower()
        self.assertNotIn('cost', body)
        self.assertNotIn('phone', body)

    def test_error_body_does_not_leak_cost_or_phone(self):
        response = self.client.post(
            '/api/store/receive/',
            {'product_id': 999999, 'quantity': 1},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        body = str(response.data).lower()
        self.assertNotIn('phone', body)
        self.assertNotIn('cost', body)
