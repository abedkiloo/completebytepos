"""Kenya county / sub-county / ward on customers."""

from rest_framework import status

from sales.kenya_admin import (
    DEFAULT_COUNTY,
    DEFAULT_SUB_COUNTY,
    DEFAULT_WARD,
    validate_admin_location,
)
from sales.models import Customer
from utils.tests.api_test_base import SuperAdminAPITestCase


class KenyaAdminValidationTests(SuperAdminAPITestCase):
    def test_defaults_resolve_to_nairobi_starehe_landimawe(self):
        result = validate_admin_location('', '', '', apply_defaults=True)
        self.assertNotIsInstance(result, dict)
        self.assertEqual(result, (DEFAULT_COUNTY, DEFAULT_SUB_COUNTY, DEFAULT_WARD))

    def test_invalid_ward_rejected_without_defaults(self):
        errors = validate_admin_location('Nairobi', 'Starehe', 'Not A Ward', apply_defaults=False)
        self.assertIsInstance(errors, dict)
        self.assertIn('ward', errors)

    def test_county_only_fills_valid_sub_and_ward(self):
        result = validate_admin_location('Mombasa', '', '', apply_defaults=True)
        self.assertNotIsInstance(result, dict)
        county, sub_county, ward = result
        self.assertEqual(county, 'Mombasa')
        self.assertTrue(sub_county)
        self.assertTrue(ward)
        self.assertNotEqual(sub_county, DEFAULT_SUB_COUNTY)

    def test_mismatched_location_repaired_with_defaults(self):
        result = validate_admin_location(
            'Mombasa', 'Starehe', 'Landimawe', apply_defaults=True
        )
        self.assertNotIsInstance(result, dict)
        self.assertEqual(result[0], 'Mombasa')


class CustomerKenyaLocationAPITests(SuperAdminAPITestCase):
    def test_kenya_locations_endpoint(self):
        response = self.client.get('/api/sales/customers/kenya-locations/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertIn('counties', response.data)
        self.assertIn('Nairobi', response.data['counties'])
        self.assertEqual(response.data['defaults']['county'], DEFAULT_COUNTY)

    def test_desk_create_without_location_stays_blank(self):
        """Do not invent Landimawe — blank admin until the user picks."""
        response = self.client.post(
            '/api/sales/customers/',
            {'gender': 'female', 'name': 'Desk Duka', 'customer_type': 'business', 'phone': '0712345678'},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(response.data['county'], '')
        self.assertEqual(response.data['sub_county'], '')
        self.assertEqual(response.data['ward'], '')
        customer = Customer.objects.get(id=response.data['id'])
        self.assertEqual(customer.county, '')

    def test_create_with_only_name_still_succeeds(self):
        response = self.client.post(
            '/api/sales/customers/',
            {'gender': 'female', 'name': 'Bare Minimum Duka', 'customer_type': 'business'},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(response.data['county'], '')

    def test_create_with_county_only_rejected(self):
        response = self.client.post(
            '/api/sales/customers/',
            {'gender': 'female', 'name': 'County Only Duka',
                'customer_type': 'business',
                'phone': '0712345680',
                'county': 'Mombasa',
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
        self.assertIn('sub_county', response.data)
        self.assertIn('ward', response.data)

    def test_corrected_explicit_location_not_overwritten_by_defaults(self):
        response = self.client.post(
            '/api/sales/customers/',
            {
                'gender': 'female',
                'name': 'Kamukunji Duka',
                'customer_type': 'business',
                'phone': '0712345681',
                'county': 'Nairobi',
                'sub_county': 'Kamukunji',
                'ward': 'Pumwani',
                'latitude': -1.2833,
                'longitude': 36.8333,
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(response.data['ward'], 'Pumwani')
        self.assertEqual(response.data['sub_county'], 'Kamukunji')
        self.assertNotEqual(response.data['ward'], DEFAULT_WARD)

    def test_create_with_explicit_location(self):
        response = self.client.post(
            '/api/sales/customers/',
            {'gender': 'female', 'name': 'Coast Duka',
                'customer_type': 'business',
                'phone': '0712345679',
                'county': 'Mombasa',
                'sub_county': 'Mvita',
                'ward': 'Majengo',
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(response.data['county'], 'Mombasa')
        self.assertEqual(response.data['ward'], 'Majengo')

    def test_list_includes_gps_coordinates(self):
        created = self.client.post(
            '/api/sales/customers/',
            {
                'gender': 'male',
                'name': 'Pinned List Duka',
                'customer_type': 'business',
                'phone': '0712999001',
                'county': 'Nairobi',
                'sub_county': 'Kamukunji',
                'ward': 'Pumwani',
                'latitude': -1.28330,
                'longitude': 36.83330,
            },
            format='json',
        )
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        listed = self.client.get(
            '/api/sales/customers/',
            {'search': 'Pinned List Duka', 'page_size': 20},
        )
        self.assertEqual(listed.status_code, status.HTTP_200_OK, listed.data)
        rows = listed.data.get('results') or listed.data
        match = next(r for r in rows if r.get('name') == 'Pinned List Duka')
        self.assertEqual(match['ward'], 'Pumwani')
        self.assertAlmostEqual(float(match['latitude']), -1.2833, places=4)
        self.assertAlmostEqual(float(match['longitude']), 36.8333, places=4)

    def test_security_anonymous_cannot_create_customer_location(self):
        self.client.credentials()
        response = self.client.post(
            '/api/sales/customers/',
            {
                'gender': 'female',
                'name': 'Anon Duka',
                'customer_type': 'business',
                'county': 'Nairobi',
                'sub_county': 'Kamukunji',
                'ward': 'Pumwani',
            },
            format='json',
        )
        self.assertIn(
            response.status_code,
            (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN),
            response.data,
        )

    def test_stress_many_distinct_wards_stay_distinct(self):
        wards = [
            ('Nairobi', 'Starehe', 'Landimawe'),
            ('Nairobi', 'Kamukunji', 'Pumwani'),
            ('Nairobi', 'Westlands', 'Kangemi'),
            ('Mombasa', 'Mvita', 'Majengo'),
            ('Kiambu', 'Thika Town', 'Hospital'),
        ]
        saved = []
        for index, (county, sub, ward) in enumerate(wards):
            resp = self.client.post(
                '/api/sales/customers/',
                {
                    'gender': 'female',
                    'name': f'Stress Ward {index}',
                    'customer_type': 'business',
                    'phone': f'0712888{index:03d}',
                    'county': county,
                    'sub_county': sub,
                    'ward': ward,
                    'latitude': -1.2 - (index * 0.01),
                    'longitude': 36.8 + (index * 0.01),
                },
                format='json',
            )
            self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.data)
            saved.append((resp.data['id'], ward, float(resp.data['latitude'])))
        for customer_id, ward, lat in saved:
            row = Customer.objects.get(pk=customer_id)
            self.assertEqual(row.ward, ward)
            self.assertAlmostEqual(float(row.latitude), lat, places=4)
