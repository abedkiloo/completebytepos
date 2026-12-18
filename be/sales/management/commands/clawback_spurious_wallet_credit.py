"""
Remove free wallet credit left after return-for-correction + settlement detach.

Before the fix, returning a completed sale reversed its debt but left any
debt-settlement cash that had been allocated onto that sale as spendable
wallet credit (e.g. sale 3,000 / collection 2,200 → wallet +2,200).

Dry-run:
  python manage.py clawback_spurious_wallet_credit --customer-id 42 --amount 2200

Apply (posts a manual debit):
  python manage.py clawback_spurious_wallet_credit --customer-id 42 --amount 2200 --apply

Docker:
  docker exec -it completebytepos_backend python manage.py clawback_spurious_wallet_credit \\
    --customer-id 42 --amount 2200 --apply
"""

from decimal import Decimal, InvalidOperation

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from sales.models import Customer, CustomerWalletTransaction


def _money(value) -> Decimal:
    """Parse money to 0.01 steps; raises CommandError when invalid or ≤ 0."""
    try:
        amount = Decimal(str(value)).quantize(Decimal('0.01'))
    except (InvalidOperation, TypeError, ValueError) as exc:
        raise CommandError(f'Invalid amount: {value!r}') from exc
    if amount < Decimal('0.01'):
        raise CommandError('Amount must be at least 0.01.')
    if amount > Decimal('100000000.00'):
        raise CommandError('Amount exceeds 100,000,000.00.')
    return amount


class Command(BaseCommand):
    help = (
        'Debit a customer wallet to remove free credit left by a sale return '
        'that detached settlement allocations without reversing them.'
    )

    def add_arguments(self, parser):
        parser.add_argument(
            '--customer-id',
            type=int,
            required=True,
            help='Customer primary key (1–2^31-1).',
        )
        parser.add_argument(
            '--amount',
            required=True,
            help='Credit to remove (positive money, 0.01–100000000.00).',
        )
        parser.add_argument(
            '--reason',
            default='Clawback free wallet credit after sale return',
            help='Note stored on the manual debit (max 200 chars used).',
        )
        parser.add_argument(
            '--apply',
            action='store_true',
            help='Write the debit. Default is dry-run only.',
        )

    @transaction.atomic
    def handle(self, *args, **options):
        customer_id = options['customer_id']
        amount = _money(options['amount'])
        reason = (options.get('reason') or '').strip()[:200]
        apply = bool(options['apply'])

        try:
            customer = Customer.objects.select_for_update().get(pk=customer_id)
        except Customer.DoesNotExist as exc:
            raise CommandError(f'Customer {customer_id} not found.') from exc

        before = (customer.wallet_balance or Decimal('0')).quantize(Decimal('0.01'))
        self.stdout.write(
            f'Customer {customer_id} ({customer.name})  wallet={before}  '
            f'clawback={amount}'
        )
        if before < amount:
            self.stdout.write(
                self.style.WARNING(
                    f'Wallet ({before}) is less than clawback ({amount}). '
                    'Debit will still proceed and may leave a debt balance.'
                )
            )

        if not apply:
            self.stdout.write(
                self.style.WARNING(
                    '\nDRY-RUN only. Re-run with --apply to post a manual debit.'
                )
            )
            return

        customer.wallet_balance = (before - amount).quantize(Decimal('0.01'))
        customer.save(update_fields=['wallet_balance', 'updated_at'])
        txn = CustomerWalletTransaction.objects.create(
            customer=customer,
            transaction_type='debit',
            source_type='manual',
            amount=amount,
            balance_after=customer.wallet_balance,
            notes=reason or 'Clawback free wallet credit after sale return',
            reference=f'clawback-return-{customer_id}',
        )
        self.stdout.write(
            self.style.SUCCESS(
                f'Posted manual debit id={txn.pk}: wallet {before} → '
                f'{customer.wallet_balance}'
            )
        )
