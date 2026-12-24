"""Unit, integration, module, stress, and corrected-functionality tests for Store."""

from decimal import Decimal

from django.contrib.auth.models import User
from django.core.exceptions import ValidationError
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from accounts.models import Role, UserProfile
from accounts.role_definitions import ROLE_SALES, ensure_permissions, sync_default_roles
from products.models import Category, Color, Product, ProductVariant, Size
from settings.models import ModuleSettings
from store.access import purchases_land_in_store, store_module_enabled
from store.models import StoreStock, StoreTransfer
from store.services import StoreService, _catalog_name, _variant_label
from store.tests.helpers import disable_store_module, enable_store_module
from utils.tests.api_test_base import ManagerAPITestCase
from utils.tests.module_setting_helpers import enable_inventory_api_features


class StoreServiceUnitTests(ManagerAPITestCase):
    """Pure service rules: receive, bounds, two-count math."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cat = Category.objects.create(name='Store Cat', is_active=True)
        cls.product = Product.objects.create(
            name='Warehouse Soap',
            sku='STORE-SOAP-1',
            category=cat,
            price=Decimal('40.00'),
            cost=Decimal('20.00'),
            stock_quantity=8,
            low_stock_threshold=3,
            track_stock=True,
            is_active=True,
        )

    def setUp(self):
        super().setUp()
        enable_store_module()
        self.svc = StoreService()

    def test_receive_increases_store_qty_not_shop_qty(self):
        self.svc.receive(product_id=self.product.id, quantity=5, user=self.manager_user)
        self.product.refresh_from_db()
        row = StoreStock.objects.get(product=self.product, variant_key=0)
        self.assertEqual(row.quantity, 5)
        self.assertEqual(self.product.stock_quantity, 8)

    def test_receive_rejects_zero_and_over_max(self):
        with self.assertRaises(ValidationError):
            self.svc.receive(product_id=self.product.id, quantity=0)
        with self.assertRaises(ValidationError):
            self.svc.receive(product_id=self.product.id, quantity=1_000_001)

    def test_adjust_rejects_zero(self):
        with self.assertRaises(ValidationError):
            self.svc.adjust(product_id=self.product.id, quantity=0)

    def test_missing_store_row_is_fail_closed(self):
        ModuleSettings.objects.filter(module_name='store').delete()
        self.assertFalse(store_module_enabled())
        self.assertFalse(purchases_land_in_store())

    def test_two_count_send_does_not_raise_shop_until_confirm(self):
        self.svc.receive(product_id=self.product.id, quantity=10, user=self.manager_user)
        transfer = self.svc.create_send(
            lines=[{'product_id': self.product.id, 'quantity': 4}],
            user=self.manager_user,
        )
        line = transfer.lines.get()
        self.svc.store_count(
            transfer.id,
            counts=[{'line_id': line.id, 'quantity': 4}],
            user=self.manager_user,
        )
        self.svc.store_approve(transfer.id, user=self.manager_user)
        self.product.refresh_from_db()
        self.assertEqual(StoreStock.objects.get(product=self.product, variant_key=0).quantity, 6)
        self.assertEqual(self.product.stock_quantity, 8)
        transfer.refresh_from_db()
        self.assertEqual(transfer.status, StoreTransfer.STATUS_IN_TRANSIT)
        self.svc.shop_count(
            transfer.id,
            counts=[{'line_id': line.id, 'quantity': 3, 'damaged_qty': 0}],
            user=self.manager_user,
        )
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 8)
        self.svc.shop_confirm(transfer.id, user=self.manager_user)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 11)
        transfer.refresh_from_db()
        self.assertEqual(transfer.status, StoreTransfer.STATUS_VARIANCE_OPEN)

    def test_store_cannot_approve_more_than_on_hand(self):
        self.svc.receive(product_id=self.product.id, quantity=2, user=self.manager_user)
        transfer = self.svc.create_send(
            lines=[{'product_id': self.product.id, 'quantity': 5}],
            user=self.manager_user,
        )
        line = transfer.lines.get()
        with self.assertRaises(ValidationError):
            self.svc.store_count(
                transfer.id,
                counts=[{'line_id': line.id, 'quantity': 5}],
                user=self.manager_user,
            )


class StoreAPIIntegrationTests(ManagerAPITestCase):
    """HTTP paths for receive, request, send, confirm, and reports."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cat = Category.objects.create(name='Store API Cat', is_active=True)
        cls.product = Product.objects.create(
            name='Warehouse Oil',
            sku='STORE-OIL-1',
            category=cat,
            price=Decimal('80.00'),
            cost=Decimal('50.00'),
            stock_quantity=4,
            track_stock=True,
            is_active=True,
        )

    def setUp(self):
        super().setUp()
        enable_store_module()
        enable_inventory_api_features()

    def test_receive_and_stock_list(self):
        created = self.client.post(
            '/api/store/receive/',
            {'product_id': self.product.id, 'quantity': 6},
            format='json',
        )
        self.assertEqual(created.status_code, status.HTTP_201_CREATED)
        listed = self.client.get('/api/store/stock/')
        self.assertEqual(listed.status_code, status.HTTP_200_OK)
        row = next(r for r in listed.data['results'] if r['product_id'] == self.product.id)
        self.assertEqual(row['store_qty'], 6)
        self.assertEqual(row['shop_qty'], 4)

    def test_full_request_flow(self):
        self.client.post(
            '/api/store/receive/',
            {'product_id': self.product.id, 'quantity': 7},
            format='json',
        )
        requested = self.client.post(
            '/api/store/request/',
            {'lines': [{'product_id': self.product.id, 'quantity': 3}]},
            format='json',
        )
        self.assertEqual(requested.status_code, status.HTTP_201_CREATED)
        doc_id = requested.data['id']
        line_id = requested.data['lines'][0]['id']
        counted = self.client.post(
            f'/api/store/{doc_id}/store-count/',
            {'counts': [{'line_id': line_id, 'quantity': 3}]},
            format='json',
        )
        self.assertEqual(counted.status_code, status.HTTP_200_OK)
        approved = self.client.post(f'/api/store/{doc_id}/store-approve/')
        self.assertEqual(approved.status_code, status.HTTP_200_OK)
        self.assertEqual(approved.data['status'], 'in_transit')
        shop_count = self.client.post(
            f'/api/store/{doc_id}/shop-count/',
            {'counts': [{'line_id': line_id, 'quantity': 3}]},
            format='json',
        )
        self.assertEqual(shop_count.status_code, status.HTTP_200_OK)
        confirmed = self.client.post(f'/api/store/{doc_id}/shop-confirm/')
        self.assertEqual(confirmed.status_code, status.HTTP_200_OK)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 7)

    def test_report_compares_store_and_shop(self):
        self.client.post(
            '/api/store/receive/',
            {'product_id': self.product.id, 'quantity': 2},
            format='json',
        )
        report = self.client.get('/api/store/report/')
        self.assertEqual(report.status_code, status.HTTP_200_OK)
        self.assertGreaterEqual(report.data['store_qty'], 2)
        self.assertGreaterEqual(report.data['shop_qty'], 4)


