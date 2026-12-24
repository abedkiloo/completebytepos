"""Shared Store test setup: enable the fail-closed warehouse module."""

from settings.models import ModuleFeature, ModuleSettings


def enable_store_module(*, sales=True):
    """
    Turn the Store module and its features on.

    Args:
        sales: When True, also enable the sales module for shop flows.
    """
    ModuleSettings.objects.update_or_create(
        module_name='store',
        defaults={'description': 'Store', 'is_enabled': True},
    )
    module = ModuleSettings.objects.get(module_name='store')
    for key in (
        'store_stock',
        'store_receive',
        'store_requests',
        'store_dispatch',
        'store_returns',
        'store_reports',
    ):
        ModuleFeature.objects.update_or_create(
            module=module,
            feature_key=key,
            defaults={'feature_name': key, 'is_enabled': True},
        )
    if sales:
        ModuleSettings.objects.update_or_create(
            module_name='sales',
            defaults={'description': 'sales', 'is_enabled': True},
        )


def disable_store_module():
    """Turn Store off so purchases keep landing in shop stock."""
    ModuleSettings.objects.update_or_create(
        module_name='store',
        defaults={'description': 'Store', 'is_enabled': False},
    )
