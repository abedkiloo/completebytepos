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
