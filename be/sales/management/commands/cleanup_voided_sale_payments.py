"""
Clear hanging till tender and payment links on voided / rolled-back sales.

Full refund and rollback reverse wallet via refund credits, but older rows may
still show ``amount_paid``, debt-settlement allocations, or original
payment/debt wallet rows. Forward path now cleans those on full refund; this
command repairs history.

Dry-run (default):

  python manage.py cleanup_voided_sale_payments
  python manage.py cleanup_voided_sale_payments --sale SALE-XXXX
  python manage.py cleanup_voided_sale_payments --limit 200

Apply writes:

  python manage.py cleanup_voided_sale_payments --apply
  python manage.py cleanup_voided_sale_payments --sale SALE-XXXX --apply
"""

from __future__ import annotations

from django.core.management.base import BaseCommand

from sales.voided_sale_payment_cleanup import (
    cleanup_voided_sale_payments,
    voided_sales_with_hanging_payments,
)


class Command(BaseCommand):
    """
    Management command that cleans hanging payments on voided-like sales.

    Dry-run by default; pass ``--apply`` to write. Caps at ``--limit`` rows
    (1–20000).
    """

    help = (
        'Clear hanging amount_paid / settlement allocations / original payment '
        'rows on fully refunded, rolled-back, cancelled, or discarded sales.'
    )

    def add_arguments(self, parser):
        """
        Register CLI flags for sale filter, apply, and row cap.

        Args:
            parser: Django argument parser for this command.

        Returns:
            None.
        """
        parser.add_argument(
            '--sale',
            action='append',
            dest='sale_numbers',
            default=[],
            help='Sale number to clean (repeatable). Default: all hanging voided-like.',
        )
        parser.add_argument(
            '--apply',
            action='store_true',
            help='Write tender / allocation / wallet-row cleanup. Default is dry-run.',
        )
        parser.add_argument(
            '--limit',
            type=int,
            default=5000,
            help='Max sales to scan (1–20000, default 5000).',
        )

    def handle(self, *args, **options):
        """
        Scan hanging voided-like sales and optionally clear their payments.

        Args:
            *args: Unused positional args from Django.
            **options: Parsed flags (``sale_numbers``, ``apply``, ``limit``).

        Returns:
            None.

        Raises:
            None. Prints a summary to stdout; exits 0 even when nothing matches.
        """
        apply = bool(options.get('apply'))
        limit = max(1, min(20000, int(options.get('limit') or 5000)))
        sale_numbers = options.get('sale_numbers') or []

        sales = list(
            voided_sales_with_hanging_payments(
                sale_numbers=sale_numbers or None,
                limit=limit,
            )
        )
        mode = 'APPLYING' if apply else 'DRY-RUN'
        self.stdout.write(
            f'{mode} voided-sale payment cleanup for {len(sales)} sale(s)\n'
        )
        if not sales:
            self.stdout.write(self.style.SUCCESS('No hanging payments found.'))
            return

        cleaned = 0
        skipped = 0
        for sale in sales:
            before = (
                f'paid={sale.amount_paid} change={sale.change} '
                f'ref={sale.payment_reference!r} status={sale.status} '
                f'refund={sale.refund_status}'
            )
            result = cleanup_voided_sale_payments(sale, apply=apply)
            if result.get('skipped'):
                skipped += 1
                self.stdout.write(
                    f'{sale.sale_number}  {before}  skipped={result.get("reason")}'
                )
                continue
            cleaned += 1
            detail = (
                f'tender={result.get("cleared_tender")} '
                f'alloc={result.get("allocations_removed")} '
                f'wallet_rows={result.get("wallet_rows_removed")}'
            )
            if apply:
                self.stdout.write(
                    self.style.SUCCESS(f'{sale.sale_number}  cleaned  {detail}')
                )
            else:
                self.stdout.write(
                    f'{sale.sale_number}  {before}  would_clean  {detail}'
                )

        self.stdout.write('')
        self.stdout.write(
            self.style.NOTICE(
                f'Done: {"cleaned" if apply else "would_clean"}={cleaned}  '
                f'skipped={skipped}  mode={mode}'
            )
        )
