"""
Call-centre county and sub-county filter.

A place filter lists customers in that place from every weekday, so it
overrides the day schedule. It needs the ``customers.location_filters``
package feature and the ``customers.call_book`` feature.

Test classes:
    - ``CallBookLocationUnitTests`` — pure helpers, no database.
    - ``CallBookLocationBookTests`` — ``build_call_book`` rules.
    - ``CallBookLocationApiTests`` — HTTP integration.
    - ``CallBookLocationModuleTests`` — package feature gates.
    - ``CallBookLocationStressTests`` — many customers, many filters.
    - ``CallBookLocationSecurityTests`` — authn, authz, no leaks, bad input.
"""

from datetime import date

from django.contrib.auth.models import User
from django.test import SimpleTestCase
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from accounts.models import Role, UserProfile
from accounts.role_definitions import ROLE_FIELD_AGENT, ensure_permissions, sync_default_roles
from sales.call_book import (
    _in_location,
    _location_options,
    build_call_book,
    location_filter_text,
)
from sales.models import Customer, CustomerCall
from sales.tests.test_call_book import MONDAY, _customer, _enable_call_book
from settings.models import ModuleFeature, ModuleSettings
from utils.tests.api_test_base import SalesAPITestCase, SuperAdminAPITestCase

BOOK_URL = '/api/sales/call-book/'


def _set_location_feature(enabled: bool) -> None:
    """
    Turn the customers.location_filters package feature on or off.

    Args:
        enabled: Desired toggle. The customers module stays on.

    Returns:
        None. Side effect: writes ModuleSettings and ModuleFeature rows.
    """
    module, _ = ModuleSettings.objects.get_or_create(
        module_name='customers',
        defaults={'is_enabled': True, 'description': 'customers'},
    )
    module.is_enabled = True
    module.save(update_fields=['is_enabled'])
    feature, _ = ModuleFeature.objects.get_or_create(
        module=module,
        feature_key='location_filters',
        defaults={'feature_name': 'Kenya location filters', 'is_enabled': enabled},
    )
    feature.is_enabled = enabled
    feature.save(update_fields=['is_enabled'])


def _seed_places() -> dict:
    """
    Create a small book across three counties, with one customer unable to be called.

    Returns:
        dict: Customer rows keyed by short labels. Phones are 10 digits.
    """
    return {
        'westlands': _customer(
            'Westlands Shop', '0718100001',
            county='Nairobi', sub_county='Westlands', ward='Parklands',
        ),
        'westlands_two': _customer(
            'Westlands Two', '0718100002',
            county='Nairobi', sub_county='Westlands', ward='Kangemi',
        ),
        'kasarani': _customer(
            'Kasarani Shop', '0718100003',
            county='Nairobi', sub_county='Kasarani', ward='Mwiki',
        ),
        'kiambu': _customer(
            'Kiambu Shop', '0718100004',
            county='Kiambu', sub_county='Kiambu Town', ward='Ndumberi',
        ),
        'kiambu_plain': _customer(
            'Kiambu Plain', '0718100005',
            county='Kiambu', sub_county='', ward='',
        ),
        'no_phone': _customer(
            'No Phone Westlands', '',
            county='Nairobi', sub_county='Westlands', ward='Parklands',
        ),
    }


def _ids(payload: dict) -> set[int]:
    """
    Customer ids on one page of a call-book payload.

    Args:
        payload: Book payload with ``results``.

    Returns:
        set[int]: Ids, 0 or more.
    """
    return {row['customer_id'] for row in payload['results']}


