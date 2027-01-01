from django.db import migrations, models


def clear_placeholder_readings(apps, schema_editor):
    # No tracker reading was ever stored before this migration: every value
    # came from a hardcoded default, so none of them are worth keeping.
    apps.get_model('vehicles', 'Vehicle').objects.update(battery=None, signal=None)


class Migration(migrations.Migration):

    dependencies = [
        ('vehicles', '0016_telegram_otp_fields'),
    ]

    operations = [
        migrations.AlterField(
            model_name='vehicle',
            name='battery',
            field=models.SmallIntegerField(blank=True, db_column='Battery', null=True),
        ),
        migrations.AlterField(
            model_name='vehicle',
            name='signal',
            field=models.SmallIntegerField(blank=True, db_column='Signal', null=True),
        ),
        migrations.AddField(
            model_name='vehicle',
            name='last_seen',
            field=models.DateTimeField(blank=True, db_column='LastSeen', null=True),
        ),
        migrations.RunPython(clear_placeholder_readings, migrations.RunPython.noop),
    ]
