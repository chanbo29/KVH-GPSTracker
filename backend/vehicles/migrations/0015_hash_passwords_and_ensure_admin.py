# Data migration -- part of the login-security fix.
#
# 1. Every existing Client.password that is still plain text (everything
#    before this migration) gets hashed in place with Django's salted
#    hasher. Nobody's actual password changes -- they type the exact same
#    thing to log in -- it's just no longer stored or ever transmitted
#    back out in a form anyone can read directly off the database.
#
# 2. If no 'admin' Client row exists yet, one is created with the same
#    admin / admin1234 credentials the app's frontend used to accept as a
#    hardcoded bypass (see App.jsx) -- that bypass is removed as part of
#    this same security pass, so a real DB-backed admin account has to
#    exist before it goes, or nobody could sign in at all. Change this
#    password immediately after deploying (Users page -> edit the admin
#    account) -- this migration only guarantees *an* admin account exists,
#    it doesn't pick a good long-term password for you.
from django.contrib.auth.hashers import make_password, identify_hasher
from django.db import migrations


def hash_existing_passwords(apps, schema_editor):
    Client = apps.get_model('vehicles', 'Client')
    for client in Client.objects.all():
        try:
            identify_hasher(client.password)
            continue  # already hashed (migration re-run, or already migrated)
        except ValueError:
            pass
        client.password = make_password(client.password)
        client.save(update_fields=['password'])

    if not Client.objects.filter(username='admin').exists():
        Client.objects.create(
            name='Admin',
            username='admin',
            email='',
            password=make_password('admin1234'),
            role='admin',
            status='active',
            permissions='[]',  # client_login() always grants admins full access regardless of this field
            last_login='Never',
        )


def noop_reverse(apps, schema_editor):
    # Hashing isn't reversible (and there's nothing useful to undo for the
    # admin-row creation either) -- this migration only ever moves forward.
    pass


class Migration(migrations.Migration):

    dependencies = [
        ('vehicles', '0014_client_security_fields'),
    ]

    operations = [
        migrations.RunPython(hash_existing_passwords, noop_reverse),
    ]