class CallBookLocationUnitTests(SimpleTestCase):
    """Pure place helpers: cleaning, matching, and the choice list."""

    def test_filter_text_trims_lowercases_and_caps_length(self):
        self.assertEqual(location_filter_text('  Nairobi  '), 'nairobi')
        self.assertEqual(location_filter_text(None), '')
        self.assertEqual(location_filter_text('   '), '')
        self.assertEqual(len(location_filter_text('x' * 150)), 100)

    def test_in_location_matches_county_and_sub_county_ignoring_case(self):
        row = {'county': 'Nairobi', 'sub_county': 'Westlands'}
        self.assertTrue(_in_location(row, 'nairobi', 'westlands'))
        self.assertTrue(_in_location(row, 'nairobi', ''))
        self.assertTrue(_in_location(row, '', 'westlands'))
        self.assertFalse(_in_location(row, 'kiambu', ''))
        self.assertFalse(_in_location(row, '', 'kasarani'))

    def test_blank_county_on_the_row_never_matches_a_county_filter(self):
        row = {'county': '', 'sub_county': ''}
        self.assertFalse(_in_location(row, 'nairobi', ''))
        self.assertTrue(_in_location(row, '', ''))

    def test_location_options_are_sorted_deduplicated_and_hide_blank_subs(self):
        rows = [
            {'county': 'Nairobi', 'sub_county': 'Westlands', 'phone': '0718100001'},
            {'county': 'NAIROBI', 'sub_county': 'westlands', 'phone': '0718100002'},
            {'county': 'Nairobi', 'sub_county': 'Kasarani', 'phone': '0718100003'},
            {'county': 'Kiambu', 'sub_county': 'Kiambu Town', 'phone': '0718100004'},
            {'county': 'Kiambu', 'sub_county': '', 'phone': '0718100005'},
            {'county': 'Mombasa', 'sub_county': '  ', 'phone': '0718100006'},
            {'county': '', 'sub_county': 'Ghost', 'phone': '0718100007'},
        ]
        options = _location_options(rows)
        self.assertEqual(
            options,
            [
                {'county': 'Kiambu', 'sub_counties': ['Kiambu Town'], 'wards_by_sub_county': {}},
                {'county': 'Mombasa', 'sub_counties': [], 'wards_by_sub_county': {}},
                {'county': 'Nairobi', 'sub_counties': ['Kasarani', 'Westlands'], 'wards_by_sub_county': {}},
            ],
        )
        self.assertNotIn('0718100', str(options))

    def test_location_options_cap_counties_at_one_hundred(self):
        rows = [{'county': f'County {index:03d}', 'sub_county': 'Sub'} for index in range(150)]
        self.assertEqual(len(_location_options(rows)), 100)

    def test_long_place_names_are_clipped_to_one_hundred_characters(self):
        rows = [{'county': 'C' * 150, 'sub_county': 'S' * 150}]
        option = _location_options(rows)[0]
        self.assertEqual(len(option['county']), 100)
        self.assertEqual(len(option['sub_counties'][0]), 100)


class CallBookLocationBookTests(SuperAdminAPITestCase):
    """``build_call_book`` place rules, with the day schedule overridden."""

    def setUp(self):
        super().setUp()
        _enable_call_book(True)
        _set_location_feature(True)
        self.shops = _seed_places()

    def _book(self, **kwargs):
        """
        Build the book for the fixed Monday in these tests.

        Args:
            **kwargs: Passed through to ``build_call_book``.

        Returns:
            dict: Book payload. No side effects.
        """
        return build_call_book(today=MONDAY, **kwargs)

    def test_county_only_lists_that_county_from_every_weekday(self):
        book = self._book(scope='today', status='all', weekday=0, county='Nairobi', include_locations=True)
        names = {row['name'] for row in book['results']}
        self.assertEqual(names, {'Westlands Shop', 'Westlands Two', 'Kasarani Shop'})
        self.assertTrue(all(row['county'] == 'Nairobi' for row in book['results']))

    def test_sub_county_narrows_within_the_county(self):
        book = self._book(scope='week', status='all', county='nairobi', sub_county='KASARANI')
        self.assertEqual(_ids(book), {self.shops['kasarani'].id})
        self.assertEqual(book['count'], 1)

    def test_corrected_place_filter_shows_customers_from_any_weekday(self):
        full = self._book(scope='week', status='all', page_size=500)
        target = next(row for row in full['results'] if row['name'] == 'Westlands Shop')
        other_day = (target['weekday'] + 1) % 5
        plain = self._book(scope='week', status='all', weekday=other_day)
        self.assertNotIn(target['customer_id'], _ids(plain))
        located = self._book(
            scope='week', status='all', weekday=other_day,
            county='Nairobi', sub_county='Westlands',
        )
        self.assertIn(target['customer_id'], _ids(located))

    def test_place_filter_lists_all_customers_including_already_called(self):
        CustomerCall.objects.create(
            customer=self.shops['westlands'],
            called_by=self.admin,
            week_start=MONDAY,
            outcome=CustomerCall.OUTCOME_CALLED,
            request_summary='Done',
        )
        both = self._book(scope='week', status='not_called', county='Nairobi', sub_county='Westlands')
        self.assertEqual(
            _ids(both),
            {self.shops['westlands'].id, self.shops['westlands_two'].id},
        )
        everyone = self._book(scope='week', status='all', county='Nairobi', sub_county='Westlands')
        self.assertEqual(
            _ids(everyone),
            {self.shops['westlands'].id, self.shops['westlands_two'].id},
        )

    def test_ward_narrows_within_sub_county(self):
        book = self._book(
            scope='week',
            status='not_called',
            county='Nairobi',
            sub_county='Westlands',
            ward='parklands',
        )
        self.assertEqual(_ids(book), {self.shops['westlands'].id})
        self.assertEqual(book['count'], 1)

    def test_unknown_place_returns_nothing(self):
        book = self._book(scope='week', status='all', county='Nowhere County')
        self.assertEqual(book['count'], 0)
        self.assertEqual(book['results'], [])

    def test_blank_place_keeps_the_normal_day_list(self):
        plain = self._book(scope='today', status='all', weekday=0)
        blank = self._book(scope='today', status='all', weekday=0, county='   ', sub_county='')
        self.assertEqual(plain['count'], blank['count'])
        self.assertEqual(_ids(plain), _ids(blank))

    def test_corrected_locations_follow_callable_customers_only(self):
        book = self._book(scope='week', status='all', include_locations=True)
        self.assertEqual(
            book['locations'],
            [
                {
                    'county': 'Kiambu',
                    'sub_counties': ['Kiambu Town'],
                    'wards_by_sub_county': {'Kiambu Town': ['Ndumberi']},
                },
                {
                    'county': 'Nairobi',
                    'sub_counties': ['Kasarani', 'Westlands'],
                    'wards_by_sub_county': {
                        'Kasarani': ['Mwiki'],
                        'Westlands': ['Kangemi', 'Parklands'],
                    },
                },
            ],
        )
        self.assertNotIn('No Phone', str(book['locations']))

    def test_locations_are_empty_unless_requested(self):
        book = self._book(scope='week', status='all')
        self.assertEqual(book['locations'], [])


