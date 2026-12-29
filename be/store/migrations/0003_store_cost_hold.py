from django.db import migrations, models
import django.core.validators


class Migration(migrations.Migration):

    dependencies = [
        ('store', '0002_store_model_tweaks'),
    ]

    operations = [
        migrations.AddField(
            model_name='storestock',
            name='unit_cost',
            field=models.DecimalField(
                decimal_places=2,
                default=0,
                help_text='Cost of the warehouse pieces currently on hand.',
                max_digits=10,
                validators=[django.core.validators.MinValueValidator(0)],
            ),
        ),
        migrations.AddField(
            model_name='storestock',
            name='queued_cost',
            field=models.DecimalField(
                blank=True,
                decimal_places=2,
                help_text='Cost waiting until current Store quantity finishes.',
                max_digits=10,
                null=True,
                validators=[django.core.validators.MinValueValidator(0)],
            ),
        ),
    ]
