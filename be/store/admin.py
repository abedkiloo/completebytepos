"""Admin registrations for warehouse Store models."""

from django.contrib import admin

from store.models import StoreMovement, StoreStock, StoreTransfer, StoreTransferLine


@admin.register(StoreStock)
class StoreStockAdmin(admin.ModelAdmin):
    """Warehouse on-hand rows."""

    list_display = ['product', 'variant', 'quantity', 'updated_at']
    search_fields = ['product__name', 'product__sku', 'variant__sku']


@admin.register(StoreMovement)
class StoreMovementAdmin(admin.ModelAdmin):
    """Warehouse ledger."""

    list_display = [
        'product', 'movement_type', 'quantity', 'stock_before', 'stock_after',
        'user', 'created_at',
    ]
    list_filter = ['movement_type', 'created_at']


class StoreTransferLineInline(admin.TabularInline):
    """Lines on a transfer document."""

    model = StoreTransferLine
    extra = 0


@admin.register(StoreTransfer)
class StoreTransferAdmin(admin.ModelAdmin):
    """Numbered Store transfer documents."""

    list_display = ['number', 'kind', 'status', 'created_by', 'created_at']
    list_filter = ['kind', 'status']
    search_fields = ['number']
    inlines = [StoreTransferLineInline]
