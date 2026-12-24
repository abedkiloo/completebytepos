"""
Store module and feature gates.

The Store catalog module is fail-closed: a missing ``ModuleSettings`` row
means Store is off, so existing shop-only installs keep today's purchase math.
"""

from __future__ import annotations

from settings.models import ModuleSettings
from settings.module_features import is_module_feature_enabled


def store_module_enabled() -> bool:
    """
    Return whether the sellable Store warehouse module is on.

    Returns:
        True only when a ``store`` ModuleSettings row exists and is enabled.
        Missing row is False (fail-closed).
    """
    try:
        return bool(ModuleSettings.objects.get(module_name='store').is_enabled)
    except ModuleSettings.DoesNotExist:
        return False


def shop_module_enabled() -> bool:
    """
    Return whether Shop/sales is on, so request and receive-into-shop apply.

    Returns:
        ``ModuleSettings.is_module_enabled('sales')``. Missing sales row
        follows the platform default (enabled).
    """
    return ModuleSettings.is_module_enabled('sales')


def store_feature_enabled(feature_key: str) -> bool:
    """
    Return whether a Store catalog feature is on.

    Args:
        feature_key: One of ``store_stock``, ``store_receive``,
            ``store_requests``, ``store_dispatch``, ``store_returns``,
            ``store_reports``.

    Returns:
        False when the Store module is off. Otherwise the feature flag.
    """
    if not store_module_enabled():
        return False
    return is_module_feature_enabled('store', feature_key)


def store_shop_flow_enabled(feature_key: str) -> bool:
    """
    Return whether a Store↔Shop flow is available.

    Args:
        feature_key: ``store_requests``, ``store_dispatch``, or
            ``store_returns``.

    Returns:
        True only when Store, the feature, and Shop/sales are all on.
    """
    return store_feature_enabled(feature_key) and shop_module_enabled()


def purchases_land_in_store() -> bool:
    """
    Return whether new purchases must increase Store qty, not shop qty.

    Returns:
        True when the Store module is on. Receive feature off still keeps
        purchases out of shop stock; the receive API then returns 403.
    """
    return store_module_enabled()
