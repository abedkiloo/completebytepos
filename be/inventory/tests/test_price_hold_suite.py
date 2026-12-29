"""
Hold selling price and cost until current stock finishes.

Covers unit, integration, module, stress, corrected-functionality, and security.
"""

from decimal import Decimal

from django.contrib.auth.models import User
from django.core.exceptions import ValidationError
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from accounts.models import Role, UserProfile
from accounts.role_definitions import ROLE_SALES, ensure_permissions, sync_default_roles
from inventory.models import StockLayer
from inventory.price_hold import (
    apply_catalog_price_cost_change,
    apply_queued_prices_if_empty,
    queued_or_live_cost,
    queued_or_live_price,
)
from inventory.services import StockMovementService
from products.models import Category, Color, Product, ProductVariant, Size
from sales.services import SaleService
from settings.settings_service import SettingsService
from settings.test_utils import disable_maker_checker
from store.models import StoreStock
from store.services import StoreService
from store.tests.helpers import enable_store_module
from utils.tests.api_test_base import ManagerAPITestCase
from utils.tests.module_setting_helpers import enable_products_list_api_fields


def _product(*, stock=10, price='100.00', cost='40.00', sku='HOLD-1'):
    cat, _ = Category.objects.get_or_create(name='Hold Cat', defaults={'is_active': True})
    return Product.objects.create(
        name=f'Hold Oil {sku}',
        sku=sku,
        category=cat,
        price=Decimal(price),
        cost=Decimal(cost),
        stock_quantity=stock,
        track_stock=True,
        is_active=True,
    )


class PriceHoldUnitTests(TestCase):
    """Helpers for queue vs immediate apply."""

    def setUp(self):
        disable_maker_checker()
        SettingsService.set('inventory', 'hold_old_price_until_stock_finishes', True)

    def test_money_rejects_negative_and_over_max(self):
        product = _product(sku='HOLD-UNIT-1')
        with self.assertRaises(ValidationError):
            apply_catalog_price_cost_change(product_id=product.id, selling_price='-1')
        with self.assertRaises(ValidationError):
            apply_catalog_price_cost_change(product_id=product.id, cost='100000000')

    def test_qty_zero_applies_immediately(self):
        product = _product(stock=0, sku='HOLD-UNIT-0')
        result = apply_catalog_price_cost_change(
            product_id=product.id,
            selling_price='130.00',
            cost='55.00',
        )
        product.refresh_from_db()
        self.assertFalse(result['held'])
        self.assertEqual(product.price, Decimal('130.00'))
        self.assertEqual(product.cost, Decimal('55.00'))
        self.assertIsNone(product.queued_price)
        self.assertEqual(product.stock_quantity, 0)

    def test_queued_or_live_prefers_waiting_amounts(self):
        product = _product(sku='HOLD-UNIT-Q')
        apply_catalog_price_cost_change(
            product_id=product.id,
            selling_price='150.00',
            cost='70.00',
        )
        product.refresh_from_db()
        self.assertEqual(queued_or_live_price(product), Decimal('150.00'))
        self.assertEqual(queued_or_live_cost(product), Decimal('70.00'))
        self.assertEqual(product.price, Decimal('100.00'))


class PriceHoldCorrectedTests(TestCase):
    """User-facing hold: remaining pieces keep old price and cost."""

    def setUp(self):
        disable_maker_checker()
        SettingsService.set('inventory', 'hold_old_price_until_stock_finishes', True)
        self.user = User.objects.create_superuser('hold_admin', 'hold@example.com', 'x')
        self.inv = StockMovementService()
        self.sales = SaleService()

    def test_qty_ten_keeps_old_price_until_those_ten_finish(self):
        product = _product(stock=10, sku='HOLD-TEN')
        apply_catalog_price_cost_change(
            product_id=product.id,
            selling_price='180.00',
            cost='90.00',
        )
        product.refresh_from_db()
        self.assertEqual(product.stock_quantity, 10)
        self.assertEqual(product.price, Decimal('100.00'))
        self.assertEqual(product.cost, Decimal('40.00'))
        self.assertEqual(product.queued_price, Decimal('180.00'))
        self.assertEqual(product.queued_cost, Decimal('90.00'))

        sale = self.sales.create_sale(
            {
                'sale_type': 'pos',
                'payment_method': 'cash',
                'amount_paid': Decimal('1000.00'),
            },
            [{'product_id': product.id, 'quantity': 10}],
            self.user,
        )
        item = sale.items.get()
        self.assertEqual(item.unit_cost, Decimal('40.00'))
        allocation = item.layer_allocations.get()
        self.assertEqual(allocation.unit_sell_price, Decimal('100.00'))
        self.assertEqual(allocation.unit_cost, Decimal('40.00'))
        product.refresh_from_db()
        self.assertEqual(product.stock_quantity, 0)
        self.assertEqual(product.price, Decimal('180.00'))
        self.assertEqual(product.cost, Decimal('90.00'))
        self.assertIsNone(product.queued_price)
        self.assertIsNone(product.queued_cost)

    def test_new_quantity_picks_waiting_price_and_cost(self):
        product = _product(stock=10, sku='HOLD-NEWQ')
        apply_catalog_price_cost_change(
            product_id=product.id,
            selling_price='180.00',
            cost='90.00',
        )
        self.inv.purchase_stock(
            product_id=product.id,
            variant_id=None,
            quantity=5,
            user=self.user,
        )
        product.refresh_from_db()
        self.assertEqual(product.stock_quantity, 15)
        self.assertEqual(product.price, Decimal('100.00'))
        newest = (
            StockLayer.objects.filter(product=product, qty_remaining__gt=0)
            .order_by('-received_at', '-id')
            .first()
        )
        self.assertEqual(newest.unit_sell_price, Decimal('180.00'))
        self.assertEqual(newest.unit_cost, Decimal('90.00'))

    def test_completed_sale_is_not_rewritten(self):
        product = _product(stock=4, sku='HOLD-SALE')
        sale = self.sales.create_sale(
            {
                'sale_type': 'pos',
                'payment_method': 'cash',
                'amount_paid': Decimal('400.00'),
            },
            [{'product_id': product.id, 'quantity': 1}],
            self.user,
        )
        apply_catalog_price_cost_change(
            product_id=product.id,
            selling_price='250.00',
            cost='80.00',
        )
        item = sale.items.get()
        item.refresh_from_db()
        self.assertEqual(item.unit_price, Decimal('100.00'))
        self.assertEqual(item.unit_cost, Decimal('40.00'))


