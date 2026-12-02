"""Clear hanging till tender and settlement links on voided / rolled-back sales.

Full refund and rollback already reverse wallet and debt via ``source_type=refund``
credits. Historical bugs left ``amount_paid``, settlement allocations, and original
``payment`` / ``debt`` wallet rows linked to those sales so money-in reports and
debt pickers still treated them as live. This module finishes the payment side
and powers the ``cleanup_voided_sale_payments`` management command.
"""

from __future__ import annotations

import json
import re
from decimal import Decimal
from typing import Any, Dict, Iterable, List, Optional

from django.db import transaction
from django.db.models import Q, QuerySet

from sales.models import CustomerWalletTransaction, Sale
from sales.sale_completion_approval import (
    clear_sale_tender_fields,
    detach_sale_debt_settlement_allocations,
)

VOIDED_TENDER_MARKER = '[VOIDED_TENDER]'
_VOIDED_TENDER_RE = re.compile(
    r'\[VOIDED_TENDER\](\{.*?\})(?:\n|$)',
    re.DOTALL,
)

# Sales that must not keep live till tender or settlement links.
_VOIDED_LIKE = Q(refund_status='refunded') | Q(status__in=('cancelled', 'discarded'))


def _q(value) -> Decimal:
    """
    Quantize money to two decimal places.

    Args:
        value: Numeric or string amount; ``None`` / empty becomes ``0``.

    Returns:
        ``Decimal`` quantized to ``0.01``. Range is unbounded beyond field limits.
    """
    return Decimal(str(value or 0)).quantize(Decimal('0.01'))


def _tender_snapshot(sale: Sale) -> Dict[str, str]:
    """
    Capture till fields before they are zeroed for a void/rollback cleanup.

    Args:
        sale: Sale whose tender may still look paid.

    Returns:
        Dict with string ``amount_paid``, ``change``, and ``payment_reference``
        (reference length 0–100 typical).
    """
    return {
        'amount_paid': str(_q(sale.amount_paid)),
        'change': str(_q(sale.change)),
        'payment_reference': (sale.payment_reference or '')[:200],
    }


def stash_voided_tender_snapshot(sale: Sale) -> None:
    """
    Persist prior tender on ``sale.notes`` so unvoid can restore it.

    Replaces any previous ``[VOIDED_TENDER]{...}`` marker. Does nothing when
    amount_paid, change, and payment_reference are already empty.

    Args:
        sale: Sale about to have tender cleared. Must have a primary key.

    Returns:
        None.

    Raises:
        None.

    Side effects:
        May update ``sale.notes`` and save ``notes`` / ``updated_at``.
    """
    if sale is None or not getattr(sale, 'pk', None):
        return
    paid = _q(sale.amount_paid)
    change = _q(sale.change)
    ref = (sale.payment_reference or '').strip()
    if paid <= 0 and change <= 0 and not ref:
        return
    payload = json.dumps(_tender_snapshot(sale), separators=(',', ':'))
    notes = sale.notes or ''
    notes = _VOIDED_TENDER_RE.sub('', notes).rstrip()
    block = f'{VOIDED_TENDER_MARKER}{payload}'
    sale.notes = f'{notes}\n{block}'.strip() if notes else block
    sale.save(update_fields=['notes', 'updated_at'])


def pop_voided_tender_snapshot(sale: Sale) -> Optional[Dict[str, str]]:
    """
    Read and remove a stashed tender snapshot from ``sale.notes``.

    Args:
        sale: Sale that may carry a ``[VOIDED_TENDER]`` marker.

    Returns:
        Snapshot dict, or ``None`` when no marker is present.

    Raises:
        None.

    Side effects:
        Strips the marker from ``notes`` and saves when a marker was found.
    """
    if sale is None or not getattr(sale, 'pk', None):
        return None
    notes = sale.notes or ''
    match = _VOIDED_TENDER_RE.search(notes)
    if not match:
        return None
    try:
        data = json.loads(match.group(1))
    except (TypeError, ValueError, json.JSONDecodeError):
        data = None
    cleaned = _VOIDED_TENDER_RE.sub('', notes).rstrip()
    if cleaned != notes:
        sale.notes = cleaned
        sale.save(update_fields=['notes', 'updated_at'])
    if not isinstance(data, dict):
        return None
    return {
        'amount_paid': str(data.get('amount_paid') or '0'),
        'change': str(data.get('change') or '0'),
        'payment_reference': str(data.get('payment_reference') or '')[:200],
    }