class CallBookLocationApiTests(SuperAdminAPITestCase):
    """HTTP integration: the place filter through the real endpoint."""

    def setUp(self):
        super().setUp()
        _enable_call_book(True)
        _set_location_feature(True)
        self.shops = _seed_places()

    def test_api_county_filter_returns_rows_and_location_choices(self):
        with_place = self.client.get(BOOK_URL, {
            'county': 'Nairobi', 'scope': 'week', 'status': 'all', 'weekday': 4,
        })
        self.assertEqual(with_place.status_code, status.HTTP_200_OK, with_place.data)
        names = {row['name'] for row in with_place.data['results']}
        self.assertEqual(names, {'Westlands Shop', 'Westlands Two', 'Kasarani Shop'})
        self.assertEqual(with_place.data['locations'][1]['county'], 'Nairobi')
        self.assertNotIn(self.shops['kiambu'].phone, with_place.content.decode())

    def test_api_without_place_keeps_the_schedule_and_still_lists_choices(self):
        plain = self.client.get(BOOK_URL, {'scope': 'week', 'status': 'all'})
        self.assertEqual(plain.status_code, status.HTTP_200_OK)
        self.assertEqual(len(plain.data['locations']), 2)


class CallBookLocationModuleTests(SuperAdminAPITestCase):
    """Package gates: the place filter and the call book toggle each work alone."""

    def setUp(self):
        super().setUp()
        _enable_call_book(True)
        self.shops = _seed_places()

    def test_location_feature_off_ignores_the_place_and_hides_choices(self):
        _set_location_feature(False)
        plain = self.client.get(BOOK_URL, {'scope': 'week', 'status': 'all', 'weekday': 0})
        placed = self.client.get(BOOK_URL, {
            'scope': 'week', 'status': 'all', 'weekday': 0, 'county': 'Nairobi',
        })
        self.assertEqual(placed.status_code, status.HTTP_200_OK, placed.data)
        self.assertEqual(placed.data['count'], plain.data['count'])
        self.assertEqual(
            {row['customer_id'] for row in placed.data['results']},
            {row['customer_id'] for row in plain.data['results']},
        )
        self.assertEqual(placed.data['locations'], [])

    def test_location_feature_on_applies_the_place(self):
        _set_location_feature(True)
        placed = self.client.get(BOOK_URL, {
            'scope': 'week', 'status': 'all', 'weekday': 0, 'county': 'Kiambu',
        })
        self.assertEqual(placed.status_code, status.HTTP_200_OK)
        self.assertEqual({row['name'] for row in placed.data['results']}, {'Kiambu Shop', 'Kiambu Plain'})
        self.assertEqual(len(placed.data['locations']), 2)

    def test_call_book_off_still_refuses_even_with_a_place(self):
        _set_location_feature(True)
        _enable_call_book(False)
        denied = self.client.get(BOOK_URL, {'county': 'Nairobi'})
        self.assertEqual(denied.status_code, status.HTTP_403_FORBIDDEN)
        self.assertNotIn(self.shops['westlands'].phone, denied.content.decode())


