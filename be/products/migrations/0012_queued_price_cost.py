from django.db import migrations, models
import django.core.validators


class Migration(migrations.Migration):

    dependencies = [
        ('products', '0011_product_photos'),
    ]

    operations = [
        migrations.AddField(
            model_name='product',
            name='queued_price',
            field=models.DecimalField(
                blank=True,
                decimal_places=2,
                help_text='Selling price waiting until current shop stock finishes.',
                max_digits=10,
                null=True,
                validators=[django.core.validators.MinValueValidator(0)],
            ),
        ),
        migrations.AddField(
            model_name='product',
            name='queued_cost',
            field=models.DecimalField(
                blank=True,
                decimal_places=2,
                help_text='Cost waiting until current shop stock finishes.',
                max_digits=10,
                null=True,
                validators=[django.core.validators.MinValueValidator(0)],
            ),
        ),
        migrations.AddField(
            model_name='productvariant',
            name='queued_price',
            field=models.DecimalField(
                blank=True,
                decimal_places=2,
                help_text='Selling price waiting until this size and colour finishes.',
                max_digits=10,
                null=True,
                validators=[django.core.validators.MinValueValidator(0)],
            ),
        ),
        migrations.AddField(
            model_name='productvariant',
            name='queued_cost',
            field=models.DecimalField(
                blank=True,
                decimal_places=2,
                help_text='Cost waiting until this size and colour finishes.',
                max_digits=10,
                null=True,
                validators=[django.core.validators.MinValueValidator(0)],
            ),
        ),
    ]
