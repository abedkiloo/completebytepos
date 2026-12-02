"""Locked payroll salaries must reduce trading profit; drafts must not."""

from datetime import date
from decimal import Decimal
from unittest.mock import patch

from django.contrib.auth.models import User
from django.utils import timezone
from rest_framework import status
from rest_framework_simplejwt.tokens import RefreshToken

from accounts.models import Role, UserProfile
from accounts.role_definitions import ROLE_SUPER_ADMIN, ensure_permissions, sync_default_roles
from employees.models import Employee
from payroll.models import PayrollRun
from payroll.services import approve_and_lock, calculate_run, create_run, submit_run
from payroll.starters import seed_starter_components
from products.models import Category, Product
from reports.trading_profit import compute_metric_breakdown, compute_trading_profit
from sales.models import Sale, SaleItem
from settings.models import ModuleFeature, ModuleSettings
from utils.tests.api_test_base import SuperAdminAPITestCase


class TradingProfitPayrollTests(SuperAdminAPITestCase):
    """Corrected: salaries in P&L only after payroll is run and accepted (locked)."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        ensure_permissions()
        sync_default_roles(created_by=cls.admin)
        seed_starter_components()
        cat = Category.objects.create(name='TP Pay Cat', is_active=True)
        cls.product = Product.objects.create(
            name='TP Pay Item',
            sku='TP-PAY-1',
            category=cat,
            price=Decimal('200'),
            cost=Decimal('50'),
            stock_quantity=20,
            track_stock=True,
            is_active=True,
        )
        cls.emp = Employee.objects.create(
            employee_id='TP-PAY-001',
            first_name='Sal',
            last_name='Staff',
            email='sal.staff@example.com',
            position='Clerk',
            department='admin',
            hire_date=date(2024, 1, 1),
            status='active',
            salary=Decimal('10000.00'),
            created_by=cls.admin,
        )
        reports, _ = ModuleSettings.objects.get_or_create(
            module_name='reports',
            defaults={'description': 'reports', 'is_enabled': True},
        )
        reports.is_enabled = True
        reports.save(update_fields=['is_enabled'])
        ModuleFeature.objects.update_or_create(
            module=reports,
            feature_key='trading_profit',
            defaults={'feature_name': 'Trading profit', 'is_enabled': True},
        )
        ModuleFeature.objects.update_or_create(
            module=reports,
            feature_key='payroll_in_trading_profit',
            defaults={
                'feature_name': 'Payroll in trading profit',
                'is_enabled': True,
            },
        )
        payroll, _ = ModuleSettings.objects.get_or_create(
            module_name='payroll',
            defaults={'description': 'payroll', 'is_enabled': True},
        )
        payroll.is_enabled = True
        payroll.save(update_fields=['is_enabled'])

    def setUp(self):
        super().setUp()
        now = timezone.now()
        sale = Sale.objects.create(
            sale_number='S-TP-PAY',
            status='completed',
            sale_type='pos',
            subtotal=Decimal('200'),
            total=Decimal('200'),
            tax_amount=Decimal('0'),
            payment_method='cash',
            amount_paid=Decimal('200'),
            cashier=self.admin,
            occurred_at=now,
        )
        SaleItem.objects.create(
            sale=sale,
            product=self.product,
            quantity=1,
            unit_price=Decimal('200'),
            unit_cost=Decimal('50'),
            subtotal=Decimal('200'),
        )

    def _lock_run(self, *, year=None, month=None):
        now = timezone.now()
        year = year or now.year
        month = month or now.month
        run = create_run(year=year, month=month, user=self.admin)
        run = calculate_run(run, user=self.admin)
        run = submit_run(run, user=self.admin)
        return approve_and_lock(run, user=self.admin)

    def test_corrected_locked_salaries_reduce_net_profit(self):
        before = compute_trading_profit(start=None, end=None)
        self.assertEqual(before['salaries'], 0.0)
        self.assertEqual(before['net_profit'], 150.0)  # 200 − 50 COGS

        run = self._lock_run()
        self.assertEqual(run.status, PayrollRun.STATUS_LOCKED)
        self.assertGreater(run.gross_total, 0)

        after = compute_trading_profit(start=None, end=None)
        self.assertEqual(after['salaries'], float(run.gross_total))
        self.assertEqual(after['salaries_count'], 1)
        self.assertEqual(
            after['net_profit'],
            round(150.0 - float(run.gross_total), 2),
        )
        self.assertEqual(
            after['cash_net_profit'],
            round(150.0 - float(run.gross_total), 2),
        )
        self.assertIn('salaries', after['formula'])

    def test_corrected_draft_and_pending_salaries_excluded(self):
        run = create_run(
            year=timezone.now().year,
            month=timezone.now().month,
            user=self.admin,
        )
        calculate_run(run, user=self.admin)
        submit_run(run, user=self.admin)
        run.refresh_from_db()
        self.assertEqual(run.status, PayrollRun.STATUS_PENDING_APPROVAL)

        summary = compute_trading_profit(start=None, end=None)
        self.assertEqual(summary['salaries'], 0.0)
        self.assertEqual(summary['net_profit'], 150.0)

    def test_integration_salaries_breakdown_lists_locked_runs(self):
        run = self._lock_run()
        breakdown = compute_metric_breakdown(
            metric='salaries',
            start=None,
            end=None,
        )
        self.assertEqual(breakdown['total'], float(run.gross_total))
        self.assertGreaterEqual(breakdown['row_count'], 1)
        self.assertTrue(any(row['id'] == run.id for row in breakdown['rows']))

    def test_integration_api_includes_salaries(self):
        run = self._lock_run()
        resp = self.client.get('/api/reports/trading_profit/', {'period': 'month'})
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        summary = resp.data['summary']
        self.assertEqual(summary['salaries'], float(run.gross_total))
        drill = self.client.get(
            '/api/reports/trading_profit/breakdown/',
            {'period': 'month', 'metric': 'salaries'},
        )
        self.assertEqual(drill.status_code, status.HTTP_200_OK, drill.data)
        self.assertEqual(drill.data['total'], float(run.gross_total))

    def test_module_feature_off_excludes_salaries(self):
        run = self._lock_run()
        ModuleFeature.objects.filter(
            module__module_name='reports',
            feature_key='payroll_in_trading_profit',
        ).update(is_enabled=False)
        summary = compute_trading_profit(start=None, end=None)
        self.assertEqual(summary['salaries'], 0.0)
        self.assertEqual(summary['net_profit'], 150.0)
        # Restore for other tests in the class if shared DB — already isolated per test
        # transaction in Django TestCase.
        del run

    def test_stress_many_locked_runs_sum_gross(self):
        """Stress: several locked months still aggregate correctly."""
        totals = []
        # Use months that won't collide with unique (tenant, year, month).
        for month in range(1, 7):
            run = self._lock_run(year=2025, month=month)
            totals.append(float(run.gross_total))
        summary = compute_trading_profit(start=None, end=None)
        self.assertEqual(summary['salaries_count'], 6)
        self.assertAlmostEqual(summary['salaries'], sum(totals), places=2)

    def test_security_manager_without_profit_cannot_see_salaries(self):
        from accounts.role_definitions import ROLE_MANAGER

        self._lock_run()
        manager = User.objects.create_user('tp_pay_mgr', password='x')
        UserProfile.objects.create(
            user=manager,
            role='manager',
            custom_role=Role.objects.get(name=ROLE_MANAGER),
            is_active=True,
        )
        client = self.client.__class__()
        token = RefreshToken.for_user(manager)
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')
        resp = client.get('/api/reports/trading_profit/', {'period': 'month'})
        self.assertEqual(resp.status_code, status.HTTP_403_FORBIDDEN)

    def test_unit_payroll_gate_helper(self):
        from reports.module_settings import reports_payroll_in_trading_profit_enabled

        self.assertTrue(reports_payroll_in_trading_profit_enabled())
        with patch(
            'reports.module_settings.is_module_feature_enabled',
            return_value=False,
        ):
            self.assertFalse(reports_payroll_in_trading_profit_enabled())
