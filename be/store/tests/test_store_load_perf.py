"""Store page load: bulk qty maps, query bounds, module gates, and security."""

from decimal import Decimal

from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework import status
from rest_framework.test import APIClient

from products.models import Category, Product
from store.models import StoreStock, StoreTransfer
from store.services import StoreService, _in_transit_map, _store_qty_map
from store.tests.helpers import disable_store_module, enable_store_module
from utils.tests.api_test_base import ManagerAPITestCase


def _make_products(prefix, count, category):
    """
    Create simple tracked shop products for load tests.

    Args:
        prefix: SKU/name prefix, non-empty.
        count: How many products to create, 1–80.
        category: Existing ``Category``.

    Returns:
        List of created ``Product`` rows.
    """
    rows = []
    for index in range(count):
        rows.append(
            Product.objects.create(
                name=f'{prefix} {index + 1}',
                sku=f'{prefix}-{index + 1}',
                category=category,
                price=Decimal('10.00'),
                cost=Decimal('4.00'),
                stock_quantity=2,
                track_stock=True,
                is_active=True,
            )
        )
    return rows


class StoreLoadUnitTests(ManagerAPITestCase):
    """Bulk maps return the same qty a per-line lookup would."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cat = Category.objects.create(name='Store Load Unit Cat', is_active=True)
        cls.product = Product.objects.create(
            name='Load Soap',
            sku='STORE-LOAD-1',
            category=cat,
            price=Decimal('12.00'),
            cost=Decimal('5.00'),
            stock_quantity=4,
            track_stock=True,
            is_active=True,
        )

    def setUp(self):
        super().setUp()
        enable_store_module()
        self.svc = StoreService()

    def test_store_qty_map_empty_and_after_receive(self):
        self.assertEqual(_store_qty_map().get((self.product.id, 0), 0), 0)
        self.svc.receive(product_id=self.product.id, quantity=7, user=self.manager_user)
        self.assertEqual(_store_qty_map()[(self.product.id, 0)], 7)

    def test_in_transit_map_counts_approved_send(self):
        self.svc.receive(product_id=self.product.id, quantity=5, user=self.manager_user)
        transfer = self.svc.create_send(
            lines=[{'product_id': self.product.id, 'quantity': 2}],
            user=self.manager_user,
        )
        line = transfer.lines.get()
        self.svc.store_count(
            transfer.id,
            counts=[{'line_id': line.id, 'quantity': 2}],
            user=self.manager_user,
        )
        self.svc.store_approve(transfer.id, user=self.manager_user)
        self.assertEqual(_in_transit_map()[(self.product.id, 0)], 2)
        listed = self.svc.list_stock(search='Load Soap')['results'][0]
        self.assertEqual(listed['store_qty'], 3)
        self.assertEqual(listed['in_transit'], 2)
        self.assertEqual(listed['shop_qty'], 4)


class StoreLoadIntegrationTests(ManagerAPITestCase):
    """HTTP stock, catalog, report, and transfers stay correct after bulk load."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cat = Category.objects.create(name='Store Load API Cat', is_active=True)
        cls.product = Product.objects.create(
            name='Load Oil',
            sku='STORE-LOAD-OIL',
            category=cat,
            price=Decimal('20.00'),
            cost=Decimal('8.00'),
            stock_quantity=6,
            track_stock=True,
            is_active=True,
        )

    def setUp(self):
        super().setUp()
        enable_store_module()
        StoreService().receive(product_id=self.product.id, quantity=3, user=self.manager_user)

    def test_stock_catalog_report_and_transfers_load(self):
        stock = self.client.get('/api/store/stock/', {'search': 'Load Oil'})
        catalog = self.client.get('/api/store/catalog/', {'search': 'Load Oil'})
        report = self.client.get('/api/store/report/')
        transfers = self.client.get('/api/store/transfers/')
        self.assertEqual(stock.status_code, status.HTTP_200_OK)
        self.assertEqual(catalog.status_code, status.HTTP_200_OK)
        self.assertEqual(report.status_code, status.HTTP_200_OK)
        self.assertEqual(transfers.status_code, status.HTTP_200_OK)
        match = next(row for row in stock.data['results'] if row['product_id'] == self.product.id)
        self.assertEqual(match['store_qty'], 3)
        self.assertEqual(match['shop_qty'], 6)
        self.assertGreaterEqual(report.data['store_qty'], 3)


