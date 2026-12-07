"""
Create an approved Expense when a payroll run is locked.

Trading profit still subtracts locked payroll under the Salaries line. These
expense rows are for the Expenses register (visibility) and must be excluded
from trading-profit *expense* totals so the same money is not counted twice.
"""

from __future__ import annotations

from decimal import Decimal

from django.db import transaction

from expenses.models import Expense, ExpenseCategory

SALARIES_CATEGORY_NAME = 'Salaries & Payroll'
SALARIES_CATEGORY_DESCRIPTION = (
    'Locked payroll runs. Shown in Expenses for visibility; trading profit '
    'counts them under Salaries only (not again under Expenses).'
)


def ensure_salaries_expense_category() -> ExpenseCategory:
    """
    Get or create the Salaries & Payroll category.

    ``include_in_trading_profit`` is False so even without a source filter the
    category stays out of the trading-profit expenses bucket.

    Returns:
        Active ``ExpenseCategory`` named Salaries & Payroll.
    """
    category, created = ExpenseCategory.objects.get_or_create(
        name=SALARIES_CATEGORY_NAME,
        defaults={
            'description': SALARIES_CATEGORY_DESCRIPTION,
            'is_active': True,
            'include_in_trading_profit': False,
        },
    )
    if not created:
        updates = []
        if not category.is_active:
            category.is_active = True
            updates.append('is_active')
        if category.include_in_trading_profit:
            category.include_in_trading_profit = False
            updates.append('include_in_trading_profit')
        if updates:
            updates.append('updated_at')
            category.save(update_fields=updates)
    return category


@transaction.atomic
def create_expense_for_locked_payroll(run, *, user=None) -> Expense | None:
    """
    Mirror a locked payroll run as an approved expense voucher.

    Args:
        run: ``PayrollRun`` that must already be ``locked``.
        user: Approver stamped on ``created_by`` / ``approved_by`` (0–1 user).

    Returns:
        The created or existing ``Expense``, or ``None`` when gross_total < 0.01
        (nothing to record).

    Raises:
        ValueError: Run is not locked.
    """
    from payroll.models import PayrollRun

    if run.status != PayrollRun.STATUS_LOCKED:
        raise ValueError('Only locked payroll runs can create salary expenses.')

    existing = Expense.objects.filter(payroll_run_id=run.id).first()
    if existing is not None:
        return existing

    amount = Decimal(str(run.gross_total or 0)).quantize(Decimal('0.01'))
    if amount < Decimal('0.01'):
        return None

    category = ensure_salaries_expense_category()
    description = (
        f'Payroll {run.year}-{run.month:02d} '
        f'({run.employee_count} employee{"s" if run.employee_count != 1 else ""})'
    )
    expense = Expense(
        category=category,
        amount=amount,
        description=description,
        payment_method='bank',
        status='approved',
        source=Expense.SOURCE_PAYROLL,
        payroll_run=run,
        vendor='Payroll',
        receipt_number=f'PAY-{run.year}{run.month:02d}-{run.id}',
        expense_date=run.period_end,
        created_by=user,
        approved_by=user,
        notes=(
            'Auto-created when payroll was approved & locked. '
            'Counted under Salaries in trading profit, not again under Expenses.'
        ),
    )
    expense.save()
    return expense