class StoreModuleGateTests(ManagerAPITestCase):
    """Store off keeps shop purchases; Store on routes purchases to warehouse."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cat = Category.objects.create(name='Store Gate Cat', is_active=True)
        cls.product = Product.objects.create(
            name='Gate Soap',
            sku='STORE-GATE-1',
            category=cat,
            price=Decimal('30.00'),
            cost=Decimal('10.00'),
            stock_quantity=5,
            track_stock=True,
            is_active=True,
        )

    def setUp(self):
        super().setUp()
        enable_inventory_api_features()

    def test_store_api_403_when_module_off(self):
        disable_store_module()
        response = self.client.get('/api/store/stock/')
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_purchase_goes_to_shop_when_store_off(self):
        disable_store_module()
        response = self.client.post(
            '/api/inventory/purchase/',
            {
                'product_id': self.product.id,
                'quantity': 3,
                'price_mode': 'old',
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 8)
        self.assertFalse(StoreStock.objects.filter(product=self.product).exists())

    def test_purchase_lands_in_store_when_store_on(self):
        enable_store_module()
        response = self.client.post(
            '/api/inventory/purchase/',
            {
                'product_id': self.product.id,
                'quantity': 3,
                'price_mode': 'old',
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data.get('destination'), 'store')
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 5)
        self.assertEqual(StoreStock.objects.get(product=self.product, variant_key=0).quantity, 3)

    def test_shop_flow_hidden_when_sales_off(self):
        enable_store_module(sales=False)
        ModuleSettings.objects.update_or_create(
            module_name='sales',
            defaults={'description': 'sales', 'is_enabled': False},
        )
        response = self.client.post(
            '/api/store/request/',
            {'lines': [{'product_id': self.product.id, 'quantity': 1}]},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        receive = self.client.post(
            '/api/store/receive/',
            {'product_id': self.product.id, 'quantity': 1},
            format='json',
        )
        self.assertEqual(receive.status_code, status.HTTP_201_CREATED)


class StoreStressTests(ManagerAPITestCase):
    """Bulk receive and repeated stock reads stay correct."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cat = Category.objects.create(name='Store Stress Cat', is_active=True)
        cls.product = Product.objects.create(
            name='Stress Soap',
            sku='STORE-STRESS-1',
            category=cat,
            price=Decimal('15.00'),
            cost=Decimal('7.00'),
            stock_quantity=1,
            track_stock=True,
            is_active=True,
        )

    def setUp(self):
        super().setUp()
        enable_store_module()

    def test_two_hundred_receives_and_reads(self):
        svc = StoreService()
        for _ in range(200):
            svc.receive(product_id=self.product.id, quantity=1, user=self.manager_user)
        row = StoreStock.objects.get(product=self.product, variant_key=0)
        self.assertEqual(row.quantity, 200)
        for _ in range(50):
            listed = self.client.get('/api/store/stock/', {'search': 'Stress'})
            self.assertEqual(listed.status_code, status.HTTP_200_OK)
            match = next(r for r in listed.data['results'] if r['product_id'] == self.product.id)
            self.assertEqual(match['store_qty'], 200)
            self.assertEqual(match['shop_qty'], 1)