def restore_voided_tender(sale: Sale) -> bool:
    """
    Restore till tender after unvoid using a stashed snapshot when present.

    Args:
        sale: Sale being restored from full void/rollback.

    Returns:
        ``True`` when tender fields were written from a snapshot; ``False`` when
        no snapshot existed (caller may leave tender as-is).

    Raises:
        None.

    Side effects:
        May update ``amount_paid``, ``change``, ``payment_reference``, and notes.
    """
    snapshot = pop_voided_tender_snapshot(sale)
    if not snapshot:
        return False
    sale.amount_paid = _q(snapshot['amount_paid'])
    sale.change = _q(snapshot['change'])
    sale.payment_reference = snapshot['payment_reference']
    sale.save(
        update_fields=['amount_paid', 'change', 'payment_reference', 'updated_at']
    )
    return True


def sale_is_voided_like(sale: Sale) -> bool:
    """
    Whether the sale is fully refunded/rolled back, cancelled, or discarded.

    Args:
        sale: Sale row to classify.

    Returns:
        ``True`` for voided-like statuses that must not keep live payments.
    """
    if sale is None:
        return False
    if (getattr(sale, 'refund_status', 'none') or 'none') == 'refunded':
        return True
    return sale.status in ('cancelled', 'discarded')


def hanging_payment_signals(sale: Sale) -> Dict[str, Any]:
    """
    Inspect leftover tender, allocations, and original wallet money rows.

    Args:
        sale: Sale that may still look paid after void/rollback.

    Returns:
        Dict with ``amount_paid``, ``change``, ``payment_reference``,
        ``allocations``, ``wallet_money_rows`` (each non-negative counts/amounts).
    """
    from sales.models import DebtSettlementAllocation

    allocations = 0
    wallet_rows = 0
    if getattr(sale, 'pk', None):
        allocations = DebtSettlementAllocation.objects.filter(sale=sale).count()
        wallet_rows = CustomerWalletTransaction.objects.filter(
            sale=sale,
            source_type__in=('payment', 'overpayment', 'debt'),
        ).count()
    return {
        'amount_paid': _q(sale.amount_paid),
        'change': _q(sale.change),
        'payment_reference': (sale.payment_reference or '').strip(),
        'allocations': int(allocations),
        'wallet_money_rows': int(wallet_rows),
    }


def sale_has_hanging_voided_payments(sale: Sale) -> bool:
    """
    True when a voided-like sale still shows live tender or payment links.

    Args:
        sale: Candidate sale.

    Returns:
        ``True`` when cleanup would change something; ``False`` otherwise.
    """
    if not sale_is_voided_like(sale):
        return False
    signals = hanging_payment_signals(sale)
    if signals['amount_paid'] > 0:
        return True
    if signals['change'] > 0:
        return True
    if signals['payment_reference']:
        return True
    if signals['allocations'] > 0:
        return True
    # Original payment/debt rows only hang after full refund (wallet already
    # compensated by refund credits). Cancelled holdings use reverse_sale_wallet.
    if (getattr(sale, 'refund_status', 'none') or 'none') == 'refunded':
        return signals['wallet_money_rows'] > 0
    return False


