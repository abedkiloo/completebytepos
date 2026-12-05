"""Cashier sales wait for manager approval before stock, books, or receipts."""

from decimal import Decimal
from unittest.mock import patch

from django.contrib.auth.models import User
from django.core.exceptions import ValidationError
from django.test import RequestFactory, TestCase
from rest_framework import status
from rest_framework_simplejwt.tokens import RefreshToken

from accounts.models import Role, UserProfile
from accounts.role_definitions import ROLE_MANAGER, ROLE_SUPER_ADMIN
from agents.push import FakePushNotifier, set_push_notifier
from approvals.apply import apply_pending_change
from approvals.models import PendingChange
from approvals.permissions import user_can_check
from approvals.registry import ACTION_SALE_COMPLETE, CHECKER_MODULE_BY_ACTION
from daily_notes.models import DailyNote, DailyTask
from inventory.models import StockMovement
from products.models import Category, Product
from accounting.models import Transaction
from accounting.services import create_sale_journal_entry
from reports.views import sale_report_queryset
from sales.models import Customer, Sale
from sales.services import SaleService
from sales.sale_completion_approval import (
    QUEUE_REASON,
    UNEDITED_RETURN_MESSAGE,
    WAITING_MESSAGE,
    cancel_queued_sale,
    complete_queued_sale,
    notify_cashier_sale_approved,
    notify_cashier_sale_rejected,
    payload_requests_customer_sms,
    payment_payload_from_inputs,
    pending_sale_complete_change,
    queue_sale_complete,
    restore_queued_sale_for_approval,
    return_queued_sale_for_correction,
    sale_completion_should_wait,
    sale_needs_salesperson_action,
    sale_rejection_reason,
    sale_was_returned_from_completed,
    user_can_complete_sales,
)
from utils.tests.api_test_base import ManagerAPITestCase, SalesAPITestCase


class ResubmittedPaymentTests(TestCase):
    def test_unpaid_holding_does_not_reinflate_old_payload_amount(self):
        cashier = User.objects.create_user('partial_till', password='x')
        sale = Sale.objects.create(
            sale_number='S-PARTIAL-RESUB',
            status='holding',
            cashier=cashier,
            subtotal=Decimal('300'),
            total=Decimal('300'),
            payment_method='cash',
            amount_paid=Decimal('0'),
        )
        change = PendingChange.objects.create(
            action_type=ACTION_SALE_COMPLETE,
            entity_type='sales.Sale',
            entity_id=str(sale.pk),
            reason=QUEUE_REASON,
            status=PendingChange.STATUS_REJECTED,
            made_by=cashier,
            original_values={'status': 'pending_approval', 'total': '200'},
            apply_payload={'amount_paid': '50', 'allow_partial': True},
        )
        restore_queued_sale_for_approval(sale, change)
        change.refresh_from_db()
        # Holding amount_paid is authoritative — never reinflate unpaid from old payload.
        self.assertEqual(change.apply_payload['amount_paid'], '0')
        self.assertTrue(change.apply_payload['allow_partial'])

    def test_partial_payment_on_holding_is_kept_on_resubmit(self):
        cashier = User.objects.create_user('paid_partial_till', password='x')
        sale = Sale.objects.create(
            sale_number='S-PAID-PARTIAL-RESUB',
            status='holding',
            cashier=cashier,
            subtotal=Decimal('300'),
            total=Decimal('300'),
            payment_method='cash',
            amount_paid=Decimal('40'),
        )
        change = PendingChange.objects.create(
            action_type=ACTION_SALE_COMPLETE,
            entity_type='sales.Sale',
            entity_id=str(sale.pk),
            reason=QUEUE_REASON,
            status=PendingChange.STATUS_REJECTED,
            made_by=cashier,
            original_values={'status': 'pending_approval', 'total': '300'},
            apply_payload={'amount_paid': '300', 'allow_partial': True},
        )
        restore_queued_sale_for_approval(sale, change)
        change.refresh_from_db()
        self.assertEqual(change.apply_payload['amount_paid'], '40')
        self.assertTrue(change.apply_payload['allow_partial'])


