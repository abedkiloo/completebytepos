"""
Detect and clear double-entered payments (dry-run by default).

Covers three real double-payment shapes:
  1. Duplicate ``debt_settlement`` wallet credits (same customer, amount, and
     reference — or within 2 minutes when reference is blank).
  2. Duplicate invoice ``Payment`` rows (same invoice, amount, method,
     reference, and payment_date).
  3. Duplicate sale wallet ``payment`` / ``overpayment`` rows on the same
     sale, customer, type, and amount (e.g. after a returned sale was re-keyed).

Usage::

    # Dry-run (read-only, always safe):
    python manage.py clear_double_payments
    python manage.py clear_double_payments --days 90
    python manage.py clear_double_payments --customer-id 42
    python manage.py clear_double_payments --sale-number SALE-00123

    # Apply cleanup:
    python manage.py clear_double_payments --apply
"""

from __future__ import annotations

from collections import defaultdict
from datetime import timedelta
from decimal import Decimal

from django.core.management.base import BaseCommand
from django.db import transaction
from django.db.models import Sum
from django.utils import timezone

from sales.models import (
    CustomerWalletTransaction,
    DebtSettlementAllocation,
    Payment,
)
from sales.sale_debt_sync import rebuild_customer_wallet_from_active_ledger


def _q(value) -> Decimal:
    """
    Quantize a numeric value to 2 decimal places.

    Args:
        value: Decimal, int, float, numeric string, or None.

    Returns:
        Decimal rounded to 0.01 (``Decimal('0.00')`` when None/falsy).
    """
    return Decimal(str(value or 0)).quantize(Decimal('0.01'))


