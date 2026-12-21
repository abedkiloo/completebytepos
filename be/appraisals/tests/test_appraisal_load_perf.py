"""Load-path optimizations for /appraisals (me + team)."""

from datetime import date, datetime
from decimal import Decimal
from unittest.mock import patch

from django.contrib.auth.models import User
from django.core.cache import cache
from django.test import TestCase
from django.utils import timezone
from rest_framework import status

from accounts.models import UserProfile
from appraisals.policy import (
    begin_template_at_date_cache,
    default_template,
    end_template_at_date_cache,
    save_template,
    template_at_date,
)
from appraisals.services import (
    _build_month,
    _staff_ids_with_sales,
    staff_snapshot,
    team_snapshots,
)
from sales.models import Sale
from settings.models import ModuleSettings
from utils.tests.api_test_base import ManagerAPITestCase, SalesAPITestCase


def _enable_appraisals():
    cache.clear()
    from appraisals.policy import clear_catalog_role_names_cache

    clear_catalog_role_names_cache()
    ModuleSettings.objects.update_or_create(
        module_name='appraisals',
        defaults={'is_enabled': True, 'description': 'Staff appraisals'},
    )


def _sale(user, total, occurred_at):
    return Sale.objects.create(
        status='completed',
        payment_method='cash',
        subtotal=Decimal(str(total)),
        tax_amount=Decimal('0'),
        discount_amount=Decimal('0'),
        total=Decimal(str(total)),
        amount_paid=Decimal(str(total)),
        cashier=user,
        served_by=user,
        occurred_at=occurred_at,
    )


class AppraisalLoadUnitTests(TestCase):
    """Unit: lean month rows and staff-id discovery."""

    def test_build_month_include_days_false_omits_day_rows(self):
        today = date(2026, 3, 15)
        template = default_template()
        daily = {date(2026, 3, d): Decimal('20000') for d in range(1, 15)}
        full = _build_month(
            year=2026,
            month=3,
            today=today,
            daily_net=daily,
            template=template,
            complete_month=False,
            include_days=True,
        )
        lean = _build_month(
            year=2026,
            month=3,
            today=today,
            daily_net=daily,
            template=template,
            complete_month=False,
            include_days=False,
        )
        self.assertGreater(len(full['days']), 0)
        self.assertEqual(lean['days'], [])
        self.assertEqual(full['official_average'], lean['official_average'])
        self.assertEqual(full['four_star_days'], lean['four_star_days'])
        self.assertEqual(full['sales'], lean['sales'])

    def test_bulk_employees_known_absent_skips_lookup(self):
        """Passing employee=None must not hit employees_employee (team bulk miss)."""
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        from appraisals.services import staff_snapshot

        u = User.objects.create_user('perf_no_emp', password='x', email='perf_no_emp@ex.com')
        UserProfile.objects.create(user=u, role='cashier', is_active=True)
        with CaptureQueriesContext(connection) as ctx:
            staff_snapshot(
                u,
                year=timezone.localdate().year,
                daily_net={},
                collections_by_month={},
                collections_by_day={},
                employee=None,
                include_days=False,
                include_greeting=False,
                sync_increment=False,
            )
        emp_sql = [q['sql'] for q in ctx.captured_queries if 'employees_employee' in q['sql']]
        self.assertEqual(emp_sql, [])

    def test_staff_ids_with_sales_uses_served_by_and_cashier(self):
        a = User.objects.create_user('perf_a', password='x')
        b = User.objects.create_user('perf_b', password='x')
        now = timezone.now()
        Sale.objects.create(
            status='completed',
            payment_method='cash',
            subtotal=Decimal('100'),
            tax_amount=Decimal('0'),
            discount_amount=Decimal('0'),
            total=Decimal('100'),
            amount_paid=Decimal('100'),
            cashier=a,
            served_by=a,
            occurred_at=now,
        )
        Sale.objects.create(
            status='completed',
            payment_method='cash',
            subtotal=Decimal('50'),
            tax_amount=Decimal('0'),
            discount_amount=Decimal('0'),
            total=Decimal('50'),
            amount_paid=Decimal('50'),
            cashier=b,
            served_by=None,
            occurred_at=now,
        )
        start = timezone.make_aware(datetime(now.year, 1, 1))
        end = timezone.make_aware(datetime(now.year + 1, 1, 1))
        ids = set(_staff_ids_with_sales(start, end))
        self.assertIn(a.id, ids)
        self.assertIn(b.id, ids)

    def test_template_cache_avoids_repeated_deepcopy(self):
        template = default_template()
        template['active_from'] = '2026-06-01'
        template['versions'] = [
            {
                'effective_from': '2026-01-01',
                'effective_until': '2026-06-01',
                'snapshot': {'daily_target': 15000},
            }
        ]
        token = begin_template_at_date_cache()
        try:
            with patch('appraisals.policy.copy.deepcopy', wraps=__import__('copy').deepcopy) as deep:
                for _ in range(20):
                    template_at_date(template, date(2026, 3, 10))
                # First resolve deepcopies; later hits reuse the cache.
                self.assertLess(deep.call_count, 10)
        finally:
            end_template_at_date_cache(token)