class StoreLoadModuleTests(ManagerAPITestCase):
    """Store load endpoints stay fail-closed when the module is off."""

    def setUp(self):
        super().setUp()
        enable_store_module()

    def test_stock_and_report_403_when_store_module_off(self):
        disable_store_module()
        self.assertEqual(self.client.get('/api/store/stock/').status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(self.client.get('/api/store/report/').status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(self.client.get('/api/store/transfers/').status_code, status.HTTP_403_FORBIDDEN)


class StoreLoadStressTests(ManagerAPITestCase):
    """Query count stays bounded as the catalog grows."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cls.category = Category.objects.create(name='Store Load Stress Cat', is_active=True)
        cls.small = _make_products('LOADS', 4, cls.category)

    def setUp(self):
        super().setUp()
        enable_store_module()
        svc = StoreService()
        for product in self.small:
            svc.receive(product_id=product.id, quantity=1, user=self.manager_user)

    def test_list_stock_queries_do_not_grow_with_catalog_size(self):
        svc = StoreService()
        with CaptureQueriesContext(connection) as small:
            svc.list_stock(page_size=200)
        extra = _make_products('LOADL', 20, self.category)
        for product in extra:
            svc.receive(product_id=product.id, quantity=1, user=self.manager_user)
        with CaptureQueriesContext(connection) as large:
            rows = svc.list_stock(page_size=200)['results']
        self.assertGreaterEqual(len(rows), 24)
        self.assertLessEqual(len(large.captured_queries), len(small.captured_queries) + 4)
        self.assertLess(len(large.captured_queries), 20)

    def test_report_does_not_rebuild_catalog_per_page(self):
        extra = _make_products('LOADR', 12, self.category)
        svc = StoreService()
        for product in extra:
            svc.receive(product_id=product.id, quantity=1, user=self.manager_user)
        with CaptureQueriesContext(connection) as captured:
            payload = svc.report()
        self.assertGreaterEqual(payload['store_qty'], 12)
        self.assertLess(len(captured.captured_queries), 20)


class StoreLoadCorrectedTests(ManagerAPITestCase):
    """The old per-product StoreStock and transit queries stay gone."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cat = Category.objects.create(name='Store Load Fix Cat', is_active=True)
        cls.products = _make_products('LOADF', 8, cat)

    def setUp(self):
        super().setUp()
        enable_store_module()
        svc = StoreService()
        for product in self.products:
            svc.receive(product_id=product.id, quantity=2, user=self.manager_user)

    def test_stock_list_does_not_query_storestock_once_per_product(self):
        with CaptureQueriesContext(connection) as captured:
            response = self.client.get('/api/store/stock/', {'page_size': 200})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        stock_sql = [
            query['sql']
            for query in captured.captured_queries
            if 'store_storestock' in query['sql'].lower()
        ]
        self.assertLessEqual(len(stock_sql), 2)
        transit_sql = [
            query['sql']
            for query in captured.captured_queries
            if 'store_storetransferline' in query['sql'].lower()
        ]
        self.assertLessEqual(len(transit_sql), 3)

    def test_transfer_list_does_not_query_storestock_once_per_line(self):
        svc = StoreService()
        for product in self.products:
            svc.create_send(
                lines=[{'product_id': product.id, 'quantity': 1}],
                user=self.manager_user,
            )
        with CaptureQueriesContext(connection) as captured:
            response = self.client.get('/api/store/transfers/')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertGreaterEqual(len(response.data), 8)
        stock_sql = [
            query['sql']
            for query in captured.captured_queries
            if 'store_storestock' in query['sql'].lower()
        ]
        self.assertLessEqual(len(stock_sql), 2)


class StoreLoadSecurityTests(ManagerAPITestCase):
    """Unauthenticated and wrong-role callers cannot read Store load APIs."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cat = Category.objects.create(name='Store Load Sec Cat', is_active=True)
        cls.product = Product.objects.create(
            name='Load Secure',
            sku='STORE-LOAD-SEC',
            category=cat,
            price=Decimal('9.00'),
            cost=Decimal('3.00'),
            stock_quantity=1,
            track_stock=True,
            is_active=True,
        )

    def setUp(self):
        super().setUp()
        enable_store_module()

    def test_unauthenticated_store_load_is_denied(self):
        client = APIClient()
        for path in ('/api/store/stock/', '/api/store/catalog/', '/api/store/report/', '/api/store/transfers/'):
            response = client.get(path)
            self.assertIn(response.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))

    def test_stock_payload_does_not_leak_cost_fields(self):
        StoreService().receive(product_id=self.product.id, quantity=1, user=self.manager_user)
        response = self.client.get('/api/store/stock/', {'search': 'Load Secure'})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        row = next(item for item in response.data['results'] if item['product_id'] == self.product.id)
        self.assertNotIn('unit_cost', row)
        self.assertNotIn('queued_cost', row)
        self.assertNotIn('cost', row)
        self.assertEqual(StoreStock.objects.filter(product=self.product).count(), 1)
        self.assertEqual(StoreTransfer.objects.count(), 0)