class Command(BaseCommand):
    """Management command to audit and clear double-entered payments."""

    help = (
        'Find and clear duplicate debt settlements, duplicate invoice payments, '
        'and duplicate sale wallet payment rows. Dry-run unless --apply is passed.'
    )

    def add_arguments(self, parser):
        """Register CLI flags for look-back window, scoping, and apply mode."""
        parser.add_argument(
            '--days',
            type=int,
            default=365,
            help='Look-back window in days (1–3650, default 365).',
        )
        parser.add_argument(
            '--customer-id',
            type=int,
            default=None,
            help='Optional customer ID to scope the scan/cleanup.',
        )
        parser.add_argument(
            '--sale-number',
            type=str,
            default='',
            help='Optional exact sale_number to scope the scan/cleanup.',
        )
        parser.add_argument(
            '--apply',
            action='store_true',
            help='Actually delete duplicate rows and rebuild affected wallets.',
        )

    def handle(self, *args, **options):
        """
        Scan for duplicate payment rows and optionally clear them.

        Args:
            *args: Unused positional args.
            **options: Parsed CLI options (``days``, ``customer_id``,
                ``sale_number``, ``apply``).

        Returns:
            None. Writes a human-readable summary to stdout.

        Side effects:
            None in dry-run mode. With ``--apply``, deletes duplicate rows
            inside atomic transactions and rebuilds affected customer wallets.
        """
        days = max(1, min(int(options['days'] or 365), 3650))
        customer_id = options.get('customer_id')
        sale_number = (options.get('sale_number') or '').strip()
        apply_changes = bool(options.get('apply'))
        since = timezone.now() - timedelta(days=days)

        self.stdout.write(
            self.style.NOTICE(
                f'Scanning last {days} days (since {since.date()})'
                + (f' · customer={customer_id}' if customer_id else '')
                + (f' · sale={sale_number}' if sale_number else '')
            )
        )

        dup_settlements = self._find_duplicate_settlements(
            since, customer_id=customer_id,
        )
        dup_invoice_payments = self._find_duplicate_invoice_payments(
            since, customer_id=customer_id, sale_number=sale_number,
        )
        dup_sale_wallet = self._find_duplicate_sale_wallet_payments(
            since, customer_id=customer_id, sale_number=sale_number,
        )

        self._print_section(
            '1) Duplicate debt settlements',
            dup_settlements,
            lambda g: (
                f'  customer={g["customer_id"]} amount={g["amount"]} '
                f'ref={g["reference"]!r} keep={g["keep_id"]} drop={g["drop_ids"]}'
            ),
        )
        self._print_section(
            '2) Duplicate invoice payments',
            dup_invoice_payments,
            lambda g: (
                f'  invoice={g["invoice_id"]} amount={g["amount"]} '
                f'method={g["payment_method"]} ref={g["reference"]!r} '
                f'keep={g["keep_id"]} drop={g["drop_ids"]}'
            ),
        )
        self._print_section(
            '3) Duplicate sale wallet payments/overpayments',
            dup_sale_wallet,
            lambda g: (
                f'  sale={g["sale_id"]} customer={g["customer_id"]} '
                f'source={g["source_type"]} amount={g["amount"]} '
                f'keep={g["keep_id"]} drop={g["drop_ids"]}'
            ),
        )

        if not apply_changes:
            self.stdout.write('')
            self.stdout.write(
                self.style.WARNING(
                    'Dry-run only — no rows were modified. '
                    'Re-run with --apply to clear the duplicates above.'
                )
            )
            return

        cleared_settlements = self._apply_duplicate_settlements(dup_settlements)
        cleared_invoice = self._apply_duplicate_invoice_payments(dup_invoice_payments)
        cleared_sale_wallet = self._apply_duplicate_sale_wallet_payments(dup_sale_wallet)

        self.stdout.write('')
        self.stdout.write(
            self.style.SUCCESS(
                f'Cleared: {cleared_settlements} duplicate debt settlement(s), '
                f'{cleared_invoice} duplicate invoice payment(s), '
                f'{cleared_sale_wallet} duplicate sale wallet payment(s).'
            )
        )

    def _print_section(self, title: str, groups: list[dict], fmt) -> None:
        self.stdout.write('')
        self.stdout.write(self.style.MIGRATE_HEADING(title))
        self.stdout.write(f'  Duplicate groups: {len(groups)}')
        for group in groups[:25]:
            self.stdout.write(fmt(group))
        if len(groups) > 25:
            self.stdout.write(f'  … {len(groups) - 25} more groups')

    def _find_duplicate_settlements(
        self, since, *, customer_id: int | None = None,
    ) -> list[dict]:
        qs = CustomerWalletTransaction.objects.filter(
            source_type='debt_settlement',
            transaction_type='credit',
            created_at__gte=since,
        )
        if customer_id:
            qs = qs.filter(customer_id=customer_id)
        txns = list(
            qs.order_by('customer_id', 'created_at', 'id').values(
                'id', 'customer_id', 'amount', 'reference', 'created_at',
            )
        )
        buckets: dict[tuple, list] = defaultdict(list)
        for row in txns:
            key = (
                row['customer_id'],
                str(_q(row['amount'])),
                (row['reference'] or '').strip(),
            )
            buckets[key].append(row)

        groups: list[dict] = []
        for key, rows in buckets.items():
            if len(rows) < 2:
                continue
            ref = key[2]
            if ref:
                ids = [r['id'] for r in rows]
                groups.append({
                    'customer_id': key[0],
                    'amount': key[1],
                    'reference': ref,
                    'ids': ids,
                    'keep_id': ids[0],
                    'drop_ids': ids[1:],
                })
                continue
            cluster = [rows[0]]
            for row in rows[1:]:
                if (row['created_at'] - cluster[-1]['created_at']) <= timedelta(minutes=2):
                    cluster.append(row)
                else:
                    if len(cluster) > 1:
                        ids = [r['id'] for r in cluster]
                        groups.append({
                            'customer_id': key[0],
                            'amount': key[1],
                            'reference': '',
                            'ids': ids,
                            'keep_id': ids[0],
                            'drop_ids': ids[1:],
                        })
                    cluster = [row]
            if len(cluster) > 1:
                ids = [r['id'] for r in cluster]
                groups.append({
                    'customer_id': key[0],
                    'amount': key[1],
                    'reference': '',
                    'ids': ids,
                    'keep_id': ids[0],
                    'drop_ids': ids[1:],
                })
        return groups

    def _find_duplicate_invoice_payments(
        self,
        since,
        *,
        customer_id: int | None = None,
        sale_number: str = '',
    ) -> list[dict]:
        qs = Payment.objects.filter(created_at__gte=since)
        if customer_id:
            qs = qs.filter(invoice__customer_id=customer_id)
        if sale_number:
            qs = qs.filter(invoice__sale__sale_number=sale_number)
        rows = list(
            qs.order_by('invoice_id', 'created_at', 'id').values(
                'id',
                'invoice_id',
                'amount',
                'payment_method',
                'reference',
                'payment_date',
            )
        )
        buckets: dict[tuple, list] = defaultdict(list)
        for row in rows:
            key = (
                row['invoice_id'],
                str(_q(row['amount'])),
                (row['payment_method'] or '').strip().lower(),
                (row['reference'] or '').strip(),
                str(row['payment_date'] or ''),
            )
            buckets[key].append(row)

        groups: list[dict] = []
        for key, items in buckets.items():
            if len(items) < 2:
                continue
            ids = [r['id'] for r in items]
            groups.append({
                'invoice_id': key[0],
                'amount': key[1],
                'payment_method': key[2],
                'reference': key[3],
                'ids': ids,
                'keep_id': ids[0],
                'drop_ids': ids[1:],
            })
        return groups

    def _find_duplicate_sale_wallet_payments(
        self,
        since,
        *,
        customer_id: int | None = None,
        sale_number: str = '',
    ) -> list[dict]:
        qs = CustomerWalletTransaction.objects.filter(
            sale__isnull=False,
            source_type__in=('payment', 'overpayment'),
            created_at__gte=since,
        )
        if customer_id:
            qs = qs.filter(customer_id=customer_id)
        if sale_number:
            qs = qs.filter(sale__sale_number=sale_number)
        rows = list(
            qs.order_by('sale_id', 'created_at', 'id').values(
                'id',
                'sale_id',
                'customer_id',
                'source_type',
                'transaction_type',
                'amount',
            )
        )
        buckets: dict[tuple, list] = defaultdict(list)
        for row in rows:
            key = (
                row['sale_id'],
                row['customer_id'],
                row['source_type'],
                row['transaction_type'],
                str(_q(row['amount'])),
            )
            buckets[key].append(row)

        groups: list[dict] = []
        for key, items in buckets.items():
            if len(items) < 2:
                continue
            ids = [r['id'] for r in items]
            groups.append({
                'sale_id': key[0],
                'customer_id': key[1],
                'source_type': key[2],
                'transaction_type': key[3],
                'amount': key[4],
                'ids': ids,
                'keep_id': ids[0],
                'drop_ids': ids[1:],
            })
        return groups

    @transaction.atomic
    def _apply_duplicate_settlements(self, groups: list[dict]) -> int:
        cleared = 0
        touched_customers: set[int] = set()
        for group in groups:
            for txn_id in group['drop_ids']:
                txn = (
                    CustomerWalletTransaction.objects.select_for_update()
                    .filter(
                        id=txn_id,
                        source_type='debt_settlement',
                        transaction_type='credit',
                    )
                    .first()
                )
                if not txn:
                    continue
                for alloc in DebtSettlementAllocation.objects.filter(
                    wallet_transaction=txn
                ).select_related('sale'):
                    sale = alloc.sale
                    if sale is not None:
                        sale.amount_paid = max(
                            Decimal('0.00'),
                            _q(sale.amount_paid) - _q(alloc.amount),
                        )
                        sale.save(update_fields=['amount_paid', 'updated_at'])
                    alloc.delete()
                if txn.customer_id:
                    touched_customers.add(txn.customer_id)
                txn.delete()
                cleared += 1
        for cid in touched_customers:
            rebuild_customer_wallet_from_active_ledger(int(cid))
        return cleared

    @transaction.atomic
    def _apply_duplicate_invoice_payments(self, groups: list[dict]) -> int:
        deleted = 0
        for group in groups:
            for pay_id in group['drop_ids']:
                pay = Payment.objects.select_for_update().filter(id=pay_id).first()
                if not pay:
                    continue
                invoice = pay.invoice
                pay.delete()
                if invoice is not None:
                    invoice.refresh_from_db()
                    remaining = invoice.payments.aggregate(t=Sum('amount'))['t'] or 0
                    invoice.amount_paid = _q(remaining)
                    invoice.balance = max(
                        Decimal('0.00'),
                        _q(invoice.total) - _q(invoice.amount_paid),
                    )
                    if invoice.balance <= 0:
                        invoice.status = 'paid'
                    elif invoice.amount_paid > 0:
                        invoice.status = 'partial'
                    else:
                        invoice.status = 'unpaid'
                    invoice.save(
                        update_fields=['amount_paid', 'balance', 'status', 'updated_at']
                    )
                deleted += 1
        return deleted

    @transaction.atomic
    def _apply_duplicate_sale_wallet_payments(self, groups: list[dict]) -> int:
        cleared = 0
        touched_customers: set[int] = set()
        for group in groups:
            for txn_id in group['drop_ids']:
                txn = (
                    CustomerWalletTransaction.objects.select_for_update()
                    .filter(
                        id=txn_id,
                        source_type__in=('payment', 'overpayment'),
                    )
                    .first()
                )
                if not txn:
                    continue
                if txn.customer_id:
                    touched_customers.add(txn.customer_id)
                txn.delete()
                cleared += 1
        for cid in touched_customers:
            rebuild_customer_wallet_from_active_ledger(int(cid))
        return cleared
