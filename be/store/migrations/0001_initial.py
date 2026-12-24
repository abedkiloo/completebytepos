# Generated manually for the Store warehouse module.

import django.core.validators
import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    initial = True

    dependencies = [
        ('products', '0011_product_photos'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name='StoreStock',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('quantity', models.IntegerField(default=0, validators=[django.core.validators.MinValueValidator(0)])),
                ('variant_key', models.IntegerField(default=0, help_text='Variant PK, or 0 when the product has no sizes. Used for uniqueness.')),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('product', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='store_stock_rows', to='products.product')),
                ('variant', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.CASCADE, related_name='store_stock_rows', to='products.productvariant')),
            ],
        ),
        migrations.CreateModel(
            name='StoreMovement',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('movement_type', models.CharField(choices=[('purchase', 'Purchase'), ('opening', 'Opening'), ('dispatch', 'Dispatch'), ('return_in', 'Return in'), ('adjustment', 'Adjustment')], max_length=20)),
                ('quantity', models.IntegerField()),
                ('unit_cost', models.DecimalField(blank=True, decimal_places=2, max_digits=10, null=True)),
                ('stock_before', models.IntegerField(blank=True, null=True)),
                ('stock_after', models.IntegerField(blank=True, null=True)),
                ('reference', models.CharField(blank=True, max_length=100)),
                ('notes', models.TextField(blank=True)),
                ('created_at', models.DateTimeField(auto_now_add=True, db_index=True)),
                ('product', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='store_movements', to='products.product')),
                ('user', models.ForeignKey(null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='store_movements', to=settings.AUTH_USER_MODEL)),
                ('variant', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.CASCADE, related_name='store_movements', to='products.productvariant')),
            ],
            options={'ordering': ['-created_at']},
        ),
        migrations.CreateModel(
            name='StoreTransfer',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('number', models.CharField(db_index=True, max_length=20, unique=True)),
                ('kind', models.CharField(choices=[('request', 'Shop request'), ('send', 'Store send'), ('return', 'Return to store')], max_length=16)),
                ('status', models.CharField(choices=[('requested', 'Requested'), ('draft', 'Draft'), ('store_counted', 'Store counted'), ('in_transit', 'In transit'), ('shop_counted', 'Shop counted'), ('return_draft', 'Return draft'), ('shop_counted_out', 'Shop counted out'), ('return_in_transit', 'Return in transit'), ('store_counted_in', 'Store counted in'), ('confirmed', 'Confirmed'), ('variance_open', 'Variance open'), ('closed', 'Closed')], db_index=True, max_length=24)),
                ('notes', models.TextField(blank=True)),
                ('store_counted_at', models.DateTimeField(blank=True, null=True)),
                ('store_approved_at', models.DateTimeField(blank=True, null=True)),
                ('shop_counted_at', models.DateTimeField(blank=True, null=True)),
                ('shop_confirmed_at', models.DateTimeField(blank=True, null=True)),
                ('settled_at', models.DateTimeField(blank=True, null=True)),
                ('created_at', models.DateTimeField(auto_now_add=True, db_index=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('created_by', models.ForeignKey(null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='store_transfers_created', to=settings.AUTH_USER_MODEL)),
                ('settled_by', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='store_transfers_settled', to=settings.AUTH_USER_MODEL)),
                ('shop_confirmed_by', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='store_transfers_shop_confirmed', to=settings.AUTH_USER_MODEL)),
                ('shop_counted_by', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='store_transfers_shop_counted', to=settings.AUTH_USER_MODEL)),
                ('store_approved_by', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='store_transfers_store_approved', to=settings.AUTH_USER_MODEL)),
                ('store_counted_by', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='store_transfers_store_counted', to=settings.AUTH_USER_MODEL)),
            ],
            options={'ordering': ['-created_at']},
        ),
        migrations.CreateModel(
            name='StoreTransferLine',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('requested_qty', models.IntegerField(default=0, validators=[django.core.validators.MinValueValidator(0)])),
                ('store_counted_qty', models.IntegerField(default=0, validators=[django.core.validators.MinValueValidator(0)])),
                ('shop_counted_qty', models.IntegerField(default=0, validators=[django.core.validators.MinValueValidator(0)])),
                ('damaged_qty', models.IntegerField(default=0, validators=[django.core.validators.MinValueValidator(0)])),
                ('notes', models.CharField(blank=True, max_length=200)),
                ('product', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='store_transfer_lines', to='products.product')),
                ('transfer', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='lines', to='store.storetransfer')),
                ('variant', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.CASCADE, related_name='store_transfer_lines', to='products.productvariant')),
            ],
        ),
        migrations.AddIndex(
            model_name='storestock',
            index=models.Index(fields=['product', 'variant'], name='store_store_product_7c0a1e_idx'),
        ),
        migrations.AddConstraint(
            model_name='storestock',
            constraint=models.UniqueConstraint(fields=('product', 'variant_key'), name='store_stock_product_variant_key_uniq'),
        ),
        migrations.AddIndex(
            model_name='storetransferline',
            index=models.Index(fields=['transfer', 'product'], name='store_store_transfe_4b2c11_idx'),
        ),
    ]
