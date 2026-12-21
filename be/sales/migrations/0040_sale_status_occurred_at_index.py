"""Speed posted-sale year scans used by appraisals team/me aggregations."""

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('sales', '0039_call_day_claim_called_at'),
    ]

    operations = [
        migrations.AddIndex(
            model_name='sale',
            index=models.Index(
                fields=['status', 'occurred_at'],
                name='sales_sale_status_occurred_idx',
            ),
        ),
    ]