class AppraisalLoadCorrectedTests(SalesAPITestCase):
    """Corrected: /me keeps day detail; team omits days and increment sync."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        _enable_appraisals()

    def setUp(self):
        super().setUp()
        _enable_appraisals()
        save_template(default_template())

    def test_me_still_includes_month_days(self):
        _sale(self.sales_user, 20000, timezone.now())
        snap = staff_snapshot(self.sales_user, year=timezone.localdate().year)
        self.assertIsInstance(snap['month']['days'], list)
        self.assertGreater(len(snap['month']['days']), 0)
        self.assertIsNotNone(snap['greeting'])

    def test_team_lean_path_omits_days_and_skips_increment_query(self):
        _sale(self.sales_user, 20000, timezone.now())
        with patch(
            'appraisals.services.sync_salary_increment',
            side_effect=AssertionError('team must not sync increments'),
        ):
            payload = team_snapshots(year=timezone.localdate().year)
        self.assertGreaterEqual(len(payload['results']), 1)
        row = payload['results'][0]
        self.assertNotIn('days', row.get('month') or {})
        self.assertIn('official_average', row['month'])
        self.assertIn('insights', payload)


class AppraisalLoadIntegrationTests(ManagerAPITestCase):
    """Integration + query budget for team endpoint."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        _enable_appraisals()

    def setUp(self):
        super().setUp()
        _enable_appraisals()
        save_template(default_template())

    def test_team_api_returns_board_rows(self):
        _sale(self.manager_user, 35000, timezone.now())
        sales = User.objects.create_user('team_sales_perf', password='x')
        UserProfile.objects.create(user=sales, role='cashier', is_active=True)
        _sale(sales, 20000, timezone.now())
        res = self.client.get('/api/appraisals/team/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertIn('results', res.data)
        self.assertIn('insights', res.data)
        for row in res.data['results']:
            self.assertNotIn('days', row.get('month') or {})

    def test_team_query_count_does_not_scale_with_staff(self):
        """Bulk path: adding staff must not add per-user sale/employee queries."""
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        year = timezone.localdate().year
        for i in range(3):
            u = User.objects.create_user(f'team_q_{i}', password='x')
            UserProfile.objects.create(user=u, role='cashier', is_active=True)
            _sale(u, 20000, timezone.now())
        # Warm template / settings cache outside the counted block.
        team_snapshots(year=year)
        with CaptureQueriesContext(connection) as small:
            team_snapshots(year=year)
        for i in range(5):
            u = User.objects.create_user(f'team_q_more_{i}', password='x')
            UserProfile.objects.create(user=u, role='cashier', is_active=True)
            _sale(u, 20000, timezone.now())
        with CaptureQueriesContext(connection) as large:
            team_snapshots(year=year)
        # Absolute ceiling for the lean team path (no per-user N+1).
        self.assertLessEqual(len(small), 20)
        self.assertLessEqual(len(large), 20)
        # Flat: growing staff by 5 must not add more than a couple of queries
        # (e.g. larger IN lists still one statement each).
        self.assertLessEqual(len(large), len(small) + 2)


class AppraisalLoadSecurityTests(SalesAPITestCase):
    """Security: sales cannot hit team board."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        _enable_appraisals()

    def setUp(self):
        super().setUp()
        _enable_appraisals()

    def test_sales_forbidden_from_team(self):
        res = self.client.get('/api/appraisals/team/')
        self.assertIn(
            res.status_code,
            (status.HTTP_403_FORBIDDEN, status.HTTP_401_UNAUTHORIZED),
        )


class AppraisalLoadStressTests(TestCase):
    """Stress: many staff lean snapshots stay within a soft time budget."""

    def setUp(self):
        _enable_appraisals()
        save_template(default_template())

    def test_team_snapshots_stress_many_staff(self):
        import time

        now = timezone.now()
        for i in range(40):
            u = User.objects.create_user(f'stress_app_{i}', password='x')
            UserProfile.objects.create(user=u, role='cashier', is_active=True)
            _sale(u, 20000 + i, now)
        started = time.perf_counter()
        payload = team_snapshots(year=now.year)
        elapsed = time.perf_counter() - started
        self.assertGreaterEqual(len(payload['results']), 40)
        # Soft ceiling: lean path should finish well under a few seconds in tests.
        self.assertLess(elapsed, 8.0)
