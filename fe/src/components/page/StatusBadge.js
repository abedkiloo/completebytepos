import React from 'react';
import { Badge } from '../ui/badge';

const ACTIVE_VARIANT = { active: 'success', inactive: 'secondary' };

const STATUS_VARIANT = {
  pending: 'warning',
  pending_admin: 'warning',
  approved: 'success',
  rejected: 'destructive',
  paid: 'success',
  completed: 'success',
  holding: 'warning',
  pending_approval: 'warning',
  awaiting_payment: 'warning',
  awaiting_issue: 'warning',
  pending_review: 'warning',
  cancelled: 'destructive',
  voided: 'destructive',
  draft: 'secondary',
  submitted: 'warning',
  packing: 'warning',
  ready: 'success',
  out_for_delivery: 'success',
  done: 'success',
};

export function ActiveStatusBadge({ active, labels }) {
  const label = active
    ? labels?.active ?? 'Active'
    : labels?.inactive ?? 'Inactive';
  return (
    <Badge variant={active ? ACTIVE_VARIANT.active : ACTIVE_VARIANT.inactive}>
      {label}
    </Badge>
  );
}

export function StatusBadge({ status, label }) {
  const key = (status || '').toLowerCase();
  const variant = STATUS_VARIANT[key] || 'outline';
  const text =
    label ||
    (key ? key.charAt(0).toUpperCase() + key.slice(1).replace(/_/g, ' ') : '—');
  return <Badge variant={variant} className="capitalize">{text}</Badge>;
}
