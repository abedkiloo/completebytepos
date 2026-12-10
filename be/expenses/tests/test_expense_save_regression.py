"""
Regression: shop expense create + employee claims must save.

Covers the Dec 2026 screenshot payloads (web Add Expense + mobile claim).
"""

from __future__ import annotations

from decimal import Decimal

from django.contrib.auth.models import User
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase
from rest_framework_simplejwt.tokens import RefreshToken

from accounts.models import Role, UserProfile
from accounts.role_definitions import (
    ROLE_MANAGER,
    ROLE_SALES,
    ensure_permissions,
    sync_default_roles,
)
from expenses.models import Expense, ExpenseCategory
from settings.models import ModuleFeature, ModuleSettings, StoreSettings


class ExpenseSaveRegressionTests(APITestCase):
    """Integration / corrected / stress / security / module for expense save."""

    @classmethod
    def setUpTestData(cls):
        ensure_permissions()
        sync_default_roles()
        cls.manager = cls._person('save_mgr', ROLE_MANAGER, 'manager')
        cls.sales = cls._person('save_sales', ROLE_SALES, 'cashier')
        cls.cat = ExpenseCategory.objects.create(
            name='Marketing Expense', is_active=True,
        )
        ModuleSettings.objects.update_or_create(
            module_name='expenses',
            defaults={'description': 'expenses', 'is_enabled': True},
        )
        store = StoreSettings.load()
        if store.maker_checker_enabled:
            store.maker_checker_enabled = False
            store.save(update_fields=['maker_checker_enabled'])

    @classmethod
    def _person(cls, username, role_name, legacy):
        user = User.objects.create_user(username, password='pass12345')
        UserProfile.objects.create(
            user=user,
            role=legacy,
            custom_role=Role.objects.get(name=role_name),
            is_active=True,
        )
        return user

    def _auth(self, user):
        token = RefreshToken.for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')

    def _screenshot_expense_payload(self):
        return {
            'category': self.cat.id,
            'amount': '500',
            'description': (
                'Transport from Gikomba to Kiserian too and fro = 300\n'
                'Lurch = 150\n'
                'Airtime and data bundles = 50'
            ),
            'payment_method': 'cash',
            'vendor': '',
            'receipt_number': '',
            'expense_date': timezone.localdate().isoformat(),
            'notes': '',
        }

    def test_corrected_manager_can_save_screenshot_expense(self):
        """Corrected: filled Add Expense form (Marketing / 500 / cash) returns 201."""
        self._auth(self.manager)
        response = self.client.post(
            '/api/expenses/',
            self._screenshot_expense_payload(),
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(response.data['amount'], '500.00')
        self.assertEqual(response.data.get('source'), 'manual')
        saved = Expense.objects.get(id=response.data['id'])
        self.assertEqual(saved.amount, Decimal('500.00'))
        self.assertEqual(saved.category_id, self.cat.id)
        self.assertEqual(saved.created_by_id, self.manager.id)
        self.assertFalse(saved.is_claim)

    def test_corrected_employee_claim_multiline_description_saves(self):
        """Corrected: mobile claim sheet payload saves as pending claim."""
        self._auth(self.sales)
        response = self.client.post(
            '/api/expenses/claims/',
            {
                'amount': '500',
                'description': (
                    'Transport to and from gikomba to kiserian 150*2\n'
                    'Snack and lunch 150\n'
                    'Credit 50'
                ),
                'payment_method': 'cash',
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertTrue(response.data['is_claim'])
        self.assertEqual(response.data['status'], 'pending')
        self.assertEqual(Expense.objects.filter(is_claim=True).count(), 1)

    def test_integration_create_then_list_shows_row(self):
        self._auth(self.manager)
        created = self.client.post(
            '/api/expenses/',
            self._screenshot_expense_payload(),
            format='json',
        )
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        listed = self.client.get('/api/expenses/', {'show_all': 'true'})
        self.assertEqual(listed.status_code, status.HTTP_200_OK)
        ids = [row['id'] for row in listed.data.get('results', listed.data)]
        self.assertIn(created.data['id'], ids)

    def test_module_claims_off_refuses_file(self):
        ModuleFeature.objects.update_or_create(
            module=ModuleSettings.objects.get(module_name='expenses'),
            feature_key='employee_claims',
            defaults={'is_enabled': False, 'feature_name': 'Employee claims'},
        )
        self._auth(self.sales)
        response = self.client.post(
            '/api/expenses/claims/',
            {'amount': '50.00', 'description': 'Fare', 'payment_method': 'cash'},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(Expense.objects.filter(is_claim=True).count(), 0)
        ModuleFeature.objects.filter(feature_key='employee_claims').update(is_enabled=True)

    def test_security_anonymous_cannot_create_or_claim(self):
        self.client.credentials()
        create = self.client.post(
            '/api/expenses/',
            self._screenshot_expense_payload(),
            format='json',
        )
        claim = self.client.post(
            '/api/expenses/claims/',
            {'amount': '50.00', 'description': 'Fare', 'payment_method': 'cash'},
            format='json',
        )
        self.assertIn(create.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))
        self.assertIn(claim.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))
        self.assertEqual(Expense.objects.count(), 0)

    def test_security_sales_without_create_cannot_post_shop_expense(self):
        self._auth(self.sales)
        response = self.client.post(
            '/api/expenses/',
            self._screenshot_expense_payload(),
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(Expense.objects.filter(is_claim=False).count(), 0)

    def test_security_error_body_does_not_leak_other_phone(self):
        self._auth(self.sales)
        response = self.client.post(
            '/api/expenses/claims/',
            {
                'amount': '0',
                'description': '  ',
                'payment_method': 'cash',
                'notes': 'call 0711555019',
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertNotIn('0711555019', str(response.data))

    def test_stress_fifty_claims_all_persist(self):
        self._auth(self.sales)
        for i in range(50):
            response = self.client.post(
                '/api/expenses/claims/',
                {
                    'amount': f'{(i % 9) + 1}.00',
                    'description': f'Stress claim {i} matatu fare',
                    'payment_method': 'cash',
                },
                format='json',
            )
            self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(Expense.objects.filter(is_claim=True, created_by=self.sales).count(), 50)

    def test_custom_role_admin_can_approve_and_reject_pending_admin_expenses(self):
        from accounts.models import Permission, Role, UserProfile

        admin_role, _ = Role.objects.get_or_create(name='Admin')
        exp_approve_perm, _ = Permission.objects.get_or_create(
            module='expenses',
            action='approve',
            defaults={'name': 'Approve expenses'},
        )
        admin_role.permissions.add(exp_approve_perm)
        custom_admin = User.objects.create_user('custom_role_admin_exp', password='x')
        UserProfile.objects.create(
            user=custom_admin,
            role='staff',
            custom_role=admin_role,
            is_active=True,
        )
        cat = ExpenseCategory.objects.create(name='Admin Approval Cat')
        claim_to_approve = Expense.objects.create(
            category=cat,
            amount=Decimal('250.00'),
            description='Matatu fare approved',
            expense_date=timezone.localdate(),
            payment_method='cash',
            status='pending_admin',
            is_claim=True,
            created_by=self.sales,
        )
        claim_to_reject = Expense.objects.create(
            category=cat,
            amount=Decimal('350.00'),
            description='Matatu fare rejected',
            expense_date=timezone.localdate(),
            payment_method='cash',
            status='pending_admin',
            is_claim=True,
            created_by=self.sales,
        )
        non_claim_pending_admin = Expense.objects.create(
            category=cat,
            amount=Decimal('450.00'),
            description='Shop supply pending admin',
            expense_date=timezone.localdate(),
            payment_method='cash',
            status='pending_admin',
            is_claim=False,
            created_by=self.manager,
        )

        self._auth(custom_admin)
        approve_resp = self.client.post(f'/api/expenses/{claim_to_approve.id}/approve/')
        self.assertEqual(approve_resp.status_code, status.HTTP_200_OK, approve_resp.data)
        claim_to_approve.refresh_from_db()
        self.assertEqual(claim_to_approve.status, 'approved')

        reject_resp = self.client.post(
            f'/api/expenses/{claim_to_reject.id}/reject/',
            {'reason': 'Missing receipt'},
            format='json',
        )
        self.assertEqual(reject_resp.status_code, status.HTTP_200_OK, reject_resp.data)
        claim_to_reject.refresh_from_db()
        self.assertEqual(claim_to_reject.status, 'rejected')

        non_claim_resp = self.client.post(f'/api/expenses/{non_claim_pending_admin.id}/approve/')
        self.assertEqual(non_claim_resp.status_code, status.HTTP_200_OK, non_claim_resp.data)
        non_claim_pending_admin.refresh_from_db()
        self.assertEqual(non_claim_pending_admin.status, 'approved')

    def test_trading_profit_excludes_rejected_and_pending_admin_expenses(self):
        from reports.trading_profit import compute_trading_profit

        today = timezone.localdate()
        cat = ExpenseCategory.objects.create(name='Trading Profit Cat')
        Expense.objects.create(
            category=cat,
            amount=Decimal('100.00'),
            description='Approved shop expense',
            expense_date=today,
            payment_method='cash',
            status='approved',
            created_by=self.manager,
        )
        Expense.objects.create(
            category=cat,
            amount=Decimal('500.00'),
            description='Rejected expense must not count',
            expense_date=today,
            payment_method='cash',
            status='rejected',
            created_by=self.manager,
        )
        Expense.objects.create(
            category=cat,
            amount=Decimal('700.00'),
            description='Pending admin expense must not count',
            expense_date=today,
            payment_method='cash',
            status='pending_admin',
            is_claim=True,
            created_by=self.sales,
        )

        report = compute_trading_profit(start=today, end=today)
        self.assertEqual(Decimal(str(report['expenses'])), Decimal('100.00'))
