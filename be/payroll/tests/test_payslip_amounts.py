"""Unit, integration, module, stress, corrected, and security tests for payslip amounts."""

from datetime import date
from decimal import Decimal
from unittest.mock import patch

from django.contrib.auth.models import User
from django.test import SimpleTestCase
from rest_framework import status

from accounts.models import Role, UserProfile
from accounts.role_definitions import ROLE_SALES, ensure_permissions, sync_default_roles
from employees.models import Employee
from payroll.engine import normalize_rate, resolve_component_amount
from payroll.models import (
    EmployeePayAssignment,
    PayComponent,
    Payslip,
    RolePayPackage,
    RolePayPackageLine,
)
from payroll.services import calculate_run, create_run, estimate_current_pay
from payroll.starters import seed_starter_components
from utils.tests.api_test_base import SuperAdminAPITestCase


class NormalizeRateUnitTests(SimpleTestCase):
    """Pure rate normalization — no DB."""

    def test_fraction_unchanged(self):
        self.assertEqual(normalize_rate('0.15'), Decimal('0.1500'))
        self.assertEqual(normalize_rate(Decimal('0.0300')), Decimal('0.0300'))

    def test_percent_over_one_divides_by_100(self):
        self.assertEqual(normalize_rate('15'), Decimal('0.1500'))
        self.assertEqual(normalize_rate(3), Decimal('0.0300'))

    def test_blank_and_negative_are_zero(self):
        self.assertEqual(normalize_rate(None), Decimal('0.0000'))
        self.assertEqual(normalize_rate(-2), Decimal('0.0000'))
        self.assertEqual(normalize_rate('nope'), Decimal('0.0000'))

    def test_corrected_fifteen_percent_is_not_fifteen_times_basic(self):
        housing = PayComponent(
            code='ALLOWANCE_HOUSING',
            name='Housing',
            kind=PayComponent.KIND_EARNING,
            calculation_type=PayComponent.CALC_PERCENT_BASIC,
            default_rate=Decimal('15'),
        )
        amt = resolve_component_amount(
            housing, basic=Decimal('40000'), gross_so_far=Decimal('40000')
        )
        self.assertEqual(amt, Decimal('6000.00'))
        self.assertNotEqual(amt, Decimal('600000.00'))


