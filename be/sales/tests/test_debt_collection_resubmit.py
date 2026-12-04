"""Unit, integration, module, stress, security, and corrected debt-resubmit tests."""

from __future__ import annotations

from decimal import Decimal
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.exceptions import ValidationError
from django.test import RequestFactory, TestCase
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import Permission
from approvals.models import PendingChange
from sales.debt_collection_approval import (
    queue_debt_collection,
    resubmit_debt_collection,
)
from sales.models import Customer
from settings.models import ModuleSetting
from settings.settings_service import SettingsService
from utils.tests.api_test_base import ManagerAPITestCase

User = get_user_model()


def _seed_customer_settings():
    cache.clear()
    for key, default in (
        ('show_wallet_balance', True),
        ('enable_wallet_payment', True),
    ):
        ModuleSetting.objects.update_or_create(
            module='customers',
            key=key,
            defaults={
                'label': key,
                'description': '',
                'default_value': default,
                'value': default,
            },
        )


class DebtCollectionResubmitUnitTests(TestCase):
    """Unit: payload update + ownership/status guards."""

    def setUp(self):
        self.factory = RequestFactory()
        self.maker = User.objects.create_user(username='maker_dc', password='x')
        self.other = User.objects.create_user(username='other_dc', password='x')
        self.customer = Customer.objects.create(
            name='Njoki',
            phone='0700000001',
            wallet_balance=Decimal('-100.00'),
        )
        self.request = self.factory.post('/')
        self.request.user = self.maker

    def _rejected_change(self, *, amount='40.00', made_by=None):
        req = self.factory.post('/')
        req.user = made_by or self.maker
        with mock.patch('daily_notes.approval_notice.notify_managers_for_change'):
            change = queue_debt_collection(
                req,
                self.customer,
                amount=Decimal(amount),
                payment_method='cash',
                notes='first try',
            )
        change.status = PendingChange.STATUS_REJECTED
        change.rejection_reason = 'Wrong amount'
        change.save(update_fields=['status', 'rejection_reason'])
        return change

    def test_resubmit_updates_payload_and_clears_rejection(self):
        change = self._rejected_change()
        with mock.patch('daily_notes.approval_notice.notify_managers_for_change'), mock.patch(
            'daily_notes.approval_notice.complete_requester_notices_for_change'
        ), mock.patch('approvals.service._audit_pending'):
            updated = resubmit_debt_collection(
                self.request,
                change,
                self.customer,
                amount=Decimal('55.00'),
                payment_method='cash',
                notes='corrected',
            )
        updated.refresh_from_db()
        self.assertEqual(updated.status, PendingChange.STATUS_PENDING)
        self.assertEqual(updated.apply_payload['amount'], '55.00')
        self.assertEqual(updated.proposed_values['amount'], '55.00')
        self.assertEqual(updated.rejection_reason, '')
        self.assertIsNone(updated.checked_by_id)

    def test_resubmit_keeps_prior_receipt_when_blank(self):
        change = self._rejected_change()
        change.apply_payload = {
            **change.apply_payload,
            'receipt_image_path': 'debt_receipts/pending/abc.jpg',
            'payment_method': 'mpesa',
            'reference': 'QWERTY12345',
        }
        change.save(update_fields=['apply_payload'])
        with mock.patch('daily_notes.approval_notice.notify_managers_for_change'), mock.patch(
            'daily_notes.approval_notice.complete_requester_notices_for_change'
        ), mock.patch('approvals.service._audit_pending'):
            updated = resubmit_debt_collection(
                self.request,
                change,
                self.customer,
                amount=Decimal('40.00'),
                payment_method='mpesa',
                reference='QWERTY12345',
                receipt_image_path='',
            )
        self.assertEqual(
            updated.apply_payload['receipt_image_path'],
            'debt_receipts/pending/abc.jpg',
        )

    def test_resubmit_rejects_wrong_owner(self):
        change = self._rejected_change()
        other_req = self.factory.post('/')
        other_req.user = self.other
        with self.assertRaises(ValidationError):
            resubmit_debt_collection(
                other_req,
                change,
                self.customer,
                amount=Decimal('10.00'),
                payment_method='cash',
            )

    def test_resubmit_rejects_non_rejected(self):
        change = self._rejected_change()
        change.status = PendingChange.STATUS_PENDING
        change.save(update_fields=['status'])
        with self.assertRaises(ValidationError):
            resubmit_debt_collection(
                self.request,
                change,
                self.customer,
                amount=Decimal('10.00'),
                payment_method='cash',
            )

    def test_resubmit_rejects_customer_mismatch(self):
        change = self._rejected_change()
        other_customer = Customer.objects.create(name='Other', phone='0700000099')
        with self.assertRaises(ValidationError):
            resubmit_debt_collection(
                self.request,
                change,
                other_customer,
                amount=Decimal('10.00'),
                payment_method='cash',
            )

    def test_resubmit_stress_many_amount_updates(self):
        change = self._rejected_change(amount='1.00')
        with mock.patch('daily_notes.approval_notice.notify_managers_for_change'), mock.patch(
            'daily_notes.approval_notice.complete_requester_notices_for_change'
        ), mock.patch('approvals.service._audit_pending'):
            for i in range(120):
                amount = Decimal(f'{i + 2}.00')
                change.status = PendingChange.STATUS_REJECTED
                change.save(update_fields=['status'])
                resubmit_debt_collection(
                    self.request,
                    change,
                    self.customer,
                    amount=amount,
                    payment_method='cash',
                )
        change.refresh_from_db()
        self.assertEqual(change.apply_payload['amount'], '121.00')
        self.assertEqual(change.status, PendingChange.STATUS_PENDING)


