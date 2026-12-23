"""Public website product colours: list payload, bounds, and leak checks."""

from decimal import Decimal

from django.core.cache import cache
from django.test import SimpleTestCase, TestCase, override_settings
from rest_framework.test import APIClient, APIRequestFactory

from cms.serializers import (
    PublicProductSerializer,
    public_colour_hex,
    public_product_colours,
)
from products.models import Category, Color, Product, ProductVariant, Size


WEBSITE_KEY = 'test-website-key'


class PublicColourHelperTests(SimpleTestCase):
    """Unit coverage for public hex and colour collection helpers."""

    def test_public_colour_hex_accepts_short_and_long_hex(self):
        self.assertEqual(public_colour_hex('#abc'), '#abc')
        self.assertEqual(public_colour_hex(' #102E46 '), '#102E46')
        self.assertEqual(public_colour_hex('#GGHHII'), '')
        self.assertEqual(public_colour_hex('javascript:alert(1)'), '')
        self.assertEqual(public_colour_hex(None), '')
        self.assertEqual(public_colour_hex('#12345678'), '')


@override_settings(WEBSITE_API_KEY=WEBSITE_KEY)
class PublicProductColourApiTests(TestCase):
    """Integration, module, stress, corrected and security coverage."""

    def setUp(self):
        cache.clear()
        self.client = APIClient()
        self.client.credentials(HTTP_X_WEBSITE_KEY=WEBSITE_KEY)
        self.category = Category.objects.create(name='Zippers')
        self.navy = Color.objects.create(name='Navy', hex_code='#102E46')
        self.ivory = Color.objects.create(name='Ivory', hex_code='#F4F1EA')
        self.retired = Color.objects.create(name='Retired teal', hex_code='#107C91', is_active=False)
        self.unsafe = Color.objects.create(name='Unsafe', hex_code='red')
        self.plain = Product.objects.create(
            name='Plain zipper', sku='COL-PLAIN', category=self.category,
            price=Decimal('40'), cost=Decimal('12'), stock_quantity=8,
        )
        self.single = Product.objects.create(
            name='Single colour zipper', sku='COL-ONE', category=self.category,
            price=Decimal('45'), cost=Decimal('14'), stock_quantity=6,
        )
        self.single.available_colors.add(self.navy)
        self.many = Product.objects.create(
            name='Many colour zipper', sku='COL-MANY', category=self.category,
            price=Decimal('50'), cost=Decimal('15'), stock_quantity=10,
            has_variants=True,
        )
        self.many.available_colors.add(self.navy, self.ivory, self.retired, self.unsafe)

    def _by_name(self, res):
        return {row['name']: row for row in res.data['results']}

    def test_unit_serializer_lists_active_colours_only(self):
        request = APIRequestFactory().get('/')
        data = PublicProductSerializer(self.many, context={'request': request}).data
        names = [row['name'] for row in data['available_colors_detail']]
        self.assertEqual(names, ['Ivory', 'Navy', 'Unsafe'])
        by_name = {row['name']: row for row in data['available_colors_detail']}
        self.assertEqual(by_name['Navy']['hex_code'], '#102E46')
        self.assertEqual(by_name['Unsafe']['hex_code'], '')
        self.assertNotIn('is_active', data['available_colors_detail'][0])

    def test_integration_list_and_detail_include_colours(self):
        listed = self.client.get('/api/public/website/products/')
        self.assertEqual(listed.status_code, 200)
        many = self._by_name(listed)['Many colour zipper']
        self.assertEqual(len(many['available_colors_detail']), 3)
        detail = self.client.get(f'/api/public/website/products/{self.many.id}/')
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(
            [row['name'] for row in detail.data['available_colors_detail']],
            ['Ivory', 'Navy', 'Unsafe'],
        )

    def test_module_website_key_still_gates_colour_payload(self):
        open_client = APIClient()
        denied = open_client.get('/api/public/website/products/')
        self.assertEqual(denied.status_code, 401)
        allowed = self.client.get('/api/public/website/products/')
        self.assertEqual(allowed.status_code, 200)
        self.assertIn('available_colors_detail', allowed.data['results'][0])

    def test_corrected_empty_and_single_colour_products_still_list(self):
        res = self.client.get('/api/public/website/products/')
        rows = self._by_name(res)
        self.assertEqual(rows['Plain zipper']['available_colors_detail'], [])
        self.assertEqual(len(rows['Single colour zipper']['available_colors_detail']), 1)
        self.assertEqual(rows['Single colour zipper']['available_colors_detail'][0]['name'], 'Navy')

    def test_variant_colours_are_included_when_product_colours_are_empty(self):
        size = Size.objects.create(name='No. 5', code='N5')
        product = Product.objects.create(
            name='Variant zipper', sku='COL-VAR', category=self.category,
            price=Decimal('55'), cost=Decimal('16'), has_variants=True,
        )
        ProductVariant.objects.create(
            product=product, size=size, color=self.navy, sku='COL-VAR-NAVY',
        )
        ProductVariant.objects.create(
            product=product, size=size, color=self.ivory, sku='COL-VAR-IVORY',
        )
        ProductVariant.objects.create(
            product=product, size=size, color=self.retired, sku='COL-VAR-OLD',
            is_active=False,
        )
        colours = public_product_colours(product)
        self.assertEqual([row['name'] for row in colours], ['Ivory', 'Navy'])

    def test_stress_colour_cap_stays_at_twenty_four(self):
        product = Product.objects.create(
            name='Bulk colour zipper', sku='COL-BULK', category=self.category,
            price=Decimal('60'), cost=Decimal('18'),
        )
        colours = [
            Color.objects.create(name=f'Swatch {i:02d}', hex_code=f'#{i:02x}{i:02x}{i:02x}')
            for i in range(30)
        ]
        product.available_colors.add(*colours)
        listed = public_product_colours(product)
        self.assertEqual(len(listed), 24)
        res = self.client.get(f'/api/public/website/products/{product.id}/')
        self.assertEqual(len(res.data['available_colors_detail']), 24)

    def test_security_colour_payload_hides_cost_and_rejects_writes(self):
        res = self.client.get('/api/public/website/products/')
        for item in res.data['results']:
            for hidden in ('cost', 'stock_quantity', 'supplier', 'price'):
                self.assertNotIn(hidden, item)
            for colour in item['available_colors_detail']:
                self.assertEqual(set(colour), {'id', 'name', 'hex_code'})
        posted = self.client.post('/api/public/website/products/', {'name': 'x'})
        self.assertEqual(posted.status_code, 405)
        open_client = APIClient()
        self.assertEqual(
            open_client.get(f'/api/public/website/products/{self.many.id}/').status_code,
            401,
        )
        body = open_client.get('/api/public/website/products/').content.decode()
        self.assertNotIn('COL-MANY', body)
        self.assertNotIn('12.00', body)