class StoreCorrectedFunctionalityTests(ManagerAPITestCase):
    """Shop stock stays the POS balance; variance does not silently enter shop."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cat = Category.objects.create(name='Store Fix Cat', is_active=True)
        cls.product = Product.objects.create(
            name='Fix Soap',
            sku='STORE-FIX-1',
            category=cat,
            price=Decimal('22.00'),
            cost=Decimal('11.00'),
            stock_quantity=9,
            track_stock=True,
            is_active=True,
        )

    def setUp(self):
        super().setUp()
        enable_store_module()

    def test_shop_confirm_uses_counted_qty_not_sent_qty(self):
        svc = StoreService()
        svc.receive(product_id=self.product.id, quantity=5, user=self.manager_user)
        transfer = svc.create_send(
            lines=[{'product_id': self.product.id, 'quantity': 5}],
            user=self.manager_user,
        )
        line = transfer.lines.get()
        svc.store_count(transfer.id, counts=[{'line_id': line.id, 'quantity': 5}], user=self.manager_user)
        svc.store_approve(transfer.id, user=self.manager_user)
        svc.shop_count(
            transfer.id,
            counts=[{'line_id': line.id, 'quantity': 4, 'damaged_qty': 1}],
            user=self.manager_user,
        )
        svc.shop_confirm(transfer.id, user=self.manager_user)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 12)
        transfer.refresh_from_db()
        self.assertEqual(transfer.status, StoreTransfer.STATUS_VARIANCE_OPEN)

    def test_return_drops_shop_then_raises_store(self):
        svc = StoreService()
        transfer = svc.create_return(
            lines=[{'product_id': self.product.id, 'quantity': 2}],
            user=self.manager_user,
        )
        line = transfer.lines.get()
        svc.shop_count_out(
            transfer.id,
            counts=[{'line_id': line.id, 'quantity': 2}],
            user=self.manager_user,
        )
        svc.shop_confirm_out(transfer.id, user=self.manager_user)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 7)
        self.assertFalse(StoreStock.objects.filter(product=self.product, quantity__gt=0).exists())
        svc.store_count_in(
            transfer.id,
            counts=[{'line_id': line.id, 'quantity': 2}],
            user=self.manager_user,
        )
        svc.store_confirm_in(transfer.id, user=self.manager_user)
        self.assertEqual(StoreStock.objects.get(product=self.product, variant_key=0).quantity, 2)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 7)


class StoreCatalogUnitTests(ManagerAPITestCase):
    """Store lines come from the shop catalog, including variant names."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cat = Category.objects.create(name='Store Catalog Cat', is_active=True)
        cls.size = Size.objects.create(name='Large', code='L', is_active=True)
        cls.color = Color.objects.create(name='Blue', is_active=True)
        cls.shirt = Product.objects.create(
            name='Shop Shirt',
            sku='SHOP-SHIRT-1',
            category=cat,
            price=Decimal('90.00'),
            cost=Decimal('40.00'),
            stock_quantity=6,
            track_stock=True,
            has_variants=True,
            is_active=True,
        )
        cls.variant = ProductVariant.objects.create(
            product=cls.shirt,
            size=cls.size,
            color=cls.color,
            sku='SHOP-SHIRT-1-L-BLU',
            stock_quantity=6,
            is_active=True,
        )

    def setUp(self):
        super().setUp()
        enable_store_module()
        self.svc = StoreService()

    def test_variant_label_uses_size_and_colour(self):
        self.assertEqual(_variant_label(self.variant), 'Large / Blue')
        self.assertEqual(_catalog_name(self.shirt, self.variant), 'Shop Shirt (Large / Blue)')
        self.assertEqual(_variant_label(None), '')

    def test_list_stock_uses_shop_variant_name(self):
        rows = self.svc.list_stock(search='Shop Shirt')['results']
        match = next(r for r in rows if r['variant_id'] == self.variant.id)
        self.assertEqual(match['name'], 'Shop Shirt (Large / Blue)')
        self.assertEqual(match['sku'], 'SHOP-SHIRT-1-L-BLU')
        self.assertEqual(match['shop_qty'], 6)
        self.assertEqual(match['store_qty'], 0)

    def test_receive_variant_requires_variant_id(self):
        with self.assertRaises(ValidationError):
            self.svc.receive(product_id=self.shirt.id, quantity=2, user=self.manager_user)
        self.svc.receive(
            product_id=self.shirt.id,
            variant_id=self.variant.id,
            quantity=2,
            user=self.manager_user,
        )
        row = StoreStock.objects.get(product=self.shirt, variant_key=self.variant.id)
        self.assertEqual(row.quantity, 2)
        self.variant.refresh_from_db()
        self.assertEqual(self.variant.stock_quantity, 6)


