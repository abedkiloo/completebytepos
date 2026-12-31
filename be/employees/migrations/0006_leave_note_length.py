"""Raise leave staff and manager notes from 300 to 1000 characters."""

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('employees', '0005_leave_request'),
    ]

    operations = [
        migrations.AlterField(
            model_name='leaverequest',
            name='note',
            field=models.CharField(blank=True, max_length=1000),
        ),
        migrations.AlterField(
            model_name='leaverequest',
            name='decision_note',
            field=models.CharField(blank=True, max_length=1000),
        ),
    ]