def voided_sales_with_hanging_payments(
    *,
    sale_numbers: Optional[Iterable[str]] = None,
    limit: int = 5000,
) -> QuerySet:
    """
    Query voided-like sales that still carry hanging payment signals.

    Args:
        sale_numbers: Optional exact sale numbers to restrict (0–500 typical).
        limit: Max rows returned after filter (1–20000; default 5000).

    Returns:
        Ordered ``Sale`` queryset (by id) capped at ``limit``.

    Raises:
        None.
    """
    from sales.models import DebtSettlementAllocation

    cap = max(1, min(20000, int(limit or 5000)))
    qs = Sale.objects.filter(_VOIDED_LIKE).order_by('id')
    numbers = [n for n in (sale_numbers or []) if n]
    if numbers:
        qs = qs.filter(sale_number__in=numbers[:500])

    hanging = (
        Q(amount_paid__gt=0)
        | Q(change__gt=0)
        | ~Q(payment_reference='')
        | Q(
            id__in=DebtSettlementAllocation.objects.values_list('sale_id', flat=True)
        )
        | Q(
            refund_status='refunded',
            id__in=CustomerWalletTransaction.objects.filter(
                source_type__in=('payment', 'overpayment', 'debt'),
            ).values_list('sale_id', flat=True),
        )
    )
    return qs.filter(hanging)[:cap]


def _drop_original_money_rows_without_wallet_adjust(sale: Sale) -> int:
    """
    Delete original payment/debt/overpayment rows after refund credits exist.

    Wallet was already restored by ``source_type=refund`` credits in
    ``SaleRefundService``. Deleting these rows stops debt pickers from treating
    the voided sale as still owing, without a second wallet move.

    Args:
        sale: Fully refunded sale.

    Returns:
        Number of wallet rows deleted (0–50 typical).
    """
    deleted, _ = CustomerWalletTransaction.objects.filter(
        sale=sale,
        source_type__in=('payment', 'overpayment', 'debt'),
    ).delete()
    return int(deleted or 0)


@transaction.atomic
def cleanup_voided_sale_payments(
    sale: Sale,
    *,
    apply: bool = True,
) -> Dict[str, Any]:
    """
    Clear hanging till tender, settlement links, and original money rows.

    Safe only for fully refunded/rolled-back, cancelled, or discarded sales.
    For ``refund_status=refunded``, original ``payment`` / ``debt`` /
    ``overpayment`` rows are removed without a further wallet adjust because
    refund credits already reversed them.

    Args:
        sale: Target sale (must already be saved).
        apply: When ``False``, only report what would change (dry-run).

    Returns:
        Dict with ``sale_number``, ``applied``, ``skipped``, ``reason``,
        ``before``, ``cleared_tender``, ``allocations_removed``,
        ``wallet_rows_removed``.

    Raises:
        None.
    """
    result: Dict[str, Any] = {
        'sale_number': getattr(sale, 'sale_number', '') or '',
        'sale_id': getattr(sale, 'pk', None),
        'applied': False,
        'skipped': False,
        'reason': '',
        'before': hanging_payment_signals(sale),
        'cleared_tender': False,
        'allocations_removed': 0,
        'wallet_rows_removed': 0,
    }
    if not sale_is_voided_like(sale):
        result['skipped'] = True
        result['reason'] = 'not_voided_like'
        return result
    if not sale_has_hanging_voided_payments(sale):
        result['skipped'] = True
        result['reason'] = 'already_clean'
        return result

    if not apply:
        result['reason'] = 'dry_run'
        return result

    before = result['before']
    needs_tender_clear = (
        before['amount_paid'] > 0
        or before['change'] > 0
        or bool(before['payment_reference'])
    )
    if needs_tender_clear:
        stash_voided_tender_snapshot(sale)
        clear_sale_tender_fields(sale)
        result['cleared_tender'] = True

    result['allocations_removed'] = detach_sale_debt_settlement_allocations(sale)

    if (getattr(sale, 'refund_status', 'none') or 'none') == 'refunded':
        result['wallet_rows_removed'] = _drop_original_money_rows_without_wallet_adjust(
            sale
        )

    result['applied'] = True
    result['reason'] = 'cleaned'
    result['after'] = hanging_payment_signals(sale)
    return result


def cleanup_voided_sale_payments_batch(
    sales: Iterable[Sale],
    *,
    apply: bool = True,
) -> List[Dict[str, Any]]:
    """
    Run ``cleanup_voided_sale_payments`` for each sale in order.

    Args:
        sales: Iterable of sales (0–20000).
        apply: Forwarded dry-run / write flag.

    Returns:
        List of per-sale result dicts (same length as input when finite).
    """
    return [cleanup_voided_sale_payments(sale, apply=apply) for sale in sales]