class StoreCatalogAPITests(ManagerAPITestCase):
    """HTTP catalog lists shop products; Store does not invent dummy rows."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cat = Category.objects.create(name='Store Catalog API Cat', is_active=True)
        cls.size = Size.objects.create(name='Medium', code='M', is_active=True)
        cls.color = Color.objects.create(name='Green', is_active=True)
        cls.product = Product.objects.create(
            name='Catalog Trousers',
            sku='SHOP-TROU-1',
            category=cat,
            price=Decimal('70.00'),
            cost=Decimal('30.00'),
            stock_quantity=3,
            track_stock=True,
            has_variants=True,
            is_active=True,
        )
        cls.variant = ProductVariant.objects.create(
            product=cls.product,
            size=cls.size,
            color=cls.color,
            sku='SHOP-TROU-1-M-GRN',
            stock_quantity=3,
            is_active=True,
        )

    def setUp(self):
        super().setUp()
        enable_store_module()

    def test_catalog_returns_shop_variant_line(self):
        response = self.client.get('/api/store/catalog/', {'search': 'Trousers'})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        match = next(r for r in response.data['results'] if r['variant_id'] == self.variant.id)
        self.assertEqual(match['name'], 'Catalog Trousers (Medium / Green)')
        self.assertEqual(match['product_id'], self.product.id)

    def test_receive_shop_variant_into_store(self):
        created = self.client.post(
            '/api/store/receive/',
            {
                'product_id': self.product.id,
                'variant_id': self.variant.id,
                'quantity': 4,
            },
            format='json',
        )
        self.assertEqual(created.status_code, status.HTTP_201_CREATED)
        listed = self.client.get('/api/store/stock/', {'search': 'Trousers'})
        match = next(r for r in listed.data['results'] if r['variant_id'] == self.variant.id)
        self.assertEqual(match['store_qty'], 4)
        self.assertEqual(match['shop_qty'], 3)

    def test_catalog_403_when_store_module_off(self):
        disable_store_module()
        response = self.client.get('/api/store/catalog/')
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)


class StoreCatalogStressTests(ManagerAPITestCase):
    """Repeated catalog reads of shop variants stay correct."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cat = Category.objects.create(name='Store Catalog Stress Cat', is_active=True)
        size = Size.objects.create(name='Small', code='S', is_active=True)
        color = Color.objects.create(name='Black', is_active=True)
        cls.product = Product.objects.create(
            name='Stress Jacket',
            sku='SHOP-JKT-1',
            category=cat,
            price=Decimal('120.00'),
            cost=Decimal('60.00'),
            stock_quantity=2,
            track_stock=True,
            has_variants=True,
            is_active=True,
        )
        cls.variant = ProductVariant.objects.create(
            product=cls.product,
            size=size,
            color=color,
            sku='SHOP-JKT-1-S-BLK',
            stock_quantity=2,
            is_active=True,
        )

    def setUp(self):
        super().setUp()
        enable_store_module()

    def test_two_hundred_catalog_reads(self):
        StoreService().receive(
            product_id=self.product.id,
            variant_id=self.variant.id,
            quantity=1,
            user=self.manager_user,
        )
        for _ in range(200):
            listed = self.client.get('/api/store/catalog/', {'search': 'Jacket'})
            self.assertEqual(listed.status_code, status.HTTP_200_OK)
            match = next(r for r in listed.data['results'] if r['variant_id'] == self.variant.id)
            self.assertEqual(match['name'], 'Stress Jacket (Small / Black)')
            self.assertEqual(match['store_qty'], 1)


