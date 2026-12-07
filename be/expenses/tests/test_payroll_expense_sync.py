"""Approved/locked payroll must appear in Expenses without double-counting in P&L."""

from datetime import date
from decimal import Decimal

from django.core.exceptions import ValidationError
from django.utils import timezone
from rest_framework import status

from accounts.role_definitions import ensure_permissions, sync_default_roles
from employees.models import Employee
from expenses.models import Expense, ExpenseCategory
from expenses.payroll_sync import (
    SALARIES_CATEGORY_NAME,
    create_expense_for_locked_payroll,
    ensure_salaries_expense_category,
)
from expenses.services import ExpenseService
from payroll.models import PayrollRun
from payroll.services import approve_and_lock, calculate_run, create_run, submit_run
from payroll.starters import seed_starter_components
from products.models import Category, Product
from reports.trading_profit import compute_trading_profit
from sales.models import Sale, SaleItem
from settings.models import ModuleFeature, ModuleSettings
from utils.tests.api_test_base import SuperAdminAPITestCase


class PayrollExpenseSyncTests(SuperAdminAPITestCase):
    """Unit / integration / corrected / security / stress for payroll → expense."""

    def setUp(self):
        super().setUp()
        ensure_permissions()
        sync_default_roles(created_by=self.admin)
        seed_starter_components()
        self.emp = Employee.objects.create(
            employee_id='EXP-PAY-001',
            first_name='Exp',
            last_name='Pay',
            email='exp.pay@example.com',
            position='Clerk',
            department='admin',
            hire_date=date(2024, 1, 1),
            status='active',
            salary=Decimal('10000.00'),
            created_by=self.admin,
        )
        reports, _ = ModuleSettings.objects.get_or_create(
            module_name='reports',
            defaults={'description': 'reports', 'is_enabled': True},
        )
        reports.is_enabled = True
        reports.save(update_fields=['is_enabled'])
        ModuleFeature.objects.update_or_create(
            module=reports,
            feature_key='trading_profit',
            defaults={'feature_name': 'Trading profit', 'is_enabled': True},
        )
        ModuleFeature.objects.update_or_create(
            module=reports,
            feature_key='payroll_in_trading_profit',
            defaults={
                'feature_name': 'Payroll in trading profit',
                'is_enabled': True,
            },
        )
        payroll, _ = ModuleSettings.objects.get_or_create(
            module_name='payroll',
            defaults={'description': 'payroll', 'is_enabled': True},
        )
        payroll.is_enabled = True
        payroll.save(update_fields=['is_enabled'])

        cat = Category.objects.create(name='ExpPay Cat', is_active=True)
        self.product = Product.objects.create(
            name='ExpPay Item',
            sku='EXP-PAY-1',
            category=cat,
            price=Decimal('200'),
            cost=Decimal('50'),
            stock_quantity=20,
            track_stock=True,
            is_active=True,
        )
        now = timezone.now()
        sale = Sale.objects.create(
            sale_number='S-EXP-PAY',
            status='completed',
            sale_type='pos',
            subtotal=Decimal('200'),
            total=Decimal('200'),
            tax_amount=Decimal('0'),
            payment_method='cash',
            amount_paid=Decimal('200'),
            cashier=self.admin,
            occurred_at=now,
        )
        SaleItem.objects.create(
            sale=sale,
            product=self.product,
            quantity=1,
            unit_price=Decimal('200'),
            unit_cost=Decimal('50'),
            subtotal=Decimal('200'),
        )

    def _lock_run(self, *, year=2026, month=5):
        run = create_run(year=year, month=month, user=self.admin)
        run = calculate_run(run, user=self.admin)
        run = submit_run(run, user=self.admin)
        return approve_and_lock(run, user=self.admin)

    def test_unit_ensure_salaries_category_excluded_from_trading_profit(self):
        category = ensure_salaries_expense_category()
        self.assertEqual(category.name, SALARIES_CATEGORY_NAME)
        self.assertFalse(category.include_in_trading_profit)
        again = ensure_salaries_expense_category()
        self.assertEqual(again.id, category.id)

    def test_corrected_lock_creates_approved_expense_in_register(self):
        run = self._lock_run()
        expense = Expense.objects.get(payroll_run=run)
        self.assertEqual(expense.status, 'approved')
        self.assertEqual(expense.source, Expense.SOURCE_PAYROLL)
        self.assertEqual(expense.amount, run.gross_total)
        self.assertEqual(expense.category.name, SALARIES_CATEGORY_NAME)

        listed = self.client.get('/api/expenses/')
        self.assertEqual(listed.status_code, status.HTTP_200_OK)
        rows = listed.data.get('results', listed.data)
        ids = {row['id'] for row in rows}
        self.assertIn(expense.id, ids)
        match = next(row for row in rows if row['id'] == expense.id)
        self.assertEqual(match['source'], 'payroll')

    def test_corrected_trading_profit_does_not_double_count_payroll(self):
        run = self._lock_run()
        expense = Expense.objects.get(payroll_run=run)
        self.assertEqual(expense.amount, run.gross_total)

        # Wide window: sale (today) + locked payroll period both included.
        summary = compute_trading_profit(start=None, end=None)
        self.assertEqual(Decimal(str(summary['salaries'])), run.gross_total)
        # Payroll expense must not inflate the expenses line.
        self.assertEqual(Decimal(str(summary['expenses'])), Decimal('0'))
        # Net = sales 200 − cogs 50 − salaries 10000
        self.assertEqual(
            Decimal(str(summary['net_profit'])),
            Decimal('200') - Decimal('50') - run.gross_total,
        )

    def test_security_payroll_expense_cannot_be_voided_or_patched(self):
        run = self._lock_run(month=6)
        expense = Expense.objects.get(payroll_run=run)
        service = ExpenseService()
        with self.assertRaises(ValidationError):
            service.void_expense(expense, reason='undo', user=self.admin)

        patch = self.client.patch(
            f'/api/expenses/{expense.id}/',
            {'description': 'tampered'},
            format='json',
        )
        self.assertIn(patch.status_code, (400, 403), patch.data)
        expense.refresh_from_db()
        self.assertIn('Payroll', expense.description)

    def test_idempotent_create_expense_for_locked_payroll(self):
        run = self._lock_run(month=7)
        first = Expense.objects.get(payroll_run=run)
        second = create_expense_for_locked_payroll(run, user=self.admin)
        self.assertEqual(first.id, second.id)
        self.assertEqual(Expense.objects.filter(payroll_run=run).count(), 1)

    def test_stress_many_locked_runs_each_get_one_expense(self):
        """Create several monthly runs; each lock yields exactly one expense."""
        for month in range(1, 7):
            # Unique employee salary months — one active run per year-month.
            run = create_run(year=2025, month=month, user=self.admin)
            calculate_run(run, user=self.admin)
            submit_run(run, user=self.admin)
            approve_and_lock(run, user=self.admin)

        self.assertEqual(
            Expense.objects.filter(source=Expense.SOURCE_PAYROLL).count(),
            6,
        )
        self.assertEqual(
            Expense.objects.filter(source=Expense.SOURCE_PAYROLL).count(),
            PayrollRun.objects.filter(status=PayrollRun.STATUS_LOCKED).count(),
        )

    def test_module_salaries_category_stays_out_of_trading_expense_bucket(self):
        """Module packaging: Salaries category flag keeps payroll out of expense P&L."""
        ensure_salaries_expense_category()
        cat = ExpenseCategory.objects.get(name=SALARIES_CATEGORY_NAME)
        self.assertFalse(cat.include_in_trading_profit)