class PayslipAmountAPITests(SuperAdminAPITestCase):
    def setUp(self):
        super().setUp()
        ensure_permissions()
        sync_default_roles(created_by=self.admin)
        seed_starter_components()
        self.emp = Employee.objects.create(
            employee_id='AMT-1',
            first_name='Ann',
            last_name='Mount',
            email='ann.mount@example.com',
            position='Clerk',
            department='admin',
            hire_date=date(2024, 1, 1),
            status='active',
            salary=Decimal('40000.00'),
            created_by=self.admin,
        )
        self.housing = PayComponent.objects.get(code='ALLOWANCE_HOUSING')

    def test_calculate_payslip_gross_equals_basic_plus_lines(self):
        EmployeePayAssignment.objects.create(
            employee=self.emp,
            component=self.housing,
            rate=Decimal('0.1500'),
            is_active=True,
        )
        run = create_run(year=2026, month=3, user=self.admin)
        run = calculate_run(run, user=self.admin)
        slip = Payslip.objects.get(run=run, employee=self.emp)
        self.assertEqual(slip.basic_salary, Decimal('40000.00'))
        self.assertEqual(slip.gross_pay, Decimal('46000.00'))
        self.assertEqual(slip.net_pay, Decimal('46000.00'))
        line_sum = sum(
            (ln.amount for ln in slip.lines.filter(kind='earning')),
            Decimal('0.00'),
        )
        self.assertEqual(line_sum, slip.gross_pay)

    def test_api_run_payslips_include_lines_and_basic(self):
        run = create_run(year=2026, month=4, user=self.admin)
        run = calculate_run(run, user=self.admin)
        res = self.client.get(f'/api/payroll/runs/{run.id}/payslips/')
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)
        self.assertEqual(len(res.data), 1)
        row = res.data[0]
        self.assertEqual(row['basic_salary'], '40000.00')
        self.assertEqual(row['gross_pay'], '40000.00')
        self.assertEqual(row['net_pay'], '40000.00')
        codes = {ln['code'] for ln in row['lines']}
        self.assertIn('BASIC', codes)

    def test_api_percent_rate_posted_as_15_stores_fraction(self):
        res = self.client.post(
            '/api/payroll/assignments/',
            {
                'employee': self.emp.id,
                'component': self.housing.id,
                'rate': '15',
                'is_active': True,
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)
        self.assertEqual(Decimal(str(res.data['rate'])), Decimal('0.1500'))

    def test_corrected_mid_join_preview_matches_calculate(self):
        """Staff-pay preview uses the same prorated basic as Calculate."""
        self.emp.hire_date = date(2026, 12, 24)
        self.emp.save(update_fields=['hire_date'])
        with patch(
            'settings.module_features.is_module_feature_enabled', return_value=True
        ):
            preview = estimate_current_pay(self.emp, on_date=date(2026, 12, 24))
            run = create_run(year=2026, month=12, user=self.admin)
            run = calculate_run(run, user=self.admin)
        slip = Payslip.objects.get(run=run, employee=self.emp)
        self.assertEqual(preview['effective_basic'], str(slip.basic_salary))
        self.assertEqual(preview['estimated_net'], str(slip.net_pay))
        self.assertTrue(preview['proration']['prorated'])
        self.assertEqual(preview['full_basic'], '40000.00')
        self.assertLess(slip.basic_salary, Decimal('40000.00'))

    def test_module_proration_off_keeps_full_basic_on_preview_and_slip(self):
        self.emp.hire_date = date(2026, 12, 24)
        self.emp.save(update_fields=['hire_date'])
        with patch(
            'payroll.services._mid_join_proration_enabled', return_value=False
        ):
            preview = estimate_current_pay(self.emp, on_date=date(2026, 12, 24))
            run = create_run(year=2026, month=12, user=self.admin)
            run = calculate_run(run, user=self.admin)
        slip = Payslip.objects.get(run=run, employee=self.emp)
        self.assertEqual(preview['effective_basic'], '40000.00')
        self.assertEqual(slip.basic_salary, Decimal('40000.00'))

    def test_stress_many_employees_gross_matches_sum_of_nets(self):
        for i in range(40):
            Employee.objects.create(
                employee_id=f'STRESS-{i:03d}',
                first_name='S',
                last_name=str(i),
                position='Clerk',
                department='admin',
                hire_date=date(2024, 1, 1),
                status='active',
                salary=Decimal('10000.00') + Decimal(i),
                created_by=self.admin,
            )
        run = create_run(year=2026, month=5, user=self.admin)
        run = calculate_run(run, user=self.admin)
        slips = list(run.payslips.all())
        self.assertGreaterEqual(len(slips), 40)
        gross = sum((s.gross_pay for s in slips), Decimal('0.00'))
        net = sum((s.net_pay for s in slips), Decimal('0.00'))
        self.assertEqual(run.gross_total, gross)
        self.assertEqual(run.net_total, net)
        for slip in slips:
            earn = sum(
                (ln.amount for ln in slip.lines.filter(kind='earning')),
                Decimal('0.00'),
            )
            self.assertEqual(earn, slip.gross_pay)
            self.assertEqual(slip.net_pay, slip.gross_pay - slip.total_deductions)

    def test_security_unauthenticated_cannot_list_run_payslips(self):
        run = create_run(year=2026, month=6, user=self.admin)
        run = calculate_run(run, user=self.admin)
        self.client.force_authenticate(user=None)
        res = self.client.get(f'/api/payroll/runs/{run.id}/payslips/')
        self.assertIn(res.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))
        body = str(getattr(res, 'data', res.content))
        self.assertNotIn('40000', body)

    def test_security_sales_cannot_read_other_payslip_amounts(self):
        sales_role = Role.objects.get(name=ROLE_SALES)
        sales_user = User.objects.create_user('amt_sales', password='x')
        UserProfile.objects.create(
            user=sales_user, role='cashier', custom_role=sales_role, is_active=True
        )
        run = create_run(year=2026, month=7, user=self.admin)
        run = calculate_run(run, user=self.admin)
        slip = run.payslips.get(employee=self.emp)
        self.client.force_authenticate(user=sales_user)
        res = self.client.get(f'/api/payroll/payslips/{slip.id}/')
        self.assertIn(res.status_code, (status.HTTP_403_FORBIDDEN, status.HTTP_401_UNAUTHORIZED))
        payload = getattr(res, 'data', {}) or {}
        self.assertNotIn('gross_pay', payload)
        self.assertNotIn('net_pay', payload)

    def test_security_package_rate_write_requires_manage(self):
        sales_role = Role.objects.get(name=ROLE_SALES)
        sales_user = User.objects.create_user('amt_sales_pkg', password='x')
        UserProfile.objects.create(
            user=sales_user, role='cashier', custom_role=sales_role, is_active=True
        )
        package = RolePayPackage.objects.create(
            role=sales_role, name='Sales package', default_basic=Decimal('18000')
        )
        self.client.force_authenticate(user=sales_user)
        res = self.client.post(
            f'/api/payroll/packages/{package.id}/lines/',
            {'component': self.housing.id, 'rate': '15'},
            format='json',
        )
        self.assertIn(res.status_code, (status.HTTP_403_FORBIDDEN, status.HTTP_401_UNAUTHORIZED))
        self.assertFalse(
            RolePayPackageLine.objects.filter(package=package, component=self.housing).exists()
        )


class CorsClientChannelTests(SuperAdminAPITestCase):
    def test_preflight_allows_x_client_channel(self):
        from django.conf import settings

        allowed_cfg = [h.lower() for h in settings.CORS_ALLOW_HEADERS]
        self.assertIn('x-client-channel', allowed_cfg)
        res = self.client.options(
            '/api/payroll/runs/',
            HTTP_ORIGIN='http://localhost:3000',
            HTTP_ACCESS_CONTROL_REQUEST_METHOD='GET',
            HTTP_ACCESS_CONTROL_REQUEST_HEADERS='content-type,x-client-channel',
        )
        self.assertIn(res.status_code, (status.HTTP_200_OK, status.HTTP_204_NO_CONTENT))
        allowed = (res.get('Access-Control-Allow-Headers') or '').lower()
        self.assertIn('x-client-channel', allowed)
