from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):

    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
        ('expenses', '0008_expense_is_claim'),
    ]

    operations = [
        migrations.AlterField(
            model_name='expense',
            name='status',
            field=models.CharField(
                choices=[
                    ('pending', 'Pending'),
                    ('pending_admin', 'Pending admin'),
                    ('approved', 'Approved'),
                    ('rejected', 'Rejected'),
                    ('paid', 'Paid'),
                    ('voided', 'Voided'),
                ],
                default='pending',
                max_length=20,
            ),
        ),
        migrations.AddField(
            model_name='expense',
            name='manager_approved_by',
            field=models.ForeignKey(
                blank=True,
                help_text='Manager/director who first accepted an employee claim (before admin).',
                null=True,
                on_delete=django.db.models.deletion.SET_NULL,
                related_name='expenses_manager_approved',
                to=settings.AUTH_USER_MODEL,
            ),
        ),
        migrations.AlterField(
            model_name='expense',
            name='is_claim',
            field=models.BooleanField(
                db_index=True,
                default=False,
                help_text=(
                    'True when an employee claimed this spend. A manager accepts first '
                    '(pending_admin); an admin/super admin must then approve before it '
                    'counts as an expense.'
                ),
            ),
        ),
    ]