class PriceHoldModuleTests(TestCase):
    """Setting off applies the new amounts to every remaining piece."""

    def setUp(self):
        disable_maker_checker()

    def test_setting_off_rewrites_remaining_stock(self):
        SettingsService.set('inventory', 'hold_old_price_until_stock_finishes', False)
        product = _product(stock=10, sku='HOLD-OFF')
        apply_catalog_price_cost_change(
            product_id=product.id,
            selling_price='175.00',
            cost='66.00',
        )
        product.refresh_from_db()
        self.assertEqual(product.price, Decimal('175.00'))
        self.assertEqual(product.cost, Decimal('66.00'))
        self.assertIsNone(product.queued_price)
        self.assertEqual(product.stock_quantity, 10)

    def test_setting_on_holds_remaining_stock(self):
        SettingsService.set('inventory', 'hold_old_price_until_stock_finishes', True)
        product = _product(stock=10, sku='HOLD-ON')
        apply_catalog_price_cost_change(
            product_id=product.id,
            selling_price='175.00',
            cost='66.00',
        )
        product.refresh_from_db()
        self.assertEqual(product.price, Decimal('100.00'))
        self.assertEqual(product.queued_price, Decimal('175.00'))


class PriceHoldStoreTests(TestCase):
    """Store cost uses the same hold rule."""

    def setUp(self):
        disable_maker_checker()
        enable_store_module()
        SettingsService.set('inventory', 'hold_old_price_until_stock_finishes', True)
        self.user = User.objects.create_superuser('hold_store', 'hs@example.com', 'x')
        self.svc = StoreService()

    def test_store_qty_keeps_old_cost_until_empty(self):
        product = _product(stock=0, sku='HOLD-STORE')
        self.svc.receive(
            product_id=product.id,
            quantity=10,
            unit_cost=Decimal('40.00'),
            user=self.user,
        )
        apply_catalog_price_cost_change(product_id=product.id, cost='90.00')
        row = StoreStock.objects.get(product=product, variant_key=0)
        self.assertEqual(row.quantity, 10)
        self.assertEqual(row.unit_cost, Decimal('40.00'))
        self.assertEqual(row.queued_cost, Decimal('90.00'))
        self.svc.adjust(product_id=product.id, quantity=-10, user=self.user)
        row.refresh_from_db()
        self.assertEqual(row.quantity, 0)
        self.assertEqual(row.unit_cost, Decimal('90.00'))
        self.assertIsNone(row.queued_cost)


