"""Queue customer debt collections for manager/admin approval before the wallet changes."""

from __future__ import annotations

from decimal import Decimal

from django.core.exceptions import ValidationError

from approvals.models import PendingChange
from approvals.registry import ACTION_DEBT_COLLECTION
from approvals.service import submit_change
from sales.models import Customer

METHOD_LABELS = {
    'cash': 'Cash',
    'mpesa': 'M-PESA',
}


def customer_has_pending_debt_collection(customer: Customer) -> bool:
    return PendingChange.objects.filter(
        action_type=ACTION_DEBT_COLLECTION,
        entity_type='sales.Customer',
        entity_id=str(customer.pk),
        status=PendingChange.STATUS_PENDING,
    ).exists()


def collection_reason(*, amount: Decimal, payment_method: str, notes: str = '') -> str:
    notes = (notes or '').strip()
    if notes:
        return notes
    method_label = METHOD_LABELS.get(payment_method, payment_method)
    return f'Debt collection of {amount} via {method_label}'


def queue_debt_collection(
    request,
    customer: Customer,
    *,
    amount: Decimal,
    payment_method: str,
    reference: str = '',
    notes: str = '',
    payer_name: str = '',
    payer_phone: str = '',
    mpesa_destination: str = '',
    occurred_at=None,
    receipt_image_path: str = '',
) -> PendingChange:
    """
    Queue a debt collection for manager approval.

    Args:
        request: HTTP request (maker identity).
        customer: Customer whose wallet will be credited on approve.
        amount: Positive payment amount (KES, > 0).
        payment_method: ``cash`` or ``mpesa``.
        reference: Optional M-Pesa / receipt code (≤ 100 chars).
        notes: Optional free-text note.
        payer_name: Who paid (≤ 120 chars).
        payer_phone: Payer phone (≤ 32 chars).
        mpesa_destination: ``till``, ``bank``, or blank.
        occurred_at: Optional business payment datetime (past-day repayments).
        receipt_image_path: Pending storage path for M-Pesa receipt screenshot.

    Returns:
        PendingChange awaiting checker approval.

    Raises:
        ValidationError: Amount ≤ 0 or another collection already pending.
    """
    if amount <= 0:
        raise ValidationError('Payment amount must be greater than zero.')
    if customer_has_pending_debt_collection(customer):
        raise ValidationError(
            'A debt collection for this customer is already awaiting manager approval. '
            'Approve or reject it before submitting another.'
        )

    proposed, payload, reason = _payload_fields(
        amount=amount,
        payment_method=payment_method,
        reference=reference,
        notes=notes,
        payer_name=payer_name,
        payer_phone=payer_phone,
        mpesa_destination=mpesa_destination,
        occurred_at=occurred_at,
        receipt_image_path=receipt_image_path,
    )

    return submit_change(
        request=request,
        action_type=ACTION_DEBT_COLLECTION,
        entity_type='sales.Customer',
        entity_id=customer.pk,
        entity_repr=str(customer.name or customer.pk),
        original_values={
            'wallet_balance': str(customer.wallet_balance),
        },
        proposed_values=proposed,
        reason=reason,
        apply_payload=payload,
        require_maker_checker=False,
    )


def _payload_fields(
    *,
    amount: Decimal,
    payment_method: str,
    reference: str = '',
    notes: str = '',
    payer_name: str = '',
    payer_phone: str = '',
    mpesa_destination: str = '',
    occurred_at=None,
    receipt_image_path: str = '',
) -> tuple[dict, dict, str]:
    """
    Build proposed_values, apply_payload, and reason for a debt collection.

    Returns:
        ``(proposed_values, apply_payload, reason)`` with JSON-safe strings.
    """
    method = payment_method or 'cash'
    reference = (reference or '').strip()
    notes = (notes or '').strip()
    payer_name = (payer_name or '').strip()[:120]
    payer_phone = (payer_phone or '').strip()[:32]
    mpesa_destination = (mpesa_destination or '').strip().lower()[:16]
    receipt_image_path = (receipt_image_path or '').strip()
    amount_str = str(amount)
    occurred_iso = occurred_at.isoformat() if occurred_at is not None else ''
    proposed = {
        'amount': amount_str,
        'payment_method': method,
        'reference': reference,
        'payer_name': payer_name,
        'payer_phone': payer_phone,
        'mpesa_destination': mpesa_destination,
        'occurred_at': occurred_iso,
        'has_receipt_image': bool(receipt_image_path),
        'effect': 'Wallet credited after manager approval',
    }
    payload = {
        'amount': amount_str,
        'payment_method': method,
        'reference': reference,
        'notes': notes,
        'payer_name': payer_name,
        'payer_phone': payer_phone,
        'mpesa_destination': mpesa_destination,
        'occurred_at': occurred_iso,
        'receipt_image_path': receipt_image_path,
    }
    reason = collection_reason(amount=amount, payment_method=method, notes=notes)
    return proposed, payload, reason