class StoreCatalogCorrectedTests(ManagerAPITestCase):
    """Shop variant products stay visible on Store with shop names."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cat = Category.objects.create(name='Store Catalog Fix Cat', is_active=True)
        size = Size.objects.create(name='XL', code='XL', is_active=True)
        color = Color.objects.create(name='White', is_active=True)
        cls.product = Product.objects.create(
            name='Fix Coat',
            sku='SHOP-COAT-1',
            category=cat,
            price=Decimal('150.00'),
            cost=Decimal('80.00'),
            stock_quantity=5,
            track_stock=True,
            has_variants=True,
            is_active=True,
        )
        cls.variant = ProductVariant.objects.create(
            product=cls.product,
            size=size,
            color=color,
            sku='SHOP-COAT-1-XL-WHT',
            stock_quantity=5,
            is_active=True,
        )

    def setUp(self):
        super().setUp()
        enable_store_module()

    def test_store_stock_lists_shop_variant_instead_of_hiding_it(self):
        listed = self.client.get('/api/store/stock/', {'search': 'Fix Coat'})
        self.assertEqual(listed.status_code, status.HTTP_200_OK)
        names = [row['name'] for row in listed.data['results']]
        self.assertIn('Fix Coat (XL / White)', names)
        self.assertNotIn('Warehouse Soap', names)
