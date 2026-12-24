"""Django app config for the warehouse Store module."""

from django.apps import AppConfig


class StoreConfig(AppConfig):
    """Register the ``store`` app."""

    default_auto_field = 'django.db.models.BigAutoField'
    name = 'store'
    verbose_name = 'Store warehouse'
