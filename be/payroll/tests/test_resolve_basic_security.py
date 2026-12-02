"""Unit, module, stress, and security coverage for basic pay resolution."""

from datetime import date
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import SimpleTestCase, TestCase
from rest_framework import status

from accounts.models import Role, UserProfile
from accounts.role_definitions import ROLE_SALES, ensure_permissions, sync_default_roles
from employees.models import Employee
from payroll.models import (
    EmployeePayAssignment,
    PayComponent,
    RolePayPackage,
    RolePayPackageLine,
)
from payroll.services import _resolve_basic, estimate_current_pay
from payroll.starters import seed_starter_components
from utils.tests.api_test_base import SuperAdminAPITestCase


class ResolveBasicUnitTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        ensure_permissions()
        sync_default_roles()
        seed_starter_components()
        cls.basic = PayComponent.objects.get(code='BASIC')
        cls.sales = Role.objects.get(name=ROLE_SALES)
        cls.package = RolePayPackage.objects.create(
            role=cls.sales,
            name='Unit package',
            default_basic=Decimal('18000.00'),
            is_active=True,
        )
        RolePayPackageLine.objects.create(
            package=cls.package,
            component=cls.basic,
            amount=Decimal('15000.00'),
            is_active=True,
        )
        cls.emp = Employee.objects.create(
            employee_id='RB-1',
            first_name='Mercy',
            last_name='David',
            email='mercy.rb@example.com',
            position=ROLE_SALES,
            hire_date=date(2024, 1, 1),
            status='active',
            salary=Decimal('25000.00'),
        )

    def test_unit_package_line_beats_salary(self):
        amount, source = _resolve_basic(
            self.emp, assignments=[], package=self.package
        )
        self.assertEqual(amount, Decimal('15000.00'))
        self.assertEqual(source, 'role_package')

    def test_unit_assignment_beats_package_and_salary(self):
        assignment = EmployeePayAssignment.objects.create(
            employee=self.emp,
            component=self.basic,
            amount=Decimal('12000.00'),
            is_active=True,
        )
        amount, source = _resolve_basic(
            self.emp, assignments=[assignment], package=self.package
        )
        self.assertEqual(amount, Decimal('12000.00'))
        self.assertEqual(source, 'assignment')

    def test_unit_salary_used_when_package_has_no_basic(self):
        RolePayPackageLine.objects.filter(
            package=self.package, component=self.basic
        ).delete()
        self.package.default_basic = None
        self.package.save(update_fields=['default_basic'])
        amount, source = _resolve_basic(
            self.emp, assignments=[], package=self.package
        )
        self.assertEqual(amount, Decimal('25000.00'))
        self.assertEqual(source, 'employee.salary')


class ResolveBasicStressTests(SimpleTestCase):
    def test_stress_money_helper_stable_across_many_calls(self):
        from payroll.engine import money

        for i in range(500):
            self.assertEqual(money(Decimal('15000.00') + Decimal(i) - Decimal(i)), Decimal('15000.00'))


class ResolveBasicApiSecurityTests(SuperAdminAPITestCase):
    def setUp(self):
        super().setUp()
        ensure_permissions()
        sync_default_roles(created_by=self.admin)
        seed_starter_components()
        self.sales = Role.objects.get(name=ROLE_SALES)
        self.basic = PayComponent.objects.get(code='BASIC')
        self.package = RolePayPackage.objects.create(
            role=self.sales,
            name='Sec package',
            default_basic=Decimal('15000.00'),
            is_active=True,
        )
        RolePayPackageLine.objects.create(
            package=self.package,
            component=self.basic,
            amount=Decimal('15000.00'),
            is_active=True,
        )
        self.user = User.objects.create_user('mercy_sec', password='x')
        UserProfile.objects.create(
            user=self.user, role='cashier', custom_role=self.sales, is_active=True
        )
        self.emp = Employee.objects.create(
            user=self.user,
            employee_id='RB-SEC',
            first_name='Mercy',
            last_name='David',
            email='mercy.sec@example.com',
            position=ROLE_SALES,
            hire_date=date(2024, 1, 1),
            status='active',
            salary=Decimal('25000.00'),
            created_by=self.admin,
        )

    def test_security_unauthenticated_staff_overview_denied(self):
        self.client.force_authenticate(user=None)
        res = self.client.get(
            f'/api/payroll/packages/staff-overview/?employee={self.emp.id}'
        )
        self.assertIn(
            res.status_code,
            (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN),
        )

    def test_security_sales_cannot_list_staff_overview(self):
        self.client.force_authenticate(user=self.user)
        res = self.client.get('/api/payroll/packages/staff-overview/')
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)

    def test_module_estimate_matches_staff_overview_for_package_basic(self):
        pay = estimate_current_pay(self.emp)
        self.assertEqual(pay['effective_basic'], '15000.00')
        res = self.client.get(
            f'/api/payroll/packages/staff-overview/?employee={self.emp.id}'
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)
        self.assertEqual(res.data['results'][0]['effective_basic'], '15000.00')
        self.assertEqual(res.data['results'][0]['record_salary'], '25000.00')
