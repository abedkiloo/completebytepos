"""
Leave notes may be up to 1000 characters.

Covers unit, integration, module, stress, corrected functionality, and
security for the longer staff and manager notes.
"""

from datetime import timedelta

from django.contrib.auth.models import User
from django.test import TestCase
from django.utils import timezone
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIClient

from accounts.models import UserProfile
from accounts.role_definitions import ensure_permissions, sync_default_roles
from employees.leave import NOTE_MAX, file_leave, update_leave_decision_note
from employees.models import LeaveRequest
from settings.models import ModuleFeature, ModuleSettings


LONG_NOTE = (
    'Family travel upcountry with a full handover. '
    'Till close, supplier calls, and the Friday stock count are covered. '
) * 8


class LeaveNoteLengthSuiteTests(TestCase):
    """Staff and manager notes may hold more words than the old 300 cap."""

    def setUp(self):
        ensure_permissions()
        roles = sync_default_roles()
        module, _ = ModuleSettings.objects.update_or_create(
            module_name='employees',
            defaults={'description': 'Employees', 'is_enabled': True},
        )
        ModuleFeature.objects.update_or_create(
            module=module,
            feature_key='leave_requests',
            defaults={'feature_name': 'Leave', 'is_enabled': True},
        )
        self.sales = self._user('long_sales', roles['Sales Personnel'], 'cashier', '0718333001')
        self.manager = self._user('long_manager', roles['Manager'], 'manager', '0718333002')
        self.day = timezone.localdate() + timedelta(days=1)

    def _user(self, username, role, legacy, phone):
        user = User.objects.create_user(username, password='secret-pass')
        UserProfile.objects.create(
            user=user,
            role=legacy,
            custom_role=role,
            phone_number=phone,
        )
        return user

    def _client(self, user):
        client = APIClient()
        client.force_authenticate(user=user)
        return client

    def test_unit_note_max_is_1000_and_bounds_hold(self):
        self.assertEqual(NOTE_MAX, 1000)
        self.assertEqual(LeaveRequest._meta.get_field('note').max_length, 1000)
        self.assertEqual(LeaveRequest._meta.get_field('decision_note').max_length, 1000)
        leave = file_leave(self.sales, kind='sick', day=self.day, note='x' * 1000)
        self.assertEqual(len(leave.note), 1000)
        with self.assertRaises(ValidationError):
            file_leave(
                self.sales,
                kind='sick',
                day=self.day + timedelta(days=1),
                note='x' * 1001,
            )

    def test_integration_400_and_1000_character_notes_save(self):
        staff_note = ('Handover for the till and supplier calls. ' * 12)[:400].strip()
        self.assertGreater(len(staff_note), 300)
        filed = self._client(self.sales).post('/api/employees/leave-requests/', {
            'kind': 'sick',
            'day': self.day.isoformat(),
            'note': staff_note,
        }, format='json')
        self.assertEqual(filed.status_code, 201, filed.data)
        self.assertEqual(filed.data['note'], staff_note)
        manager_note = ('Cover arranged with Grace and the Friday count. ' * 20)[:1000].strip()
        decided = self._client(self.manager).post(
            f"/api/employees/leave-requests/{filed.data['id']}/decide/",
            {'decision': 'approved', 'note': manager_note},
            format='json',
        )
        self.assertEqual(decided.status_code, 200, decided.data)
        self.assertEqual(decided.data['decision_note'], manager_note)
        patched = self._client(self.manager).patch(
            f"/api/employees/leave-requests/{filed.data['id']}/note/",
            {'note': LONG_NOTE[:1000]},
            format='json',
        )
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(patched.data['decision_note'], LONG_NOTE[:1000].strip())
        self.assertNotIn('0718333001', str(patched.data))

    def test_module_feature_off_blocks_a_long_note(self):
        ModuleFeature.objects.filter(feature_key='leave_requests').update(is_enabled=False)
        hidden = self._client(self.sales).post('/api/employees/leave-requests/', {
            'kind': 'sick',
            'day': self.day.isoformat(),
            'note': 'x' * 400,
        }, format='json')
        self.assertEqual(hidden.status_code, 403)
        self.assertFalse(LeaveRequest.objects.filter(user=self.sales).exists())

    def test_stress_repeated_long_manager_notes_stay_intact(self):
        leave = file_leave(self.sales, kind='sick', day=self.day, note='Fever')
        decided = self._client(self.manager).post(
            f'/api/employees/leave-requests/{leave.id}/decide/',
            {'decision': 'approved', 'note': 'Rest'},
            format='json',
        )
        self.assertEqual(decided.status_code, 200, decided.data)
        client = self._client(self.manager)
        for index in range(40):
            text = (f'Long note {index}. ' + ('Cover details. ' * 40))[:1000].strip()
            patched = client.patch(
                f'/api/employees/leave-requests/{leave.id}/note/',
                {'note': text},
                format='json',
            )
            self.assertEqual(patched.status_code, 200, patched.data)
            self.assertEqual(patched.data['decision_note'], text)
            self.assertGreater(len(patched.data['decision_note']), 300)
        leave.refresh_from_db()
        self.assertGreater(len(leave.decision_note), 300)
        self.assertTrue(leave.decision_note.startswith('Long note 39.'))

    def test_corrected_notes_longer_than_300_are_accepted(self):
        """A 400-character leave note used to be refused at 300."""
        note = 'Please cover the till, the supplier calls, and the Friday count. ' * 8
        self.assertGreater(len(note), 300)
        self.assertLessEqual(len(note), 1000)
        filed = self._client(self.sales).post('/api/employees/leave-requests/', {
            'kind': 'leave',
            'day': self.day.isoformat(),
            'note': note,
        }, format='json')
        self.assertEqual(filed.status_code, 201, filed.data)
        self.assertEqual(filed.data['note'], note.strip())
        too_long = self._client(self.sales).post('/api/employees/leave-requests/', {
            'kind': 'sick',
            'day': (self.day + timedelta(days=1)).isoformat(),
            'note': 'y' * 1001,
        }, format='json')
        self.assertEqual(too_long.status_code, 400, too_long.data)
        self.assertIn('1000', str(too_long.data))

    def test_security_long_note_authz_and_non_leak(self):
        filed = self._client(self.sales).post('/api/employees/leave-requests/', {
            'kind': 'sick',
            'day': self.day.isoformat(),
            'note': 'x' * 400,
        }, format='json')
        self.assertEqual(filed.status_code, 201, filed.data)
        path = f"/api/employees/leave-requests/{filed.data['id']}/decide/"
        anonymous = APIClient().post(path, {'decision': 'approved', 'note': 'x' * 400}, format='json')
        self.assertEqual(anonymous.status_code, 401)
        staff = self._client(self.sales).post(
            path,
            {'decision': 'approved', 'note': 'x' * 400},
            format='json',
        )
        self.assertEqual(staff.status_code, 403)
        self.assertNotIn('0718333001', str(staff.data))
        huge = self._client(self.manager).post(
            path,
            {'decision': 'rejected', 'note': 'z' * 1001},
            format='json',
        )
        self.assertEqual(huge.status_code, 400, huge.data)
        self.assertNotIn('0718333001', str(huge.data))
        leave = LeaveRequest.objects.get(pk=filed.data['id'])
        self.assertEqual(leave.status, LeaveRequest.STATUS_PENDING)
        with self.assertRaises(ValidationError):
            update_leave_decision_note(self.manager, leave, note='too soon')