class SaleCompletionHelperTests(TestCase):
    def test_user_without_profile_completes_immediately(self):
        user = User.objects.create_user('bare_till', password='x')
        self.assertTrue(user_can_complete_sales(user))
        self.assertFalse(sale_completion_should_wait(user))

    def test_superuser_completes_immediately(self):
        user = User.objects.create_superuser('sa', email='sa@t.com', password='x')
        self.assertTrue(user_can_complete_sales(user))

    def test_legacy_manager_completes_immediately(self):
        user = User.objects.create_user('legacy_mgr', password='x')
        UserProfile.objects.create(user=user, role='manager')
        self.assertTrue(user_can_complete_sales(user))

    def test_legacy_cashier_must_wait(self):
        user = User.objects.create_user('legacy_cash', password='x')
        UserProfile.objects.create(user=user, role='cashier')
        self.assertFalse(user_can_complete_sales(user))
        self.assertTrue(sale_completion_should_wait(user))

    def test_payment_payload_serializes_decimals(self):
        payload = payment_payload_from_inputs(
            payment_method='mpesa',
            amount_paid=Decimal('50.00'),
            allow_partial=True,
            wallet_amount=Decimal('10'),
            payment_reference='QHX1',
        )
        self.assertEqual(payload['amount_paid'], '50.00')
        self.assertEqual(payload['wallet_amount'], '10')
        self.assertTrue(payload['allow_partial'])
        self.assertEqual(payload['payment_reference'], 'QHX1')

    def test_checker_module_is_sales(self):
        self.assertEqual(CHECKER_MODULE_BY_ACTION[ACTION_SALE_COMPLETE], 'sales')

    def test_posted_correction_detection_and_sms_opt_in_flag(self):
        sale = Sale.objects.create(
            sale_number='S-CORR-SMS',
            status='pending_approval',
            subtotal=Decimal('100'),
            total=Decimal('100'),
            payment_method='cash',
            amount_paid=Decimal('100'),
        )
        self.assertFalse(sale_was_returned_from_completed(sale))
        self.assertFalse(payload_requests_customer_sms(None))
        self.assertFalse(payload_requests_customer_sms({}))
        self.assertTrue(payload_requests_customer_sms({'notify_customer': True}))
        self.assertTrue(payload_requests_customer_sms({'send_customer_sms': 'yes'}))
        self.assertFalse(payload_requests_customer_sms({'notify_customer': '0'}))

        PendingChange.objects.create(
            action_type=ACTION_SALE_COMPLETE,
            entity_type='sales.Sale',
            entity_id=str(sale.pk),
            entity_repr=sale.sale_number,
            reason='qty fix',
            status=PendingChange.STATUS_REJECTED,
            original_values={
                'status': 'completed',
                'returned_from_status': 'completed',
            },
        )
        self.assertTrue(sale_was_returned_from_completed(sale))

        only_pending_reject = Sale.objects.create(
            sale_number='S-FIRST-SMS',
            status='holding',
            subtotal=Decimal('20'),
            total=Decimal('20'),
            payment_method='cash',
            amount_paid=Decimal('20'),
        )
        PendingChange.objects.create(
            action_type=ACTION_SALE_COMPLETE,
            entity_type='sales.Sale',
            entity_id=str(only_pending_reject.pk),
            entity_repr=only_pending_reject.sale_number,
            reason='typo',
            status=PendingChange.STATUS_REJECTED,
            original_values={
                'status': 'pending_approval',
                'returned_from_status': 'pending_approval',
            },
        )
        self.assertFalse(sale_was_returned_from_completed(only_pending_reject))

    def test_apply_payment_skips_sms_after_posted_correction_unless_opt_in(self):
        cashier = User.objects.create_user('sms_corr_till', password='x')
        customer = Customer.objects.create(
            name='SMS Corr', phone='0700111222', is_active=True,
        )
        sale = Sale.objects.create(
            sale_number='S-SMS-OPT',
            status='completed',
            cashier=cashier,
            customer=customer,
            subtotal=Decimal('40'),
            total=Decimal('40'),
            payment_method='cash',
            amount_paid=Decimal('40'),
        )
        PendingChange.objects.create(
            action_type=ACTION_SALE_COMPLETE,
            entity_type='sales.Sale',
            entity_id=str(sale.pk),
            entity_repr=sale.sale_number,
            reason='qty fix',
            status=PendingChange.STATUS_REJECTED,
            original_values={
                'status': 'completed',
                'returned_from_status': 'completed',
            },
        )
        payment = {
            'wallet_amount_used': Decimal('0'),
            'wallet_credit_added': Decimal('0'),
            'change': Decimal('0'),
            'pending_debt': Decimal('0'),
            'amount_paid_recorded': Decimal('40'),
        }
        service = SaleService()
        with patch(
            'messaging.customer_notify.notify_customer_sale_completed'
        ) as notify:
            service._apply_sale_payment(customer, sale, cashier, payment)
            notify.assert_not_called()

            service._apply_sale_payment(
                customer, sale, cashier, payment, notify_customer=True,
            )
            notify.assert_called_once()

    def test_cancel_queued_sale_ignores_completed(self):
        sale = Sale.objects.create(
            sale_number='S-DONE',
            status='completed',
            subtotal=Decimal('10'),
            total=Decimal('10'),
            payment_method='cash',
            amount_paid=Decimal('10'),
        )
        self.assertEqual(cancel_queued_sale(sale).status, 'completed')
        pending = Sale.objects.create(
            sale_number='S-CAN',
            status='pending_approval',
            subtotal=Decimal('10'),
            total=Decimal('10'),
            payment_method='cash',
            amount_paid=Decimal('10'),
        )
        self.assertEqual(cancel_queued_sale(pending).status, 'cancelled')

    def test_return_queued_sale_puts_pending_back_on_holding(self):
        sale = Sale.objects.create(
            sale_number='S-RET',
            status='pending_approval',
            subtotal=Decimal('10'),
            total=Decimal('10'),
            payment_method='cash',
            amount_paid=Decimal('10'),
        )
        self.assertEqual(return_queued_sale_for_correction(sale).status, 'holding')
        sale.status = 'completed'
        sale.save(update_fields=['status'])
        self.assertEqual(return_queued_sale_for_correction(sale).status, 'completed')
        self.assertEqual(restore_queued_sale_for_approval(sale).status, 'completed')
        sale.status = 'holding'
        sale.save(update_fields=['status'])
        restored = restore_queued_sale_for_approval(sale)
        self.assertEqual(restored.status, 'pending_approval')
        change = PendingChange.objects.create(
            action_type=ACTION_SALE_COMPLETE,
            entity_type='sales.Sale',
            entity_id=str(sale.pk),
            entity_repr=sale.sale_number,
            reason=QUEUE_REASON,
            status=PendingChange.STATUS_PENDING,
            apply_payload={'allow_partial': True, 'use_wallet': True, 'wallet_amount': '2'},
        )
        sale.status = 'holding'
        sale.payment_method = 'mpesa'
        sale.amount_paid = Decimal('5.00')
        sale.payment_reference = 'R1'
        sale.save(update_fields=['status', 'payment_method', 'amount_paid', 'payment_reference'])
        restored = restore_queued_sale_for_approval(sale, change)
        self.assertEqual(restored.status, 'pending_approval')
        change.refresh_from_db()
        self.assertEqual(change.apply_payload['payment_method'], 'mpesa')
        self.assertEqual(change.apply_payload['amount_paid'], '5.00')
        self.assertTrue(change.apply_payload['allow_partial'])
        self.assertEqual(change.apply_payload['payment_reference'], 'R1')

    def test_cashier_push_errors_are_swallowed(self):
        from unittest.mock import patch

        cashier = User.objects.create_user('push_till', password='x')
        sale = Sale.objects.create(
            sale_number='S-PUSH',
            status='holding',
            subtotal=Decimal('10'),
            total=Decimal('10'),
            payment_method='cash',
            amount_paid=Decimal('10'),
            cashier=cashier,
        )
        with patch('agents.push.get_push_notifier', side_effect=RuntimeError('push')):
            notify_cashier_sale_approved(sale, cashier)
            notify_cashier_sale_rejected(sale, cashier, 'Wrong till')

    def test_none_user_completes_immediately(self):
        self.assertTrue(user_can_complete_sales(None))

    def test_complete_empty_sale_rejected(self):
        user = User.objects.create_user('empty_till', password='x')
        sale = Sale.objects.create(
            sale_number='S-EMPTY',
            status='awaiting_payment',
            subtotal=Decimal('10'),
            total=Decimal('10'),
            payment_method='cash',
            amount_paid=Decimal('10'),
        )
        with self.assertRaises(ValidationError):
            complete_queued_sale(sale, user)

    def test_apply_sale_complete_requires_checker(self):
        sale = Sale.objects.create(
            sale_number='S-NO-CHECK',
            status='pending_approval',
            subtotal=Decimal('10'),
            total=Decimal('10'),
            payment_method='cash',
            amount_paid=Decimal('10'),
        )
        change = PendingChange.objects.create(
            action_type=ACTION_SALE_COMPLETE,
            entity_type='sales.Sale',
            entity_id=str(sale.pk),
            entity_repr=sale.sale_number,
            reason=QUEUE_REASON,
            status=PendingChange.STATUS_PENDING,
        )
        with self.assertRaises(ValidationError):
            apply_pending_change(change)
        sale = Sale.objects.create(
            sale_number='S-HOLD',
            status='awaiting_payment',
            subtotal=Decimal('10'),
            total=Decimal('10'),
            payment_method='cash',
            amount_paid=Decimal('0'),
        )
        with self.assertRaises(ValidationError):
            complete_queued_sale(sale, User.objects.create_user('x', password='x'))

    def test_rejected_holding_needs_salesperson_action(self):
        holding = Sale.objects.create(
            sale_number='S-HOLD-CART',
            status='holding',
            subtotal=Decimal('10'),
            total=Decimal('10'),
            payment_method='cash',
            amount_paid=Decimal('0'),
        )
        self.assertFalse(sale_needs_salesperson_action(holding))
        self.assertEqual(sale_rejection_reason(holding), '')

        returned = Sale.objects.create(
            sale_number='S-HOLD-RETURN',
            status='holding',
            subtotal=Decimal('10'),
            total=Decimal('10'),
            payment_method='cash',
            amount_paid=Decimal('0'),
        )
        PendingChange.objects.create(
            action_type=ACTION_SALE_COMPLETE,
            entity_type='sales.Sale',
            entity_id=str(returned.pk),
            entity_repr=returned.sale_number,
            reason=QUEUE_REASON,
            status=PendingChange.STATUS_REJECTED,
            rejection_reason='Wrong prices',
        )
        self.assertTrue(sale_needs_salesperson_action(returned))
        self.assertEqual(sale_rejection_reason(returned), 'Wrong prices')

    def test_ensure_openable_heals_stuck_pending_after_reject(self):
        from django.core.exceptions import ValidationError as DjangoValidationError

        from sales.sale_completion_approval import ensure_sale_openable_for_pos_correction

        stuck = Sale.objects.create(
            sale_number='S-STUCK-PEND',
            status='pending_approval',
            subtotal=Decimal('10'),
            total=Decimal('10'),
            payment_method='cash',
            amount_paid=Decimal('0'),
        )
        PendingChange.objects.create(
            action_type=ACTION_SALE_COMPLETE,
            entity_type='sales.Sale',
            entity_id=str(stuck.pk),
            entity_repr=stuck.sale_number,
            reason=QUEUE_REASON,
            status=PendingChange.STATUS_REJECTED,
            rejection_reason='Correct amounts',
        )
        healed = ensure_sale_openable_for_pos_correction(stuck)
        healed.refresh_from_db()
        self.assertEqual(healed.status, 'holding')
        self.assertTrue(sale_needs_salesperson_action(healed))

        live = Sale.objects.create(
            sale_number='S-LIVE-PEND',
            status='pending_approval',
            subtotal=Decimal('10'),
            total=Decimal('10'),
            payment_method='cash',
            amount_paid=Decimal('0'),
        )
        PendingChange.objects.create(
            action_type=ACTION_SALE_COMPLETE,
            entity_type='sales.Sale',
            entity_id=str(live.pk),
            entity_repr=live.sale_number,
            reason=QUEUE_REASON,
            status=PendingChange.STATUS_PENDING,
        )
        with self.assertRaises(DjangoValidationError):
            ensure_sale_openable_for_pos_correction(live)


