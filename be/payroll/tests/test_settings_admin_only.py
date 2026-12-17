"""Security: payroll settings writes are Admin / Super Admin only."""

from django.contrib.auth.models import User
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import UserProfile
from accounts.role_definitions import (
    ROLE_MANAGER,
    ensure_permissions,
    sync_default_roles,
)
from settings.models import ModuleSettings
from utils.tests.api_test_base import SuperAdminAPITestCase


class PayrollSettingsAdminOnlyTests(SuperAdminAPITestCase):
    """PATCH /api/payroll/settings/ rejects managers; Admin may write."""

    def setUp(self):
        super().setUp()
        ensure_permissions()
        roles = sync_default_roles(created_by=self.admin)
        ModuleSettings.objects.update_or_create(
            module_name='payroll',
            defaults={'description': 'payroll', 'is_enabled': True},
        )
        self.roles = roles

    def _manager_client(self):
        user = User.objects.create_user('pay_settings_mgr', password='secret-pass')
        UserProfile.objects.create(
            user=user,
            role='manager',
            custom_role=self.roles[ROLE_MANAGER],
        )
        client = APIClient()
        client.force_authenticate(user=user)
        return client

    def test_manager_cannot_patch_payroll_settings(self):
        denied = self._manager_client().patch(
            '/api/payroll/settings/',
            {'currency': 'KES'},
            format='json',
        )
        self.assertEqual(denied.status_code, status.HTTP_403_FORBIDDEN)

    def test_admin_can_patch_payroll_settings(self):
        ok = self.client.patch(
            '/api/payroll/settings/',
            {'letterhead_line': 'Admin shop'},
            format='json',
        )
        self.assertEqual(ok.status_code, status.HTTP_200_OK, ok.data)
        self.assertEqual(ok.data['letterhead_line'], 'Admin shop')
