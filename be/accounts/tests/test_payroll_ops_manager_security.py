"""Security and stress coverage for Manager payroll ops grants."""

from django.contrib.auth.models import User
from django.test import TestCase

from accounts.models import Permission, Role, UserProfile
from accounts.role_definitions import (
    ROLE_MANAGER,
    ROLE_SALES,
    ensure_permissions,
    grant_payroll_ops_to_manager,
    sync_default_roles,
)


class PayrollOpsManagerSecurityTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        ensure_permissions()
        sync_default_roles()
        cls.manager_role = Role.objects.get(name=ROLE_MANAGER)
        cls.sales_role = Role.objects.get(name=ROLE_SALES)

    def test_security_manager_lacks_approve_privilege(self):
        user = User.objects.create_user('mgr_pay_sec', password='x')
        UserProfile.objects.create(
            user=user, role='manager', custom_role=self.manager_role
        )
        self.assertTrue(user.profile.has_permission('payroll', 'create'))
        self.assertTrue(user.profile.has_permission('payroll', 'update'))
        self.assertFalse(user.profile.has_permission('payroll', 'approve'))

    def test_security_sales_cannot_create_or_manage_payroll(self):
        user = User.objects.create_user('sales_pay_sec', password='x')
        UserProfile.objects.create(
            user=user, role='cashier', custom_role=self.sales_role
        )
        self.assertTrue(user.profile.has_permission('payroll', 'view_own'))
        self.assertFalse(user.profile.has_permission('payroll', 'create'))
        self.assertFalse(user.profile.has_permission('payroll', 'manage'))
        self.assertFalse(user.profile.has_permission('payroll', 'approve'))

    def test_module_payroll_permissions_exist_for_ops(self):
        for action in ('view', 'create', 'update', 'manage', 'export', 'approve', 'view_own'):
            self.assertTrue(
                Permission.objects.filter(module='payroll', action=action).exists(),
                f'missing payroll.{action}',
            )

    def test_stress_grant_payroll_ops_idempotent(self):
        """Stress: hundreds of sequential grants stay idempotent (no approve leak)."""
        results = [grant_payroll_ops_to_manager() for _ in range(300)]
        self.assertTrue(all(isinstance(n, int) and n >= 0 for n in results))
        # After the first pass, further grants add nothing.
        self.assertTrue(all(n == 0 for n in results[1:]))
        self.assertTrue(
            self.manager_role.permissions.filter(
                module='payroll', action='create'
            ).exists()
        )
        self.assertFalse(
            self.manager_role.permissions.filter(
                module='payroll', action='approve'
            ).exists()
        )
