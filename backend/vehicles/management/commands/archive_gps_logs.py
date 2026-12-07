"""
Archive and prune old GPS history.

Keeps GPSLogs for a rolling 4-month (120-day) window:
  - Any GPSLog older than the cutoff is first backed up to a gzip-compressed
    CSV file under backend/gps_log_backups/, then deleted from the database.
  - Safe to re-run any time: if nothing is old enough yet, it does nothing.

Intended to run on a schedule (see deploy notes / cron), not by hand, but can
always be run manually too:

    python manage.py archive_gps_logs
    python manage.py archive_gps_logs --months 4   # override the window
    python manage.py archive_gps_logs --dry-run     # report only, no changes
"""
import csv
import gzip
from datetime import timedelta
from pathlib import Path

from django.conf import settings
from django.core.management.base import BaseCommand
from django.utils import timezone

from vehicles.models import GPSLog

BACKUP_DIR = Path(settings.BASE_DIR) / 'gps_log_backups'
CHUNK_SIZE = 5000
FIELDS = [
    'log_id', 'imei', 'latitude', 'longitude', 'speed',
    'direction', 'altitude', 'satellites', 'timestamp', 'created_at',
]


class Command(BaseCommand):
    help = 'Back up and delete GPSLog rows older than N months (default 4).'

    def add_arguments(self, parser):
        parser.add_argument('--months', type=int, default=4,
                             help='Keep this many months of GPS history (default: 4).')
        parser.add_argument('--dry-run', action='store_true',
                             help='Report what would happen without writing or deleting anything.')

    def handle(self, *args, **options):
        months = options['months']
        dry_run = options['dry_run']
        cutoff = timezone.now() - timedelta(days=30 * months)

        old_logs = GPSLog.objects.filter(timestamp__lt=cutoff).order_by('timestamp')
        total = old_logs.count()

        if total == 0:
            self.stdout.write(f'Nothing older than {cutoff:%Y-%m-%d} — nothing to archive.')
            return

        self.stdout.write(f'Found {total} GPS log rows older than {cutoff:%Y-%m-%d}.')

        if dry_run:
            self.stdout.write('Dry run — no backup written, no rows deleted.')
            return

        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        backup_path = BACKUP_DIR / f'gps_logs_backup_{timezone.now():%Y%m%d_%H%M%S}.csv.gz'

        written = 0
        with gzip.open(backup_path, 'wt', newline='', encoding='utf-8') as f:
            writer = csv.writer(f)
            writer.writerow(FIELDS)
            for log in old_logs.iterator(chunk_size=CHUNK_SIZE):
                writer.writerow([
                    log.log_id, log.imei, log.latitude, log.longitude, log.speed,
                    log.direction, log.altitude, log.satellites, log.timestamp, log.created_at,
                ])
                written += 1

        size_mb = backup_path.stat().st_size / (1024 * 1024)
        self.stdout.write(f'Backed up {written} rows to {backup_path} ({size_mb:.2f} MB compressed).')

        deleted, _ = GPSLog.objects.filter(timestamp__lt=cutoff).delete()
        self.stdout.write(self.style.SUCCESS(
            f'Deleted {deleted} GPS log rows older than {months} month(s). '
            f'Backup kept at {backup_path}.'
        ))