class SaleCompletionApprovalAPITests(SalesAPITestCase):
    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cls.manager_user = User.objects.create_user('sale_appr_mgr', password='x')
        UserProfile.objects.create(
            user=cls.manager_user,
            role='manager',
            custom_role=Role.objects.get(name=ROLE_MANAGER),
            is_active=True,
        )
        cls.admin = User.objects.create_superuser(
            'sale_appr_admin', email='saa@test.com', password='x'
        )
        UserProfile.objects.create(
            user=cls.admin,
            role='super_admin',
            custom_role=Role.objects.get(name=ROLE_SUPER_ADMIN),
            is_active=True,
        )
        cls.category = Category.objects.create(name='Till Cat', is_active=True)
        cls.product = Product.objects.create(
            name='Till Item',
            sku='TILL-1',
            category=cls.category,
            price=Decimal('100.00'),
            cost=Decimal('40.00'),
            stock_quantity=20,
            track_stock=True,
            is_active=True,
        )

    def setUp(self):
        super().setUp()
        self.notifier = FakePushNotifier()
        set_push_notifier(self.notifier)
        self.tenant, self.branch, _ = ManagerAPITestCase.create_tenant_with_branches(
            self.sales_user
        )
        self.set_session_branch(self.tenant, self.branch)
        self.product.refresh_from_db()

    def tearDown(self):
        set_push_notifier(FakePushNotifier())
        super().tearDown()

    def set_session_branch(self, tenant, branch):
        session = self.client.session
        session['current_tenant_id'] = tenant.id
        session['current_branch_id'] = branch.id
        session.save()

    def _manager_client(self):
        client = self.client.__class__()
        token = RefreshToken.for_user(self.manager_user)
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')
        session = client.session
        session['current_tenant_id'] = self.tenant.id
        session['current_branch_id'] = self.branch.id
        session.save()
        return client

    def _admin_client(self):
        client = self.client.__class__()
        token = RefreshToken.for_user(self.admin)
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')
        session = client.session
        session['current_tenant_id'] = self.tenant.id
        session['current_branch_id'] = self.branch.id
        session.save()
        return client

    def _sale_payload(self, quantity=1, amount=None):
        qty = Decimal(str(quantity))
        total = qty * Decimal('100.00')
        return {
            'items': [{'product_id': self.product.id, 'quantity': str(qty)}],
            'payment_method': 'cash',
            'amount_paid': str(amount if amount is not None else total),
            'sale_type': 'pos',
            'client_channel': 'web',
        }

    def test_manager_queue_shows_items_and_money_before_approval(self):
        created = self.client.post(
            '/api/sales/', self._sale_payload(quantity=2), format='json',
        )
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        listed = self._manager_client().get('/api/sales/', {'status': 'pending_approval'})
        self.assertEqual(listed.status_code, status.HTTP_200_OK)
        rows = listed.data.get('results', listed.data)
        row = next(r for r in rows if r['id'] == created.data['id'])
        sections = {s['title']: s for s in row['approval_details']['sections']}
        line = sections['Items']['lines'][0]
        self.assertEqual(line['name'], 'Till Item')
        self.assertEqual(line['quantity'], '2')
        self.assertEqual(Decimal(line['unit_price']), Decimal('100.00'))
        self.assertEqual(Decimal(line['subtotal']), Decimal('200.00'))
        money = {f['label']: f['value'] for f in sections['Money']['facts']}
        self.assertEqual(Decimal(money['Total']), Decimal('200.00'))
        self.assertEqual(Decimal(money['Amount paid']), Decimal('200.00'))
        self.assertNotIn('Balance left as debt', money)
        self.assertEqual(money['Payment method'], 'Cash')
        sale_facts = {f['label']: f['value'] for f in sections['Sale']['facts']}
        self.assertEqual(sale_facts['Sold by'], self.sales_user.username)

    def test_approval_reduces_stock_even_when_stock_validation_off(self):
        from settings.settings_service import SettingsService
        from django.core.cache import cache

        cache.clear()
        self.addCleanup(cache.clear)
        SettingsService.set('sales', 'validate_stock_before_sale', False)
        created = self.client.post('/api/sales/', self._sale_payload(quantity=3), format='json')
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 20)
        approve = self._manager_client().post(
            f"/api/sales/{created.data['id']}/complete/", {}, format='json',
        )
        self.assertEqual(approve.status_code, status.HTTP_200_OK, approve.data)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 17)

    def test_completed_sales_have_no_approval_details(self):
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        self._manager_client().post(f"/api/sales/{created.data['id']}/complete/", {}, format='json')
        detail = self._manager_client().get(f"/api/sales/{created.data['id']}/")
        self.assertIsNone(detail.data['approval_details'])

    def test_returned_holding_exposes_approval_details_and_customer_phone(self):
        from sales.models import Customer

        customer = Customer.objects.create(
            name='Corr Phone', phone='0700999888', is_active=True,
        )
        payload = self._sale_payload()
        payload['customer_id'] = customer.id
        created = self.client.post('/api/sales/', payload, format='json')
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        sale_id = created.data['id']
        self._manager_client().post(f'/api/sales/{sale_id}/complete/', {}, format='json')
        admin = self._admin_client()
        returned = admin.post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Fix qty'},
            format='json',
        )
        self.assertEqual(returned.status_code, status.HTTP_200_OK, returned.data)
        detail = self.client.get(f'/api/sales/{sale_id}/')
        self.assertEqual(detail.status_code, status.HTTP_200_OK, detail.data)
        self.assertEqual(detail.data['status'], 'holding')
        self.assertTrue(detail.data['needs_salesperson_action'])
        self.assertEqual(detail.data['customer_phone'], '0700999888')
        self.assertIsNotNone(detail.data['approval_details'])
        sections = {s['title']: s for s in detail.data['approval_details']['sections']}
        self.assertIn('Items', sections)
        self.assertIn('Money', sections)

    def test_returned_holding_sync_preserves_amount_paid(self):
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale_id = created.data['id']
        self._manager_client().post(f'/api/sales/{sale_id}/complete/', {}, format='json')
        admin = self._admin_client()
        admin.post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Keep tender'},
            format='json',
        )
        edited = self.client.post(
            '/api/sales/holding/',
            {
                'holding_id': sale_id,
                'items': [
                    {
                        'product_id': self.product.id,
                        'quantity': '1',
                        'unit_price': '100.00',
                    }
                ],
                'payment_method': 'mpesa',
                'payment_reference': 'QHXKEEP01',
                'amount_paid': '75.00',
                'client_channel': 'web',
            },
            format='json',
        )
        self.assertEqual(edited.status_code, status.HTTP_200_OK, edited.data)
        self.assertEqual(Decimal(edited.data['amount_paid']), Decimal('75.00'))
        self.assertEqual(edited.data['payment_method'], 'mpesa')
        self.assertEqual(edited.data['payment_reference'], 'QHXKEEP01')
        sale = Sale.objects.get(pk=sale_id)
        self.assertEqual(sale.amount_paid, Decimal('75.00'))
        self.assertEqual(sale.payment_method, 'mpesa')

    def test_returned_holding_sync_keeps_inactive_customer(self):
        from sales.models import Customer

        customer = Customer.objects.create(
            name='Hope Tent', phone='0700123456', is_active=True,
        )
        payload = self._sale_payload()
        payload['customer_id'] = customer.id
        created = self.client.post('/api/sales/', payload, format='json')
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        sale_id = created.data['id']
        self._manager_client().post(f'/api/sales/{sale_id}/complete/', {}, format='json')
        admin = self._admin_client()
        admin.post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Wrong price'},
            format='json',
        )
        customer.is_active = False
        customer.save(update_fields=['is_active'])

        edited = self.client.post(
            '/api/sales/holding/',
            {
                'holding_id': sale_id,
                'customer_id': customer.id,
                'items': [
                    {
                        'product_id': self.product.id,
                        'quantity': '1',
                        'unit_price': '100.00',
                    }
                ],
                'payment_method': 'mpesa',
                'payment_reference': 'QHXCUST01',
                'amount_paid': '100.00',
                'client_channel': 'web',
            },
            format='json',
        )
        self.assertEqual(edited.status_code, status.HTTP_200_OK, edited.data)
        self.assertEqual(edited.data['customer'], customer.id)
        self.assertEqual(edited.data['customer_name'], 'Hope Tent')

        # Omitting customer_id on a correction sync must not wipe the customer.
        edited_omit = self.client.post(
            '/api/sales/holding/',
            {
                'holding_id': sale_id,
                'items': [
                    {
                        'product_id': self.product.id,
                        'quantity': '1',
                        'unit_price': '110.00',
                    }
                ],
                'payment_method': 'mpesa',
                'amount_paid': '110.00',
                'client_channel': 'web',
            },
            format='json',
        )
        self.assertEqual(edited_omit.status_code, status.HTTP_200_OK, edited_omit.data)
        self.assertEqual(Sale.objects.get(pk=sale_id).customer_id, customer.id)

    def test_salesperson_create_is_pending_stock_unchanged(self):
        from messaging.models import MessageOutbox

        response = self.client.post('/api/sales/', self._sale_payload(), format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data['status'], 'pending_approval')
        self.assertEqual(response.data['message'], WAITING_MESSAGE)
        self.assertIn('pending_change', response.data)
        sale = Sale.objects.get(pk=response.data['id'])
        self.assertEqual(sale.status, 'pending_approval')
        self.assertEqual(sale.amount_paid, Decimal('100.00'))
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 20)
        self.assertFalse(StockMovement.objects.filter(reference=sale.sale_number).exists())
        self.assertFalse(
            Transaction.objects.filter(reference_type='sale', reference_id=sale.id).exists()
        )
        self.assertIsNone(create_sale_journal_entry(sale))
        self.assertFalse(
            Transaction.objects.filter(reference_type='sale', reference_id=sale.id).exists()
        )
        self.assertFalse(sale_report_queryset().filter(pk=sale.pk).exists())
        self.assertTrue(
            PendingChange.objects.filter(
                action_type=ACTION_SALE_COMPLETE,
                entity_id=str(sale.id),
                status=PendingChange.STATUS_PENDING,
            ).exists()
        )
        # Customer receipt SMS waits for manager accept — not on submit.
        self.assertEqual(
            MessageOutbox.objects.filter(
                template_key=MessageOutbox.TEMPLATE_SALE_COMPLETED,
            ).count(),
            0,
        )
        manager_note = DailyNote.objects.get(
            assigned_to=self.manager_user,
            content__contains=f'ref: sale_complete/{sale.id}',
        )
        self.assertEqual(manager_note.board_column, 'todo')
        self.assertIn('Clear and move', manager_note.title)
        self.assertFalse(manager_note.is_done)

    def test_manager_create_completes_and_moves_stock(self):
        client = self._manager_client()
        response = client.post('/api/sales/', self._sale_payload(quantity=2), format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data['status'], 'completed')
        self.assertNotIn('pending_change', response.data)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 18)
        sale = Sale.objects.get(pk=response.data['id'])
        self.assertTrue(StockMovement.objects.filter(reference=sale.sale_number).exists())
        self.assertFalse(
            DailyNote.objects.filter(
                title__startswith='Clear and move:',
                content__contains=f'ref: sale_complete/{sale.id}',
            ).exists()
        )

    def test_salesperson_cannot_post_complete(self):
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale_id = created.data['id']
        response = self.client.post(f'/api/sales/{sale_id}/complete/', {}, format='json')
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        sale = Sale.objects.get(pk=sale_id)
        self.assertEqual(sale.status, 'pending_approval')
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 20)

    def test_manager_approve_completes_stock_and_notifies_cashier(self):
        from datetime import date

        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale_id = created.data['id']
        sale_number = created.data['sale_number']
        leftover = DailyTask.objects.create(
            task_date=date.today(),
            title=f'Sale #{sale_number} was approved',
            description='Collect payment to complete it.',
            author=self.manager_user,
            assigned_to=self.sales_user,
        )
        client = self._manager_client()
        response = client.post(f'/api/sales/{sale_id}/complete/', {}, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['status'], 'completed')
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 19)
        sale = Sale.objects.get(pk=sale_id)
        self.assertEqual(sale.status, 'completed')
        self.assertEqual(sale.amount_paid, Decimal('100.00'))
        self.assertTrue(StockMovement.objects.filter(reference=sale.sale_number).exists())
        change = PendingChange.objects.get(
            action_type=ACTION_SALE_COMPLETE, entity_id=str(sale_id)
        )
        self.assertEqual(change.status, PendingChange.STATUS_APPROVED)
        self.assertTrue(
            DailyNote.objects.filter(
                author=self.sales_user, title__icontains=sale_number
            ).exists()
        )
        self.assertTrue(
            any(
                item['user_id'] == self.sales_user.id
                and 'print the receipt' in item['body'].lower()
                for item in self.notifier.sent
            )
        )
        manager_note = DailyNote.objects.get(
            assigned_to=self.manager_user,
            content__contains=f'ref: sale_complete/{sale_id}',
        )
        self.assertEqual(manager_note.board_column, 'past')
        self.assertTrue(manager_note.is_done)
        leftover.refresh_from_db()
        self.assertTrue(leftover.is_done)
        self.assertFalse(
            DailyTask.objects.filter(
                assigned_to=self.sales_user,
                is_done=False,
                title__icontains=sale_number,
            ).exists()
        )

    def test_partial_debt_is_recorded_on_send_and_posted_on_approve(self):
        from sales.models import Customer

        customer = Customer.objects.create(name='Jane Debt', phone='0700000001')
        payload = self._sale_payload(amount='40.00')
        payload['customer_id'] = customer.id
        payload['allow_partial_payment'] = True
        created = self.client.post('/api/sales/', payload, format='json')
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        sale = Sale.objects.get(pk=created.data['id'])
        self.assertEqual(sale.status, 'pending_approval')
        self.assertEqual(sale.amount_paid, Decimal('40.00'))
        customer.refresh_from_db()
        self.assertEqual(customer.wallet_balance, Decimal('0'))
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 20)

        client = self._manager_client()
        approved = client.post(f'/api/sales/{sale.id}/complete/', {}, format='json')
        self.assertEqual(approved.status_code, status.HTTP_200_OK, approved.data)
        self.assertEqual(approved.data['status'], 'completed')
        sale.refresh_from_db()
        self.assertEqual(sale.amount_paid, Decimal('40.00'))
        customer.refresh_from_db()
        self.assertEqual(customer.wallet_balance, Decimal('-60.00'))
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 19)

    def test_collect_endpoint_is_gone(self):
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale_id = created.data['id']
        response = self.client.post(
            f'/api/sales/{sale_id}/collect/',
            {'payment_method': 'cash', 'amount_paid': '100.00'},
            format='json',
        )
        self.assertIn(
            response.status_code,
            (status.HTTP_404_NOT_FOUND, status.HTTP_405_METHOD_NOT_ALLOWED),
        )

    def test_normal_sale_partial_creates_invoice_on_approve(self):
        from sales.models import Customer, Invoice

        customer = Customer.objects.create(name='Invoice Debt', phone='0700000002')
        payload = self._sale_payload(amount='40.00')
        payload.update({
            'customer_id': customer.id,
            'allow_partial_payment': True,
            'sale_type': 'normal',
            'due_date': '2026-10-31',
        })
        created = self.client.post('/api/sales/', payload, format='json')
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        sale = Sale.objects.get(pk=created.data['id'])
        self.assertEqual(sale.status, 'pending_approval')
        self.assertFalse(Invoice.objects.filter(sale=sale).exists())

        approved = self._manager_client().post(f'/api/sales/{sale.id}/complete/', {}, format='json')
        self.assertEqual(approved.status_code, status.HTTP_200_OK, approved.data)
        invoice = Invoice.objects.get(sale=sale)
        self.assertEqual(invoice.customer_id, customer.id)
        self.assertEqual(invoice.amount_paid, Decimal('40.00'))
        self.assertEqual(invoice.balance, Decimal('60.00'))
        self.assertEqual(str(invoice.due_date), '2026-10-31')

    def test_wallet_amount_is_locked_when_sent(self):
        from sales.models import Customer

        customer = Customer.objects.create(
            name='Wallet Lock', phone='0700000003', wallet_balance=Decimal('100.00'),
        )
        payload = self._sale_payload(amount='0')
        payload.update({
            'customer_id': customer.id,
            'use_wallet': True,
            'allow_partial_payment': True,
        })
        created = self.client.post('/api/sales/', payload, format='json')
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        change = pending_sale_complete_change(Sale.objects.get(pk=created.data['id']))
        self.assertEqual(Decimal(change.apply_payload['wallet_amount_locked']), Decimal('100.00'))

        Customer.objects.filter(pk=customer.pk).update(wallet_balance=Decimal('30.00'))
        blocked = self._manager_client().post(
            f'/api/sales/{created.data["id"]}/complete/', {}, format='json',
        )
        self.assertEqual(blocked.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('Return the sale to the salesperson', blocked.data['error'])
        customer.refresh_from_db()
        self.assertEqual(customer.wallet_balance, Decimal('30.00'))
        self.assertEqual(Sale.objects.get(pk=created.data['id']).status, 'pending_approval')

    def test_wallet_lock_uses_sent_amount_not_new_balance(self):
        from sales.models import Customer

        customer = Customer.objects.create(
            name='Wallet Grow', phone='0700000004', wallet_balance=Decimal('30.00'),
        )
        payload = self._sale_payload(amount='0')
        payload.update({
            'customer_id': customer.id,
            'use_wallet': True,
            'allow_partial_payment': True,
        })
        created = self.client.post('/api/sales/', payload, format='json')
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        Customer.objects.filter(pk=customer.pk).update(wallet_balance=Decimal('500.00'))

        approved = self._manager_client().post(
            f'/api/sales/{created.data["id"]}/complete/', {}, format='json',
        )
        self.assertEqual(approved.status_code, status.HTTP_200_OK, approved.data)
        customer.refresh_from_db()
        # 30 from wallet as sent, 70 becomes debt: 500 - 30 - 70.
        self.assertEqual(customer.wallet_balance, Decimal('400.00'))

    def test_manager_reject_returns_sale_with_sticky_note(self):
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale_id = created.data['id']
        client = self._manager_client()
        response = client.post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Wrong prices'},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        sale = Sale.objects.get(pk=sale_id)
        self.assertEqual(sale.status, 'holding')
        self.assertEqual(sale.amount_paid, Decimal('100.00'))
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 20)
        self.assertFalse(StockMovement.objects.filter(reference=sale.sale_number).exists())
        self.assertFalse(
            Transaction.objects.filter(reference_type='sale', reference_id=sale.id).exists()
        )
        self.assertFalse(sale_report_queryset().filter(pk=sale.pk).exists())
        change = PendingChange.objects.get(
            action_type=ACTION_SALE_COMPLETE, entity_id=str(sale_id)
        )
        self.assertEqual(change.status, PendingChange.STATUS_REJECTED)
        manager_note = DailyNote.objects.get(
            assigned_to=self.manager_user,
            content__contains=f'ref: sale_complete/{sale_id}',
        )
        self.assertEqual(manager_note.board_column, 'past')
        self.assertTrue(manager_note.is_done)
        sticky = DailyNote.objects.get(
            assigned_to=self.sales_user,
            is_sticky=True,
            content__contains='Wrong prices',
        )
        self.assertIn(sale.sale_number, sticky.content)
        self.assertIn(f'sale_id: {sale_id}', sticky.content)
        self.assertIn(f'id: {change.id}', sticky.content)

        opened = self.client.get(f'/api/sales/{sale_id}/')
        self.assertEqual(opened.status_code, status.HTTP_200_OK)
        self.assertEqual(opened.data['status'], 'holding')
        self.assertTrue(opened.data['needs_salesperson_action'])
        self.assertEqual(len(opened.data['items']), 1)
        self.assertEqual(opened.data['items'][0]['product_id'], self.product.id)
        self.assertEqual(opened.data['items'][0]['quantity'], 1)

        correction = self.client.post(f'/api/sales/{sale_id}/open-for-correction/')
        self.assertEqual(correction.status_code, status.HTTP_200_OK, correction.data)
        self.assertEqual(correction.data['status'], 'holding')
        self.assertTrue(correction.data['needs_salesperson_action'])

        # Stuck reject: approval rejected but sale left on pending_approval.
        Sale.objects.filter(pk=sale_id).update(status='pending_approval')
        healed = self.client.post(f'/api/sales/{sale_id}/open-for-correction/')
        self.assertEqual(healed.status_code, status.HTTP_200_OK, healed.data)
        self.assertEqual(healed.data['status'], 'holding')
        self.assertEqual(Sale.objects.get(pk=sale_id).status, 'holding')

        ordinary_hold = Sale.objects.create(
            sale_number='S-CART-HOLD',
            status='holding',
            cashier=self.sales_user,
            subtotal=Decimal('10'),
            total=Decimal('10'),
            payment_method='cash',
            amount_paid=Decimal('0'),
        )
        awaiting = self.client.get('/api/sales/?status=pending_approval')
        awaiting_rows = awaiting.data.get('results', awaiting.data)
        awaiting_by_id = {row['id']: row for row in awaiting_rows}
        self.assertIn(sale_id, awaiting_by_id)
        self.assertNotIn(ordinary_hold.id, awaiting_by_id)
        returned = awaiting_by_id[sale_id]
        self.assertTrue(returned['needs_salesperson_action'])
        self.assertEqual(returned['rejection_reason'], 'Wrong prices')
        self.assertEqual(returned['status'], 'holding')

        manager_awaiting = self._manager_client().get('/api/sales/?status=pending_approval')
        manager_ids = [row['id'] for row in manager_awaiting.data.get('results', manager_awaiting.data)]
        self.assertIn(sale_id, manager_ids)
        self.assertNotIn(ordinary_hold.id, manager_ids)

        unchanged = self.client.post(
            f'/api/approvals/pending-changes/{change.id}/resubmit/',
            {},
            format='json',
        )
        self.assertEqual(unchanged.status_code, status.HTTP_400_BAD_REQUEST)

        edited = self.client.post(
            '/api/sales/holding/',
            {
                'holding_id': sale_id,
                'items': [
                    {
                        'product_id': self.product.id,
                        'quantity': '2',
                        'unit_price': '100.00',
                    }
                ],
                'client_channel': 'web',
            },
            format='json',
        )
        self.assertEqual(edited.status_code, status.HTTP_200_OK, edited.data)

        resubmit = self.client.post(
            f'/api/approvals/pending-changes/{change.id}/resubmit/',
            {},
            format='json',
        )
        self.assertEqual(resubmit.status_code, status.HTTP_200_OK, resubmit.data)
        sale.refresh_from_db()
        change.refresh_from_db()
        self.assertEqual(sale.status, 'pending_approval')
        self.assertEqual(change.status, PendingChange.STATUS_PENDING)
        sticky.refresh_from_db()
        self.assertTrue(sticky.is_done)

    def _queue_card(self, sale_id):
        return DailyNote.objects.get(
            assigned_to=self.manager_user,
            content__contains=f'ref: sale_complete/{sale_id}/',
        )

    def test_approving_from_approvals_page_clears_daily_notes(self):
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale_id = created.data['id']
        self.assertEqual(self._queue_card(sale_id).board_column, 'todo')
        change = pending_sale_complete_change(Sale.objects.get(pk=sale_id))
        approve = self._admin_client().post(
            f'/api/approvals/pending-changes/{change.id}/approve/', {}, format='json',
        )
        self.assertEqual(approve.status_code, status.HTTP_200_OK, approve.data)
        self.assertEqual(self._queue_card(sale_id).board_column, 'past')
        approved_note = DailyNote.objects.get(
            author=self.sales_user, title__contains='was approved',
        )
        self.assertEqual(approved_note.board_column, 'past')
        manager_board = self._manager_client().get('/api/daily-notes/notes/', {'status': 'open'})
        open_ids = [n['id'] for n in manager_board.data.get('results', manager_board.data)]
        self.assertNotIn(self._queue_card(sale_id).id, open_ids)

    def test_return_fix_resubmit_approve_clears_every_card(self):
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale_id = created.data['id']
        self._manager_client().post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Wrong quantity'},
            format='json',
        )
        self.assertEqual(self._queue_card(sale_id).board_column, 'past')
        fingerprint = f'ref: reject/sale/{sale_id}/'
        self.assertTrue(
            DailyNote.objects.filter(
                assigned_to=self.sales_user, is_sticky=True, is_done=False,
                content__contains=fingerprint,
            ).exists()
        )
        self.assertTrue(
            DailyTask.objects.filter(
                assigned_to=self.sales_user, is_done=False, description__contains=fingerprint,
            ).exists()
        )

        self.client.post(
            '/api/sales/holding/',
            {
                'holding_id': sale_id,
                'items': [{'product_id': self.product.id, 'quantity': '2', 'unit_price': '100.00'}],
                # Correction sync keeps tender when omitted — send the new total paid.
                'amount_paid': '200.00',
                'payment_method': 'cash',
                'client_channel': 'web',
            },
            format='json',
        )
        change = PendingChange.objects.get(entity_type='sales.Sale', entity_id=str(sale_id))
        self.client.post(
            f'/api/approvals/pending-changes/{change.id}/resubmit/', {}, format='json',
        )
        self.assertFalse(
            DailyNote.objects.filter(content__contains=fingerprint, is_done=False).exists()
        )
        self.assertFalse(
            DailyTask.objects.filter(description__contains=fingerprint, is_done=False).exists()
        )
        self.assertEqual(self._queue_card(sale_id).board_column, 'todo')

        self._manager_client().post(f'/api/sales/{sale_id}/complete/', {}, format='json')
        self.assertEqual(self._queue_card(sale_id).board_column, 'past')
        self.assertFalse(
            DailyNote.objects.filter(assigned_to=self.sales_user, is_done=False).exists()
        )
        self.assertFalse(
            DailyTask.objects.filter(assigned_to=self.sales_user, is_done=False).exists()
        )

    def test_cancelling_queued_sale_clears_manager_card(self):
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale = Sale.objects.get(pk=created.data['id'])
        cancel_queued_sale(sale)
        self.assertEqual(self._queue_card(sale.pk).board_column, 'past')

    def test_cancelling_returned_sale_clears_salesperson_note(self):
        from sales.services import SaleService

        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale_id = created.data['id']
        self._manager_client().post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Customer left'},
            format='json',
        )
        SaleService().cancel_holding_sale(Sale.objects.get(pk=sale_id))
        self.assertFalse(
            DailyNote.objects.filter(
                content__contains=f'ref: reject/sale/{sale_id}/', is_done=False,
            ).exists()
        )

    def test_resubmitted_sale_is_paid_after_approval(self):
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale_id = created.data['id']
        reject = self._manager_client().post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Wrong quantity'},
            format='json',
        )
        self.assertEqual(reject.status_code, status.HTTP_200_OK)
        change = PendingChange.objects.get(
            entity_type='sales.Sale', entity_id=sale_id,
        )
        edited = self.client.post(
            '/api/sales/holding/',
            {
                'holding_id': sale_id,
                'items': [
                    {
                        'product_id': self.product.id,
                        'quantity': '2',
                        'unit_price': '100.00',
                    }
                ],
                'amount_paid': '200.00',
                'payment_method': 'cash',
                'client_channel': 'web',
            },
            format='json',
        )
        self.assertEqual(edited.status_code, status.HTTP_200_OK, edited.data)
        resubmit = self.client.post(
            f'/api/approvals/pending-changes/{change.id}/resubmit/',
            {},
            format='json',
        )
        self.assertEqual(resubmit.status_code, status.HTTP_200_OK, resubmit.data)

        approve = self._manager_client().post(
            f'/api/sales/{sale_id}/complete/', {}, format='json',
        )
        self.assertEqual(approve.status_code, status.HTTP_200_OK, approve.data)
        sale = Sale.objects.get(pk=sale_id)
        self.assertEqual(sale.status, 'completed')
        self.assertEqual(sale.total, Decimal('200.00'))
        self.assertEqual(sale.amount_paid, Decimal('200.00'))

    def test_salesperson_can_checkout_returned_sale_again(self):
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale_id = created.data['id']
        reject = self._manager_client().post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Wrong prices'},
            format='json',
        )
        self.assertEqual(reject.status_code, status.HTTP_200_OK)
        blocked = self.client.post(
            f'/api/sales/{sale_id}/checkout/',
            {
                'payment_method': 'cash',
                'amount_paid': '100.00',
                'allow_partial_payment': False,
            },
            format='json',
        )
        self.assertEqual(blocked.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn(
            'Update this sale',
            str(blocked.data.get('error') or blocked.data),
        )

        confirmed = self.client.post(
            f'/api/sales/{sale_id}/checkout/',
            {
                'payment_method': 'cash',
                'amount_paid': '100.00',
                'allow_partial_payment': False,
                'confirm_unchanged': True,
            },
            format='json',
        )
        self.assertIn(confirmed.status_code, (status.HTTP_200_OK, status.HTTP_201_CREATED), confirmed.data)
        self.assertEqual(confirmed.data['status'], 'pending_approval')

        # Re-open a fresh returned sale for the edit path below.
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale_id = created.data['id']
        self._manager_client().post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Wrong prices'},
            format='json',
        )

        edited = self.client.post(
            '/api/sales/holding/',
            {
                'holding_id': sale_id,
                'items': [
                    {
                        'product_id': self.product.id,
                        'quantity': '2',
                        'unit_price': '100.00',
                    }
                ],
                'client_channel': 'web',
            },
            format='json',
        )
        self.assertEqual(edited.status_code, status.HTTP_200_OK, edited.data)
        response = self.client.post(
            f'/api/sales/{sale_id}/checkout/',
            {
                'payment_method': 'cash',
                'amount_paid': '200.00',
                'allow_partial_payment': False,
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        sale = Sale.objects.get(pk=sale_id)
        self.assertEqual(sale.status, 'pending_approval')
        self.assertEqual(sale.amount_paid, Decimal('200.00'))
        self.assertEqual(sale.items.get().quantity, Decimal('2'))
        sticky = DailyNote.objects.get(
            assigned_to=self.sales_user,
            is_sticky=True,
            content__contains=f'ref: reject/sale/{sale_id}/',
        )
        self.assertTrue(sticky.is_done)

    def test_receipt_is_blocked_while_pending(self):
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale_id = created.data['id']
        response = self.client.get(f'/api/sales/{sale_id}/receipt/')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('manager will approve', response.data['error'].lower())

    def test_pending_sales_are_hidden_from_default_list_and_reports(self):
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale_id = created.data['id']
        listed = self.client.get('/api/sales/')
        ids = [row['id'] for row in listed.data.get('results', listed.data)]
        self.assertNotIn(sale_id, ids)

        awaiting = self.client.get('/api/sales/?status=pending_approval')
        awaiting_ids = [row['id'] for row in awaiting.data.get('results', awaiting.data)]
        self.assertIn(sale_id, awaiting_ids)

        from reports.views import sale_report_queryset

        self.assertFalse(sale_report_queryset().filter(pk=sale_id).exists())

    def test_manager_pending_list_includes_cashier_sales(self):
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale_id = created.data['id']
        client = self._manager_client()
        listed = client.get('/api/sales/?status=pending_approval')
        ids = [row['id'] for row in listed.data.get('results', listed.data)]
        self.assertIn(sale_id, ids)

    def test_staff_without_sales_approve_cannot_check_sale_complete(self):
        staff = User.objects.create_user('staff_no_approve', password='x', is_staff=True)
        UserProfile.objects.create(user=staff, role='cashier', is_active=True)
        self.assertFalse(user_can_check(staff, ACTION_SALE_COMPLETE))
        self.assertTrue(user_can_check(self.manager_user, ACTION_SALE_COMPLETE))

    def test_queue_is_idempotent_and_apply_handler_completes(self):
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale = Sale.objects.get(pk=created.data['id'])
        factory = RequestFactory()
        request = factory.post('/api/sales/')
        request.user = self.sales_user
        first = queue_sale_complete(
            request, sale, payment_payload=payment_payload_from_inputs(
                payment_method='cash', amount_paid=sale.amount_paid
            )
        )
        second = queue_sale_complete(
            request, sale, payment_payload=payment_payload_from_inputs(
                payment_method='cash', amount_paid=sale.amount_paid
            )
        )
        self.assertEqual(first.id, second.id)
        self.assertEqual(QUEUE_REASON, first.reason)
        self.assertEqual(pending_sale_complete_change(sale).id, first.id)
        self.assertEqual(
            DailyNote.objects.filter(content__contains=f'ref: sale_complete/{sale.id}').count(),
            1,
        )

        first.checked_by = self.manager_user
        apply_pending_change(first)
        sale.refresh_from_db()
        self.assertEqual(sale.status, 'completed')
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 19)
        note = DailyNote.objects.get(content__contains=f'ref: sale_complete/{sale.id}')
        self.assertEqual(note.board_column, 'past')

    def test_complete_uses_existing_payment_reference_and_handles_push_errors(self):
        from unittest.mock import patch

        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale = Sale.objects.get(pk=created.data['id'])
        sale.status = 'awaiting_payment'
        sale.payment_reference = 'KEEP-ME'
        sale.save(update_fields=['status', 'payment_reference'])
        with patch(
            'accounting.services.create_sale_journal_entry',
            side_effect=RuntimeError('books down'),
        ), patch(
            'agents.push.get_push_notifier',
            side_effect=RuntimeError('push down'),
        ):
            complete_queued_sale(sale, self.manager_user, {'amount_paid': '100.00'})
        sale.refresh_from_db()
        self.assertEqual(sale.status, 'completed')
        self.assertEqual(sale.payment_reference, 'KEEP-ME')

        with patch(
            'agents.push.get_push_notifier',
            side_effect=RuntimeError('push down'),
        ):
            from sales.sale_completion_approval import notify_cashier_sale_rejected

            notify_cashier_sale_rejected(sale, self.manager_user, 'nope')

    def test_salesperson_holding_checkout_is_pending(self):
        from sales.services import SaleService

        holding = SaleService().save_holding_sale(
            self.sales_user,
            [{'product_id': self.product.id, 'quantity': 1, 'unit_price': '100.00'}],
            branch=self.branch,
        )
        response = self.client.post(
            f'/api/sales/{holding.id}/checkout/',
            {
                'payment_method': 'cash',
                'amount_paid': '100.00',
                'allow_partial_payment': False,
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(response.data['status'], 'pending_approval')
        self.assertEqual(response.data['message'], WAITING_MESSAGE)
        holding.refresh_from_db()
        self.assertEqual(holding.status, 'pending_approval')
        self.assertEqual(holding.amount_paid, Decimal('100.00'))
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 20)

    def test_manager_cannot_return_approved_sale(self):
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale_id = created.data['id']
        manager = self._manager_client()
        approve = manager.post(f'/api/sales/{sale_id}/complete/', {}, format='json')
        self.assertEqual(approve.status_code, status.HTTP_200_OK)
        blocked = manager.post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Send it back'},
            format='json',
        )
        # Managers see every sale, so it is found but no longer returnable.
        self.assertIn(
            blocked.status_code,
            (status.HTTP_400_BAD_REQUEST, status.HTTP_404_NOT_FOUND),
        )
        sale = Sale.objects.get(pk=sale_id)
        self.assertEqual(sale.status, 'completed')

    def test_admin_returns_approved_and_posted_sales_for_correction(self):
        created = self.client.post('/api/sales/', self._sale_payload(), format='json')
        sale_id = created.data['id']
        manager = self._manager_client()
        approve = manager.post(f'/api/sales/{sale_id}/complete/', {}, format='json')
        self.assertEqual(approve.status_code, status.HTTP_200_OK)

        admin = self._admin_client()
        returned = admin.post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Wrong customer'},
            format='json',
        )
        self.assertEqual(returned.status_code, status.HTTP_200_OK, returned.data)
        sale = Sale.objects.get(pk=sale_id)
        self.assertEqual(sale.status, 'holding')
        self.assertTrue(sale_needs_salesperson_action(sale))
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 20)

        edited = self.client.post(
            '/api/sales/holding/',
            {
                'holding_id': sale_id,
                'items': [
                    {
                        'product_id': self.product.id,
                        'quantity': '2',
                        'unit_price': '100.00',
                    }
                ],
                'client_channel': 'web',
            },
            format='json',
        )
        self.assertEqual(edited.status_code, status.HTTP_200_OK, edited.data)
        queued = self.client.post(
            f'/api/sales/{sale_id}/checkout/',
            {
                'payment_method': 'cash',
                'amount_paid': '200.00',
                'allow_partial_payment': False,
            },
            format='json',
        )
        self.assertEqual(queued.status_code, status.HTTP_201_CREATED, queued.data)
        self.assertEqual(queued.data['status'], 'pending_approval')

        # Posted corrections need Admin validation — managers can only approve first-time queues.
        blocked = manager.post(f'/api/sales/{sale_id}/complete/', {}, format='json')
        self.assertEqual(blocked.status_code, status.HTTP_400_BAD_REQUEST)
        approve = admin.post(f'/api/sales/{sale_id}/complete/', {}, format='json')
        self.assertEqual(approve.status_code, status.HTTP_200_OK)
        self.assertEqual(approve.data['status'], 'completed')
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 18)

        posted_return = admin.post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Reverse and fix'},
            format='json',
        )
        self.assertEqual(posted_return.status_code, status.HTTP_200_OK, posted_return.data)
        sale.refresh_from_db()
        self.assertEqual(sale.status, 'holding')
        self.assertTrue(sale_needs_salesperson_action(sale))
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 20)
        self.assertFalse(sale_report_queryset().filter(pk=sale.pk).exists())
        opened = self.client.get(f'/api/sales/{sale_id}/')
        self.assertEqual(opened.status_code, status.HTTP_200_OK)
        self.assertEqual(len(opened.data['items']), 1)
        self.assertEqual(opened.data['items'][0]['product_id'], self.product.id)

        # Salesperson must see the returned completed sale and, after fixing,
        # send it back for approval again (not complete immediately).
        awaiting = self.client.get('/api/sales/?status=pending_approval')
        awaiting_ids = [
            row['id'] for row in awaiting.data.get('results', awaiting.data)
        ]
        self.assertIn(sale_id, awaiting_ids)
        active = self.client.get('/api/sales/active-holding/')
        self.assertEqual(active.status_code, status.HTTP_200_OK, active.data)
        self.assertEqual(active.data.get('holding', {}).get('id'), sale_id)
        self.assertTrue(active.data['holding'].get('needs_salesperson_action'))

        re_edited = self.client.post(
            '/api/sales/holding/',
            {
                'holding_id': sale_id,
                'items': [
                    {
                        'product_id': self.product.id,
                        'quantity': '1',
                        'unit_price': '100.00',
                    }
                ],
                'client_channel': 'web',
            },
            format='json',
        )
        self.assertEqual(re_edited.status_code, status.HTTP_200_OK, re_edited.data)
        requeued = self.client.post(
            f'/api/sales/{sale_id}/checkout/',
            {
                'payment_method': 'cash',
                'amount_paid': '100.00',
                'allow_partial_payment': False,
            },
            format='json',
        )
        self.assertEqual(requeued.status_code, status.HTTP_201_CREATED, requeued.data)
        self.assertEqual(requeued.data['status'], 'pending_approval')
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, 20)

    def test_admin_correction_resyncs_customer_debt_to_new_unpaid(self):
        """Return-for-correction must re-post debt for the edited unpaid total."""
        from sales.models import Customer, CustomerWalletTransaction

        customer = Customer.objects.create(name='Debt Fix', phone='0700999001')
        payload = self._sale_payload(amount='40.00')
        payload['customer_id'] = customer.id
        payload['allow_partial_payment'] = True
        created = self.client.post('/api/sales/', payload, format='json')
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        sale_id = created.data['id']

        manager = self._manager_client()
        approved = manager.post(f'/api/sales/{sale_id}/complete/', {}, format='json')
        self.assertEqual(approved.status_code, status.HTTP_200_OK, approved.data)
        customer.refresh_from_db()
        self.assertEqual(customer.wallet_balance, Decimal('-60.00'))

        admin = self._admin_client()
        returned = admin.post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Wrong qty and discount'},
            format='json',
        )
        self.assertEqual(returned.status_code, status.HTTP_200_OK, returned.data)
        customer.refresh_from_db()
        self.assertEqual(customer.wallet_balance, Decimal('0.00'))
        self.assertFalse(
            CustomerWalletTransaction.objects.filter(sale_id=sale_id, source_type='debt').exists()
        )

        # Corrected cart: 2 × 100 = 200, still paid only 40 → unpaid 160
        edited = self.client.post(
            '/api/sales/holding/',
            {
                'holding_id': sale_id,
                'items': [
                    {
                        'product_id': self.product.id,
                        'quantity': '2',
                        'unit_price': '100.00',
                    }
                ],
                'customer_id': customer.id,
                'client_channel': 'web',
            },
            format='json',
        )
        self.assertEqual(edited.status_code, status.HTTP_200_OK, edited.data)
        queued = self.client.post(
            f'/api/sales/{sale_id}/checkout/',
            {
                'payment_method': 'cash',
                'amount_paid': '40.00',
                'allow_partial_payment': True,
                'customer_id': customer.id,
            },
            format='json',
        )
        self.assertEqual(queued.status_code, status.HTTP_201_CREATED, queued.data)
        blocked = manager.post(f'/api/sales/{sale_id}/complete/', {}, format='json')
        self.assertEqual(blocked.status_code, status.HTTP_400_BAD_REQUEST)
        reapproved = admin.post(f'/api/sales/{sale_id}/complete/', {}, format='json')
        self.assertEqual(reapproved.status_code, status.HTTP_200_OK, reapproved.data)

        sale = Sale.objects.get(pk=sale_id)
        self.assertEqual(sale.status, 'completed')
        self.assertEqual(sale.total, Decimal('200.00'))
        self.assertEqual(sale.amount_paid, Decimal('40.00'))
        customer.refresh_from_db()
        self.assertEqual(customer.wallet_balance, Decimal('-160.00'))
        debt = CustomerWalletTransaction.objects.get(sale=sale, source_type='debt')
        self.assertEqual(debt.amount, Decimal('160.00'))

    def test_admin_clear_payment_on_return_marks_sale_unpaid(self):
        """Erroneous full payment: admin clears tender so holding opens unpaid."""
        from sales.models import Customer, CustomerWalletTransaction
        from sales.sale_completion_approval import stored_correction_fingerprint

        customer = Customer.objects.create(name='False Paid', phone='0700999002')
        payload = self._sale_payload(amount='100.00')
        payload['customer_id'] = customer.id
        created = self.client.post('/api/sales/', payload, format='json')
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        sale_id = created.data['id']

        manager = self._manager_client()
        approved = manager.post(f'/api/sales/{sale_id}/complete/', {}, format='json')
        self.assertEqual(approved.status_code, status.HTTP_200_OK, approved.data)
        sale = Sale.objects.get(pk=sale_id)
        self.assertEqual(sale.amount_paid, Decimal('100.00'))
        self.assertEqual(sale.status, 'completed')

        admin = self._admin_client()
        manager_blocked = manager.post(
            f'/api/sales/{sale_id}/reject-complete/',
            {
                'rejection_reason': 'Was never paid',
                'clear_payment': True,
            },
            format='json',
        )
        self.assertIn(
            manager_blocked.status_code,
            (status.HTTP_400_BAD_REQUEST, status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND),
        )

        returned = admin.post(
            f'/api/sales/{sale_id}/reject-complete/',
            {
                'rejection_reason': 'Was never paid — clear till payment',
                'clear_payment': True,
            },
            format='json',
        )
        self.assertEqual(returned.status_code, status.HTTP_200_OK, returned.data)
        sale.refresh_from_db()
        self.assertEqual(sale.status, 'holding')
        self.assertEqual(sale.amount_paid, Decimal('0'))
        self.assertEqual(sale.change, Decimal('0'))
        self.assertEqual(sale.payment_reference, '')
        fingerprint = stored_correction_fingerprint(sale)
        self.assertIsNotNone(fingerprint)
        self.assertEqual(fingerprint['amount_paid'], '100.00')
        customer.refresh_from_db()
        self.assertEqual(customer.wallet_balance, Decimal('0.00'))

        queued = self.client.post(
            f'/api/sales/{sale_id}/checkout/',
            {
                'payment_method': 'cash',
                'amount_paid': '0',
                'allow_partial_payment': True,
                'customer_id': customer.id,
            },
            format='json',
        )
        self.assertEqual(queued.status_code, status.HTTP_201_CREATED, queued.data)
        self.assertEqual(queued.data['status'], 'pending_approval')

        blocked = manager.post(f'/api/sales/{sale_id}/complete/', {}, format='json')
        self.assertEqual(blocked.status_code, status.HTTP_400_BAD_REQUEST)
        reapproved = admin.post(f'/api/sales/{sale_id}/complete/', {}, format='json')
        self.assertEqual(reapproved.status_code, status.HTTP_200_OK, reapproved.data)

        sale.refresh_from_db()
        self.assertEqual(sale.status, 'completed')
        self.assertEqual(sale.amount_paid, Decimal('0'))
        customer.refresh_from_db()
        self.assertEqual(customer.wallet_balance, Decimal('-100.00'))
        debt = CustomerWalletTransaction.objects.get(sale=sale, source_type='debt')
        self.assertEqual(debt.amount, Decimal('100.00'))

    def test_admin_return_always_clears_tender_even_when_flag_false(self):
        payload = self._sale_payload(amount='100.00')
        created = self.client.post('/api/sales/', payload, format='json')
        sale_id = created.data['id']
        manager = self._manager_client()
        self.assertEqual(
            manager.post(f'/api/sales/{sale_id}/complete/', {}, format='json').status_code,
            status.HTTP_200_OK,
        )
        admin = self._admin_client()
        returned = admin.post(
            f'/api/sales/{sale_id}/reject-complete/',
            {'rejection_reason': 'Wrong qty only', 'clear_payment': False},
            format='json',
        )
        self.assertEqual(returned.status_code, status.HTTP_200_OK, returned.data)
        sale = Sale.objects.get(pk=sale_id)
        self.assertEqual(sale.status, 'holding')
        self.assertEqual(sale.amount_paid, Decimal('0'))
        self.assertEqual(sale.change, Decimal('0'))
        self.assertEqual(sale.payment_reference, '')
