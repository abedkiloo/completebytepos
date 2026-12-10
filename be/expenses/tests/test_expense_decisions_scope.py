"""
Expense decisions on the Expenses page: decision-date filter and salesperson scope.

Decisions are approved/rejected expenses. "Today" means decided today
(``updated_at``), not the expense date, so an old expense approved today shows.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from decimal import Decimal

from django.contrib.auth.models import User
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase
from rest_framework_simplejwt.tokens import RefreshToken

from accounts.models import Role, UserProfile
from accounts.role_definitions import ROLE_MANAGER, ROLE_SALES, ensure_permissions, sync_default_roles
from expenses.models import Expense, ExpenseCategory
from settings.models import ModuleSettings, StoreSettings

LIST_URL = '/api/expenses/'


class ExpenseDecisionScopeTests(APITestCase):
    """Integration, security, and corrected-behaviour tests for expense decisions."""

    @classmethod
    def setUpTestData(cls):
        ensure_permissions()
        sync_default_roles()
        cls.manager = cls._person('dec_exp_mgr', ROLE_MANAGER, 'manager')
        cls.sales = cls._person('dec_exp_sales', ROLE_SALES, 'cashier')
        cls.other_sales = cls._person('dec_exp_other', ROLE_SALES, 'cashier')
        cls.cat = ExpenseCategory.objects.create(name='Decision Scope Cat', is_active=True)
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

    def _expense(self, *, created_by, status_value, description, decided_on=None):
        expense = Expense.objects.create(
            category=self.cat,
            amount=Decimal('120.00'),
            description=description,
            expense_date=timezone.localdate() - timedelta(days=30),
            payment_method='cash',
            status=status_value,
            is_claim=True,
            created_by=created_by,
        )
        if decided_on is not None:
            # auto_now blocks direct assignment, so backdate with a queryset update.
            aware = timezone.make_aware(datetime.combine(decided_on, datetime.min.time()))
            Expense.objects.filter(pk=expense.pk).update(updated_at=aware)
        return expense

    def _ids(self, response):
        rows = response.data['results'] if isinstance(response.data, dict) else response.data
        return {row['id'] for row in rows}

    def test_decided_today_filter_uses_decision_date_not_expense_date(self):
        """An expense dated last month but decided today appears under decided_from=today."""
        today = timezone.localdate()
        decided_today = self._expense(
            created_by=self.sales,
            status_value='approved',
            description='Old expense decided today',
        )
        decided_long_ago = self._expense(
            created_by=self.sales,
            status_value='approved',
            description='Decided long ago',
            decided_on=today - timedelta(days=10),
        )
        self._auth(self.manager)
        resp = self.client.get(
            LIST_URL,
            {
                'status': 'approved',
                'show_all': 'true',
                'decided_from': today.isoformat(),
                'decided_to': today.isoformat(),
            },
        )
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        ids = self._ids(resp)
        self.assertIn(decided_today.id, ids)
        self.assertNotIn(decided_long_ago.id, ids)

    def test_invalid_decided_date_is_ignored(self):
        """Garbage dates do not crash the list; the filter is simply skipped."""
        expense = self._expense(
            created_by=self.sales,
            status_value='approved',
            description='Any date',
        )
        self._auth(self.manager)
        resp = self.client.get(
            LIST_URL,
            {'status': 'approved', 'show_all': 'true', 'decided_from': 'not-a-date'},
        )
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        self.assertIn(expense.id, self._ids(resp))

    def test_salesperson_decision_list_only_shows_own_expenses(self):
        """Salespeople only see expenses they raised, even when asking for all decisions."""
        mine = self._expense(
            created_by=self.sales,
            status_value='rejected',
            description='My rejected claim',
        )
        theirs = self._expense(
            created_by=self.other_sales,
            status_value='rejected',
            description='Other salesperson claim',
        )
        self._auth(self.sales)
        resp = self.client.get(
            LIST_URL,
            {'status': 'rejected', 'show_all': 'true'},
        )
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        ids = self._ids(resp)
        self.assertIn(mine.id, ids)
        self.assertNotIn(theirs.id, ids)