class PriceHoldIntegrationTests(ManagerAPITestCase):
    """PATCH product price without changing stock."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        enable_products_list_api_fields()
        cls.admin = User.objects.create_superuser('hold_api', 'hold-api@example.com', 'x')
        cls.product = _product(stock=8, sku='HOLD-API')

    def setUp(self):
        super().setUp()
        disable_maker_checker()
        SettingsService.set('inventory', 'hold_old_price_until_stock_finishes', True)
        token = RefreshToken.for_user(self.admin)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')

    def test_patch_price_and_cost_leaves_quantity(self):
        response = self.client.patch(
            f'/api/products/{self.product.id}/',
            {'price': '140.00', 'cost': '60.00'},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 8)
        self.assertEqual(self.product.price, Decimal('100.00'))
        self.assertEqual(self.product.queued_price, Decimal('140.00'))
        self.assertEqual(self.product.queued_cost, Decimal('60.00'))
        self.assertEqual(str(response.data.get('queued_price')), '140.00')

    def test_variant_patch_holds_that_size_only(self):
        from settings.test_utils import enable_product_variants

        enable_product_variants()
        product = _product(stock=0, sku='HOLD-VAR')
        product.has_variants = True
        product.save(update_fields=['has_variants'])
        size = Size.objects.create(name='Hold M', code='HM', display_order=1)
        color = Color.objects.create(name='Hold Blue', hex_code='#0000FF')
        variant = ProductVariant.objects.create(
            product=product,
            size=size,
            color=color,
            sku='HOLD-VAR-M',
            price=Decimal('100.00'),
            cost=Decimal('40.00'),
            stock_quantity=6,
        )
        response = self.client.patch(
            f'/api/products/variants/{variant.id}/',
            {'price': '125.00', 'cost': '50.00'},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        variant.refresh_from_db()
        self.assertEqual(variant.stock_quantity, 6)
        self.assertEqual(variant.price, Decimal('100.00'))
        self.assertEqual(variant.queued_price, Decimal('125.00'))


class PriceHoldStressTests(TestCase):
    """Repeated holds stay on the live catalog amounts."""

    def setUp(self):
        disable_maker_checker()
        SettingsService.set('inventory', 'hold_old_price_until_stock_finishes', True)

    def test_two_hundred_price_edits_keep_live_price(self):
        product = _product(stock=12, sku='HOLD-STRESS')
        for index in range(200):
            apply_catalog_price_cost_change(
                product_id=product.id,
                selling_price=str(Decimal('110.00') + index),
                cost=str(Decimal('45.00') + index),
            )
        product.refresh_from_db()
        self.assertEqual(product.price, Decimal('100.00'))
        self.assertEqual(product.cost, Decimal('40.00'))
        self.assertEqual(product.queued_price, Decimal('309.00'))
        self.assertEqual(product.stock_quantity, 12)

    def test_repeated_reads_see_held_live_price(self):
        product = _product(stock=9, sku='HOLD-PAR')
        apply_catalog_price_cost_change(product_id=product.id, selling_price='199.00')
        for _ in range(200):
            row = Product.objects.get(pk=product.id)
            self.assertEqual(row.price, Decimal('100.00'))
            self.assertEqual(row.queued_price, Decimal('199.00'))
            self.assertEqual(row.stock_quantity, 9)


class PriceHoldSecurityTests(ManagerAPITestCase):
    """Authn, role, and cost redaction for price/cost hold."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        ensure_permissions()
        sync_default_roles()
        enable_products_list_api_fields()
        cls.admin = User.objects.create_superuser('hold_sec', 'hold-sec@example.com', 'x')
        cls.sales = User.objects.create_user('hold_sales', password='x')
        sales_role = Role.objects.get(name=ROLE_SALES)
        UserProfile.objects.create(
            user=cls.sales,
            role='cashier',
            custom_role=sales_role,
            is_active=True,
        )
        cls.product = _product(stock=5, sku='HOLD-SEC', cost='77.77')
        apply_catalog_price_cost_change(
            product_id=cls.product.id,
            selling_price='160.00',
            cost='88.88',
        )

    def setUp(self):
        super().setUp()
        disable_maker_checker()
        SettingsService.set('inventory', 'hold_old_price_until_stock_finishes', True)

    def test_anonymous_cannot_patch_price(self):
        client = APIClient()
        response = client.patch(
            f'/api/products/{self.product.id}/',
            {'price': '1.00'},
            format='json',
        )
        self.assertIn(response.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))
        self.product.refresh_from_db()
        self.assertEqual(self.product.price, Decimal('100.00'))
        self.assertNotIn('77.77', str(response.data))
        self.assertNotIn('88.88', str(response.data))

    def test_sales_get_hides_queued_cost(self):
        token = RefreshToken.for_user(self.sales)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')
        response = self.client.get(f'/api/products/{self.product.id}/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertNotIn('cost', response.data)
        self.assertNotIn('queued_cost', response.data)
        self.assertNotIn('77.77', str(response.data))
        self.assertNotIn('88.88', str(response.data))

    def test_sales_cannot_write_cost(self):
        token = RefreshToken.for_user(self.sales)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')
        response = self.client.patch(
            f'/api/products/{self.product.id}/',
            {'cost': '12.00'},
            format='json',
        )
        self.product.refresh_from_db()
        self.assertEqual(self.product.cost, Decimal('77.77'))
        self.assertNotEqual(self.product.queued_cost, Decimal('12.00'))
        self.assertNotIn('77.77', str(getattr(response, 'data', {})))

    def test_apply_queued_ignores_missing_product(self):
        apply_queued_prices_if_empty(product_id=9_999_999)