class CallBookLocationStressTests(SuperAdminAPITestCase):
    """Many customers and many place filters stay exact."""

    def setUp(self):
        super().setUp()
        _enable_call_book(True)
        _set_location_feature(True)
        for index in range(240):
            Customer.objects.create(
                name=f'Stress Shop {index:03d}',
                phone=f'0719{index:06d}',
                county=f'County {index % 12}',
                sub_county=f'Sub {index % 5}',
                ward=f'Ward {index % 7}',
                is_active=True,
            )

    def test_stress_every_county_and_sub_county_pair_returns_exactly_its_shops(self):
        for county_index in range(12):
            for sub_index in range(5):
                response = self.client.get(BOOK_URL, {
                    'scope': 'week',
                    'status': 'all',
                    'county': f'county {county_index}' if county_index % 2 else f'COUNTY {county_index}',
                    'sub_county': f'sub {sub_index}',
                })
                self.assertEqual(response.status_code, status.HTTP_200_OK)
                self.assertEqual(response.data['count'], 4, (county_index, sub_index))
                for row in response.data['results']:
                    self.assertEqual(row['county'], f'County {county_index}')
                    self.assertEqual(row['sub_county'], f'Sub {sub_index}')

    def test_stress_location_choices_cover_every_county_once(self):
        book = build_call_book(today=MONDAY, scope='week', status='all', include_locations=True)
        counties = [option['county'] for option in book['locations']]
        self.assertEqual(len(counties), 12)
        self.assertEqual(len(set(counties)), 12)
        self.assertTrue(all(len(option['sub_counties']) == 5 for option in book['locations']))


class CallBookLocationSecurityTests(SalesAPITestCase):
    """Who may use the place filter, and what an error or odd input can reveal."""

    def setUp(self):
        super().setUp()
        _enable_call_book(True)
        _set_location_feature(True)
        self.shops = _seed_places()

    def test_security_anonymous_place_filter_is_denied_without_leaking(self):
        response = APIClient().get(BOOK_URL, {'county': 'Nairobi'})
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        body = response.content.decode()
        self.assertNotIn(self.shops['westlands'].phone, body)
        self.assertNotIn('Westlands Shop', body)

    def test_security_field_agent_cannot_use_the_place_filter(self):
        ensure_permissions()
        sync_default_roles()
        agent = User.objects.create_user(username='place_field', password='x')
        UserProfile.objects.create(
            user=agent,
            role='cashier',
            custom_role=Role.objects.get(name=ROLE_FIELD_AGENT),
            is_active=True,
        )
        client = APIClient()
        token = RefreshToken.for_user(agent)
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')
        response = client.get(BOOK_URL, {'county': 'Nairobi'})
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        body = response.content.decode()
        self.assertNotIn(self.shops['westlands'].phone, body)
        self.assertNotIn('Westlands Shop', body)

    def test_security_sales_user_sees_only_the_chosen_place(self):
        response = self.client.get(BOOK_URL, {'county': 'Kiambu', 'scope': 'week', 'status': 'all'})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        counties = {row['county'] for row in response.data['results']}
        self.assertEqual(counties, {'Kiambu'})
        self.assertNotIn(self.shops['westlands'].phone, str(response.data['locations']))
        self.assertNotIn('07181', str(response.data['locations']))

    def test_security_injection_shaped_place_is_plain_text(self):
        for hostile in (
            "Nairobi' OR 1=1 --",
            'Nairobi&status=called&page_size=1000',
            '<script>alert(1)</script>',
            'x' * 5000,
        ):
            response = self.client.get(BOOK_URL, {'county': hostile, 'scope': 'week'})
            self.assertEqual(response.status_code, status.HTTP_200_OK, hostile[:30])
            self.assertEqual(response.data['count'], 0)
            self.assertNotIn(self.shops['westlands'].phone, response.content.decode())

    def test_security_book_is_read_only_for_place_filter(self):
        response = self.client.post(f'{BOOK_URL}?county=Nairobi', {}, format='json')
        self.assertEqual(response.status_code, status.HTTP_405_METHOD_NOT_ALLOWED)
        self.assertNotIn(self.shops['westlands'].phone, response.content.decode())
