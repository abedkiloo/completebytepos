"""Keep the default CustomerSite pin aligned with Customer GPS fields."""

from __future__ import annotations

import logging
from typing import Optional

logger = logging.getLogger(__name__)


def sync_default_customer_site(customer, *, user=None) -> Optional[object]:
    """
    Create or update the default ``CustomerSite`` from customer lat/lng.

    Used on create and when editing snaps a new pin so field deliveries stay
    aligned with the duka registration map pin.

    Args:
        customer: Saved ``Customer`` row. Must have a primary key.
        user: Optional acting user stored as ``created_by`` on new sites.

    Returns:
        The created/updated ``CustomerSite``, or ``None`` when coords are
        missing or site sync fails (errors are logged, never raised).

    Raises:
        None. Site failures are swallowed so customer writes still succeed.
    """
    if customer is None or not getattr(customer, 'pk', None):
        return None
    if customer.latitude is None or customer.longitude is None:
        return None

    try:
        from agents.models import CustomerSite
    except Exception:
        logger.exception('CustomerSite model unavailable for customer %s', customer.pk)
        return None

    try:
        site = (
            CustomerSite.objects.filter(customer=customer, is_default=True)
            .order_by('id')
            .first()
        )
        if site is None:
            return CustomerSite.objects.create(
                customer=customer,
                label=customer.name or 'Duka',
                latitude=customer.latitude,
                longitude=customer.longitude,
                accuracy=customer.location_accuracy,
                is_default=True,
                status=CustomerSite.STATUS_FINALIZED,
                created_by=user or getattr(customer, 'created_by', None),
            )

        site.latitude = customer.latitude
        site.longitude = customer.longitude
        site.accuracy = customer.location_accuracy
        if customer.name:
            site.label = customer.name
        site.status = CustomerSite.STATUS_FINALIZED
        site.save(
            update_fields=['latitude', 'longitude', 'accuracy', 'label', 'status']
        )
        return site
    except Exception:
        logger.exception(
            'Default CustomerSite was not synced for customer %s',
            customer.pk,
        )
        return None