class DebtCollectionResubmitAPITests(ManagerAPITestCase):
    """Integration + security for receive-wallet-payment resubmit_of."""

    def setUp(self):
        super().setUp()
        _seed_customer_settings()
        self.customer = Customer.objects.create(
            name='Wambua',
            phone='0711000001',
            wallet_balance=Decimal('-200.00'),
            is_active=True,
        )
        # Strip approve so collections queue instead of posting live.
        self.manager_role.permissions.remove(
            Permission.objects.get(module='debt_management', action='approve')
        )

    def _queue_and_reject(self):
        with mock.patch('daily_notes.approval_notice.notify_managers_for_change'):
            res = self.client.post(
                f'/api/sales/customers/{self.customer.id}/receive-wallet-payment/',
                {'amount': '25.00', 'payment_method': 'cash', 'notes': 'first'},
                format='json',
            )
        self.assertEqual(res.status_code, status.HTTP_202_ACCEPTED, res.data)
        change = PendingChange.objects.get(pk=res.data['pending_change']['id'])
        change.status = PendingChange.STATUS_REJECTED
        change.rejection_reason = 'Use till receipt'
        change.save(update_fields=['status', 'rejection_reason'])
        return change

    def test_resubmit_of_sends_corrected_collection_back(self):
        change = self._queue_and_reject()
        with mock.patch('daily_notes.approval_notice.notify_managers_for_change'), mock.patch(
            'daily_notes.approval_notice.complete_requester_notices_for_change'
        ):
            res = self.client.post(
                f'/api/sales/customers/{self.customer.id}/receive-wallet-payment/',
                {
                    'amount': '30.00',
                    'payment_method': 'cash',
                    'notes': 'fixed',
                    'resubmit_of': change.id,
                },
                format='json',
            )
        self.assertEqual(res.status_code, status.HTTP_202_ACCEPTED, res.data)
        change.refresh_from_db()
        self.assertEqual(change.status, PendingChange.STATUS_PENDING)
        self.assertEqual(change.apply_payload['amount'], '30.00')
        self.assertEqual(change.apply_payload['notes'], 'fixed')
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.wallet_balance, Decimal('-200.00'))

    def test_corrected_functionality_edit_form_path_not_blind_resubmit(self):
        change = self._queue_and_reject()
        prior_amount = change.apply_payload['amount']
        with mock.patch('daily_notes.approval_notice.notify_managers_for_change'), mock.patch(
            'daily_notes.approval_notice.complete_requester_notices_for_change'
        ):
            res = self.client.post(
                f'/api/sales/customers/{self.customer.id}/receive-wallet-payment/',
                {
                    'amount': '99.50',
                    'payment_method': 'cash',
                    'resubmit_of': change.id,
                },
                format='json',
            )
        self.assertEqual(res.status_code, status.HTTP_202_ACCEPTED, res.data)
        change.refresh_from_db()
        self.assertNotEqual(change.apply_payload['amount'], prior_amount)
        self.assertEqual(change.apply_payload['amount'], '99.50')

    def test_security_unauthenticated_denied(self):
        change = self._queue_and_reject()
        client = APIClient()
        res = client.post(
            f'/api/sales/customers/{self.customer.id}/receive-wallet-payment/',
            {'amount': '10.00', 'payment_method': 'cash', 'resubmit_of': change.id},
            format='json',
        )
        self.assertIn(res.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))

    def test_security_idor_other_users_rejected_collection(self):
        from accounts.models import UserProfile

        change = self._queue_and_reject()
        other = User.objects.create_user(username='other_cashier', password='x')
        UserProfile.objects.create(
            user=other,
            role='manager',
            custom_role=self.manager_role,
            is_active=True,
        )
        client = APIClient()
        client.force_authenticate(other)
        res = client.post(
            f'/api/sales/customers/{self.customer.id}/receive-wallet-payment/',
            {'amount': '10.00', 'payment_method': 'cash', 'resubmit_of': change.id},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        change.refresh_from_db()
        self.assertEqual(change.status, PendingChange.STATUS_REJECTED)

    def test_security_missing_update_permission(self):
        change = self._queue_and_reject()
        self.manager_role.permissions.remove(
            Permission.objects.get(module='debt_management', action='update')
        )
        res = self.client.post(
            f'/api/sales/customers/{self.customer.id}/receive-wallet-payment/',
            {'amount': '10.00', 'payment_method': 'cash', 'resubmit_of': change.id},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)

    def test_module_wallet_payment_disabled(self):
        change = self._queue_and_reject()
        SettingsService.set('customers', 'enable_wallet_payment', False)
        cache.clear()
        res = self.client.post(
            f'/api/sales/customers/{self.customer.id}/receive-wallet-payment/',
            {'amount': '10.00', 'payment_method': 'cash', 'resubmit_of': change.id},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)

    def test_resubmit_missing_change_404(self):
        res = self.client.post(
            f'/api/sales/customers/{self.customer.id}/receive-wallet-payment/',
            {'amount': '10.00', 'payment_method': 'cash', 'resubmit_of': 999999},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_404_NOT_FOUND)
