"""
Manager leave-note edits after a decision.

Covers unit, integration, module, stress, corrected functionality, and
security for PATCH ``/api/employees/leave-requests/<id>/note/``.
"""

from datetime import timedelta

from django.contrib.auth.models import User
from django.test import TestCase
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.test import APIClient

from accounts.models import UserProfile
from accounts.role_definitions import ensure_permissions, sync_default_roles
from employees.leave import row_payload, update_leave_decision_note
from employees.models import LeaveRequest
from messaging.models import MessageOutbox
from settings.models import ModuleFeature, ModuleSettings


class LeaveNoteSuiteTests(TestCase):
    """Edit a decided manager note without changing the decision."""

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
        self.sales = self._user('note_sales', roles['Sales Personnel'], 'cashier', '0718222001')
        self.manager = self._user('note_manager', roles['Manager'], 'manager', '0718222002')
        self.director = self._user('note_director', roles['Director'], 'director', '0718222003')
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

    def _file_and_decide(self, *, decision='approved', note='Rest'):
        filed = self._client(self.sales).post('/api/employees/leave-requests/', {
            'kind': 'sick',
            'day': self.day.isoformat(),
            'note': 'Fever',
        }, format='json')
        self.assertEqual(filed.status_code, 201, filed.data)
        decided = self._client(self.manager).post(
            f"/api/employees/leave-requests/{filed.data['id']}/decide/",
            {'decision': decision, 'note': note},
            format='json',
        )
        self.assertEqual(decided.status_code, 200, decided.data)
        return LeaveRequest.objects.get(pk=filed.data['id'])

    def test_unit_update_note_keeps_status_and_bounds(self):
        leave = self._file_and_decide()
        decided_at = leave.decided_at
        decided_by_id = leave.decided_by_id
        updated = update_leave_decision_note(self.manager, leave, note='  Cover with Grace.  ')
        self.assertEqual(updated.decision_note, 'Cover with Grace.')
        self.assertEqual(updated.status, LeaveRequest.STATUS_APPROVED)
        self.assertEqual(updated.decided_by_id, decided_by_id)
        self.assertEqual(updated.decided_at, decided_at)
        with self.assertRaises(ValidationError):
            update_leave_decision_note(self.manager, leave, note='x' * 1001)
        pending = LeaveRequest.objects.create(
            user=self.sales,
            kind=LeaveRequest.KIND_SICK,
            day=self.day + timedelta(days=2),
            note='Headache',
            status=LeaveRequest.STATUS_PENDING,
        )
        with self.assertRaises(ValidationError):
            update_leave_decision_note(self.manager, pending, note='Too soon')

    def test_unit_payload_flags_edit_only_after_decision(self):
        pending = LeaveRequest.objects.create(
            user=self.sales,
            kind=LeaveRequest.KIND_LEAVE,
            day=self.day + timedelta(days=4),
            note='Travel',
            status=LeaveRequest.STATUS_PENDING,
        )
        pending_row = row_payload(pending, self.manager)
        self.assertTrue(pending_row['can_decide'])
        self.assertFalse(pending_row['can_edit_note'])
        leave = self._file_and_decide()
        manager_row = row_payload(leave, self.manager)
        staff_row = row_payload(leave, self.sales)
        self.assertFalse(manager_row['can_decide'])
        self.assertTrue(manager_row['can_edit_note'])
        self.assertFalse(staff_row['can_edit_note'])
        self.assertNotIn('0718222001', str(manager_row))

    def test_integration_manager_edits_approved_note(self):
        leave = self._file_and_decide(note='Rest')
        before = MessageOutbox.objects.count()
        patched = self._client(self.manager).patch(
            f'/api/employees/leave-requests/{leave.id}/note/',
            {'note': 'Cover arranged with Grace.'},
            format='json',
        )
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(patched.data['decision_note'], 'Cover arranged with Grace.')
        self.assertEqual(patched.data['status'], 'approved')
        self.assertTrue(patched.data['can_edit_note'])
        self.assertFalse(patched.data['can_decide'])
        self.assertEqual(MessageOutbox.objects.count(), before)
        listing = self._client(self.sales).get('/api/employees/leave-requests/')
        hit = next(row for row in listing.data['results'] if row['id'] == leave.id)
        self.assertEqual(hit['decision_note'], 'Cover arranged with Grace.')
        self.assertFalse(hit['can_edit_note'])
        self.assertNotIn('0718222001', str(patched.data))

    def test_module_feature_off_blocks_note_edit(self):
        leave = self._file_and_decide()
        ModuleFeature.objects.filter(feature_key='leave_requests').update(is_enabled=False)
        hidden = self._client(self.manager).patch(
            f'/api/employees/leave-requests/{leave.id}/note/',
            {'note': 'Should not save'},
            format='json',
        )
        self.assertEqual(hidden.status_code, 403)
        leave.refresh_from_db()
        self.assertEqual(leave.decision_note, 'Rest')

    def test_stress_repeated_note_edits_stay_consistent(self):
        leave = self._file_and_decide(note='Start')
        client = self._client(self.manager)
        for index in range(80):
            text = f'Note {index}'
            patched = client.patch(
                f'/api/employees/leave-requests/{leave.id}/note/',
                {'note': text},
                format='json',
            )
            self.assertEqual(patched.status_code, 200, patched.data)
            self.assertEqual(patched.data['decision_note'], text)
            self.assertEqual(patched.data['status'], 'approved')
        leave.refresh_from_db()
        self.assertEqual(leave.decision_note, 'Note 79')
        self.assertEqual(leave.status, LeaveRequest.STATUS_APPROVED)

    def test_corrected_manager_note_is_editable_after_decide(self):
        """The locked manager note after decide can now be changed."""
        leave = self._file_and_decide(decision='rejected', note='Need you on the floor')
        blocked_blank = self._client(self.manager).patch(
            f'/api/employees/leave-requests/{leave.id}/note/',
            {'note': '   '},
            format='json',
        )
        self.assertEqual(blocked_blank.status_code, 400, blocked_blank.data)
        leave.refresh_from_db()
        self.assertEqual(leave.decision_note, 'Need you on the floor')
        patched = self._client(self.manager).patch(
            f'/api/employees/leave-requests/{leave.id}/note/',
            {'note': 'Cover is short today.'},
            format='json',
        )
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(patched.data['status'], 'rejected')
        self.assertEqual(patched.data['decision_note'], 'Cover is short today.')
        again = self._client(self.manager).post(
            f'/api/employees/leave-requests/{leave.id}/decide/',
            {'decision': 'approved', 'note': 'Changed mind'},
            format='json',
        )
        self.assertEqual(again.status_code, 400, again.data)
        leave.refresh_from_db()
        self.assertEqual(leave.status, LeaveRequest.STATUS_REJECTED)

    def test_security_note_edit_authz_and_non_leak(self):
        leave = self._file_and_decide()
        path = f'/api/employees/leave-requests/{leave.id}/note/'
        anonymous = APIClient().patch(path, {'note': 'Nope'}, format='json')
        self.assertEqual(anonymous.status_code, 401)
        staff = self._client(self.sales).patch(path, {'note': 'Staff edit'}, format='json')
        self.assertEqual(staff.status_code, 403)
        self.assertNotIn('0718222001', str(staff.data))
        self_edit = self._client(self.manager)
        own = self_edit.post('/api/employees/leave-requests/', {
            'kind': 'leave',
            'day': (self.day + timedelta(days=3)).isoformat(),
        }, format='json')
        self.assertEqual(own.status_code, 201, own.data)
        director_ok = self._client(self.director).post(
            f"/api/employees/leave-requests/{own.data['id']}/decide/",
            {'decision': 'approved', 'note': 'Ok'},
            format='json',
        )
        self.assertEqual(director_ok.status_code, 200, director_ok.data)
        own_blocked = self._client(self.manager).patch(
            f"/api/employees/leave-requests/{own.data['id']}/note/",
            {'note': 'My own'},
            format='json',
        )
        self.assertIn(own_blocked.status_code, (403, 400))
        peer = self._user(
            'note_manager_2',
            self.manager.profile.custom_role,
            'manager',
            '0718222004',
        )
        peer_blocked = self._client(peer).patch(
            f"/api/employees/leave-requests/{own.data['id']}/note/",
            {'note': 'Peer edit'},
            format='json',
        )
        self.assertEqual(peer_blocked.status_code, 403, peer_blocked.data)
        get_blocked = self._client(self.manager).get(path)
        self.assertEqual(get_blocked.status_code, 405)
        post_blocked = self._client(self.manager).post(path, {'note': 'Post'}, format='json')
        self.assertEqual(post_blocked.status_code, 405)
        missing = self._client(self.manager).patch(
            '/api/employees/leave-requests/999999/note/',
            {'note': 'Missing'},
            format='json',
        )
        self.assertEqual(missing.status_code, 400)
        self.assertNotIn('0718222001', str(missing.data))
        leave.refresh_from_db()
        self.assertEqual(leave.decision_note, 'Rest')
        with self.assertRaises(PermissionDenied):
            update_leave_decision_note(self.sales, leave, note='Staff')
