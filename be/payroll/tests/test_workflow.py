from datetime import date
from decimal import Decimal

from rest_framework import status

from accounts.role_definitions import ensure_permissions, sync_default_roles
from employees.models import Employee
from payroll.models import PayrollRun, Payslip
from payroll.services import (
    PayrollError,
    approve_and_lock,
    calculate_run,
    create_run,
    submit_run,
)
from payroll.starters import seed_starter_components
from utils.tests.api_test_base import SuperAdminAPITestCase


class PayrollWorkflowTests(SuperAdminAPITestCase):
    def setUp(self):
        super().setUp()
        ensure_permissions()
        sync_default_roles(created_by=self.admin)
        seed_starter_components()
        self.emp = Employee.objects.create(
            employee_id='PAY-001',
            first_name='Pay',
            last_name='Tester',
            email='pay.tester@example.com',
            position='Clerk',
            department='admin',
            hire_date=date(2024, 1, 1),
            status='active',
            salary=Decimal('40000.00'),
            created_by=self.admin,
        )

    def test_full_run_lifecycle(self):
        run = create_run(year=2026, month=3, user=self.admin)
        self.assertEqual(run.status, PayrollRun.STATUS_DRAFT)

        run = calculate_run(run, user=self.admin)
        self.assertEqual(run.status, PayrollRun.STATUS_CALCULATED)
        self.assertEqual(run.employee_count, 1)
        slip = Payslip.objects.get(run=run, employee=self.emp)
        self.assertEqual(slip.basic_salary, Decimal('40000.00'))
        self.assertEqual(slip.net_pay, Decimal('40000.00'))

        run = submit_run(run, user=self.admin)
        self.assertEqual(run.status, PayrollRun.STATUS_PENDING_APPROVAL)

        run = approve_and_lock(run, user=self.admin)
        self.assertEqual(run.status, PayrollRun.STATUS_LOCKED)
        self.assertIsNotNone(run.locked_at)

        with self.assertRaises(PayrollError):
            calculate_run(run, user=self.admin)

    def test_api_create_calculate_approve(self):
        create = self.client.post(
            '/api/payroll/runs/',
            {'year': 2026, 'month': 4, 'notes': 'April'},
            format='json',
        )
        self.assertEqual(create.status_code, status.HTTP_201_CREATED, create.data)
        run_id = create.data['id']

        calc = self.client.post(f'/api/payroll/runs/{run_id}/calculate/')
        self.assertEqual(calc.status_code, status.HTTP_200_OK, calc.data)
        self.assertEqual(calc.data['status'], 'calculated')
        self.assertEqual(calc.data['employee_count'], 1)

        submit = self.client.post(f'/api/payroll/runs/{run_id}/submit/')
        self.assertEqual(submit.status_code, status.HTTP_200_OK, submit.data)

        approve = self.client.post(f'/api/payroll/runs/{run_id}/approve/')
        self.assertEqual(approve.status_code, status.HTTP_200_OK, approve.data)
        self.assertEqual(approve.data['status'], 'locked')

        slips = self.client.get(f'/api/payroll/runs/{run_id}/payslips/')
        self.assertEqual(slips.status_code, status.HTTP_200_OK)
        self.assertEqual(len(slips.data), 1)

        pdf = self.client.get(f'/api/payroll/payslips/{slips.data[0]["id"]}/pdf/')
        self.assertEqual(pdf.status_code, status.HTTP_200_OK)
        self.assertEqual(pdf['Content-Type'], 'application/pdf')
        self.assertTrue(pdf.content.startswith(b'%PDF'))

    def test_settings_and_components(self):
        settings = self.client.get('/api/payroll/settings/')
        self.assertEqual(settings.status_code, status.HTTP_200_OK)
        self.assertFalse(settings.data['statutory_enabled'])

        comps = self.client.get('/api/payroll/components/?page_size=100')
        self.assertEqual(comps.status_code, status.HTTP_200_OK)
        rows = comps.data.get('results', comps.data)
        codes = {c['code'] for c in rows}
        self.assertIn('BASIC', codes)
        self.assertIn('BONUS_APPRAISAL', codes)

    def test_corrected_empty_run_cannot_submit_with_guidance(self):
        """Corrected: empty calculate blocks submit with staff-setup guidance."""
        Employee.objects.all().delete()
        run = create_run(year=2026, month=5, user=self.admin)
        run = calculate_run(run, user=self.admin)
        self.assertEqual(run.employee_count, 0)
        with self.assertRaises(PayrollError) as ctx:
            submit_run(run, user=self.admin)
        self.assertIn('Staff pay', str(ctx.exception))
        self.assertIn('Calculate', str(ctx.exception))

    def test_security_manager_can_create_run_sales_cannot(self):
        """Security: Manager gains create; Sales stays view_own only."""
        from django.contrib.auth.models import User

        from accounts.models import Role, UserProfile
        from accounts.role_definitions import ROLE_MANAGER, ROLE_SALES

        manager_role = Role.objects.get(name=ROLE_MANAGER)
        sales_role = Role.objects.get(name=ROLE_SALES)
        mgr_user = User.objects.create_user('pay_mgr', password='x')
        UserProfile.objects.create(
            user=mgr_user, role='manager', custom_role=manager_role
        )
        sales_user = User.objects.create_user('pay_sales', password='x')
        UserProfile.objects.create(
            user=sales_user, role='cashier', custom_role=sales_role
        )

        self.client.force_authenticate(user=mgr_user)
        ok = self.client.post(
            '/api/payroll/runs/',
            {'year': 2026, 'month': 6},
            format='json',
        )
        self.assertEqual(ok.status_code, status.HTTP_201_CREATED, ok.data)

        self.client.force_authenticate(user=sales_user)
        denied = self.client.post(
            '/api/payroll/runs/',
            {'year': 2026, 'month': 7},
            format='json',
        )
        self.assertIn(denied.status_code, (status.HTTP_403_FORBIDDEN, status.HTTP_401_UNAUTHORIZED))

        self.client.force_authenticate(user=None)
        anon = self.client.post(
            '/api/payroll/runs/',
            {'year': 2026, 'month': 8},
            format='json',
        )
        self.assertIn(anon.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))

    def test_corrected_admin_can_submit_and_self_approve(self):
        """Corrected: Admin (not only Django superuser) can lock their own run."""
        from django.contrib.auth.models import User

        from accounts.models import Role, UserProfile
        from accounts.role_definitions import ROLE_SUPER_ADMIN

        admin_user = User.objects.create_user('store_admin', password='x')
        UserProfile.objects.create(
            user=admin_user,
            role='admin',
            custom_role=Role.objects.get(name=ROLE_SUPER_ADMIN),
            is_active=True,
        )
        run = create_run(year=2026, month=10, user=admin_user)
        run = calculate_run(run, user=admin_user)
        self.assertGreaterEqual(run.employee_count, 1)
        run = submit_run(run, user=admin_user)
        locked = approve_and_lock(run, user=admin_user)
        self.assertEqual(locked.status, PayrollRun.STATUS_LOCKED)

    def test_security_manager_cannot_self_approve_submitted_run(self):
        """Security: Manager who submits still needs a different Admin to lock."""
        from django.contrib.auth.models import User

        from accounts.models import Role, UserProfile
        from accounts.role_definitions import ROLE_MANAGER

        mgr = User.objects.create_user('pay_mgr_lock', password='x')
        UserProfile.objects.create(
            user=mgr,
            role='manager',
            custom_role=Role.objects.get(name=ROLE_MANAGER),
            is_active=True,
        )
        run = create_run(year=2026, month=11, user=mgr)
        run = calculate_run(run, user=mgr)
        run = submit_run(run, user=mgr)
        with self.assertRaises(PayrollError) as ctx:
            approve_and_lock(run, user=mgr)
        self.assertIn('cannot also approve', str(ctx.exception))
        self.assertEqual(ctx.exception.status, 403)