def resubmit_debt_collection(
    request,
    change: PendingChange,
    customer: Customer,
    *,
    amount: Decimal,
    payment_method: str,
    reference: str = '',
    notes: str = '',
    payer_name: str = '',
    payer_phone: str = '',
    mpesa_destination: str = '',
    occurred_at=None,
    receipt_image_path: str = '',
) -> PendingChange:
    """
    Update a rejected debt collection and send it back for manager approval.

    Args:
        request: HTTP request (maker identity for audit).
        change: Rejected ``PendingChange`` with ``action_type=debt_collection``.
        customer: Customer on the change (must match ``entity_id``).
        amount: Corrected positive payment amount (KES, > 0).
        payment_method: ``cash`` or ``mpesa``.
        reference: Optional M-Pesa / receipt code (≤ 100 chars).
        notes: Optional free-text note.
        payer_name: Who paid (≤ 120 chars).
        payer_phone: Payer phone (≤ 32 chars).
        mpesa_destination: ``till``, ``bank``, or blank.
        occurred_at: Optional business payment datetime.
        receipt_image_path: Pending storage path; blank keeps the prior path.

    Returns:
        The same ``PendingChange``, now ``pending_approval`` with new payload.

    Raises:
        ValidationError: Wrong action/status/owner, amount ≤ 0, or customer mismatch.
    """
    if change.action_type != ACTION_DEBT_COLLECTION:
        raise ValidationError('Only debt collections can be corrected here.')
    if change.status != PendingChange.STATUS_REJECTED:
        raise ValidationError('Only returned collections can be edited and sent back.')
    if change.made_by_id != getattr(request.user, 'id', None):
        if not getattr(request.user, 'is_superuser', False):
            raise ValidationError('You can only edit your own returned collections.')
    if str(change.entity_id) != str(customer.pk):
        raise ValidationError('This collection belongs to a different customer.')
    if amount <= 0:
        raise ValidationError('Payment amount must be greater than zero.')

    # Keep prior receipt when the maker does not upload a new screenshot.
    prior_path = ''
    if isinstance(change.apply_payload, dict):
        prior_path = (change.apply_payload.get('receipt_image_path') or '').strip()
    path = (receipt_image_path or '').strip() or prior_path

    proposed, payload, reason = _payload_fields(
        amount=amount,
        payment_method=payment_method,
        reference=reference,
        notes=notes,
        payer_name=payer_name,
        payer_phone=payer_phone,
        mpesa_destination=mpesa_destination,
        occurred_at=occurred_at,
        receipt_image_path=path,
    )

    change.status = PendingChange.STATUS_PENDING
    change.reason = reason
    change.proposed_values = proposed
    change.apply_payload = payload
    change.original_values = {
        'wallet_balance': str(customer.wallet_balance),
    }
    change.rejection_reason = ''
    change.checked_by = None
    change.checked_at = None
    change.save(
        update_fields=[
            'status',
            'reason',
            'proposed_values',
            'apply_payload',
            'original_values',
            'rejection_reason',
            'checked_by',
            'checked_at',
        ]
    )

    from approvals.service import _audit_pending
    from daily_notes.approval_notice import (
        complete_requester_notices_for_change,
        notify_managers_for_change,
    )

    _audit_pending(request, change, 'pending_resubmit')
    notify_managers_for_change(
        author=getattr(request, 'user', None),
        change=change,
    )
    complete_requester_notices_for_change(change)
    return change
