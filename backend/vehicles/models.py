from django.db import models
from django.contrib.auth.hashers import make_password, check_password, identify_hasher


class Vehicle(models.Model):
    vehicle_id = models.AutoField(primary_key=True, db_column='VehicleID')
    imei       = models.CharField(max_length=15, unique=True, null=True, blank=True, db_column='IMEI')
    name       = models.CharField(max_length=100, db_column='Name')
    type       = models.CharField(max_length=20,  db_column='Type',   default='car')
    plate      = models.CharField(max_length=20,  db_column='Plate',  default='')
    brand      = models.CharField(max_length=100, db_column='Brand',  default='')
    model      = models.CharField(max_length=100, db_column='Model',  default='')
    color      = models.CharField(max_length=40,  db_column='Color',  default='', blank=True)
    location   = models.CharField(max_length=150, db_column='Location', default='', blank=True)
    distance_unit = models.CharField(max_length=10, db_column='DistanceUnit', default='Km', blank=True)
    fuel_type  = models.CharField(max_length=20,  db_column='FuelType', default='Diesel', blank=True)
    notes      = models.TextField(db_column='Notes', default='', blank=True)
    photo      = models.TextField(db_column='Photo', null=True, blank=True)  # base64 data-URL, kept small client-side
    owner = models.CharField(max_length=100, db_column='Owner', default='Unassigned', blank=True)
    # Free-text fleet group/folder (e.g. "Delivery", "Staff Cars") so vehicles
    # can be organized in the sidebar the way Traccar groups its objects list.
    group = models.CharField(max_length=100, db_column='GroupName', default='Ungrouped', blank=True)
    status     = models.CharField(max_length=20,  db_column='Status', default='parked')
    status_since = models.DateTimeField(null=True, blank=True, db_column='StatusSince')
    # Scratch bookkeeping for the receive-gps grace-period logic: the moment
    # speed first dropped to/below the stopped threshold, so a vehicle only
    # flips to 'stopped' after holding a low speed for a sustained stretch
    # (e.g. 1 minute) instead of on every single slow GPS ping (red light,
    # sharp turn, traffic). Cleared once the vehicle is confirmed stopped
    # or speeds back up.
    slow_since = models.DateTimeField(null=True, blank=True, db_column='SlowSince')
    # Reported by the tracker's own heartbeat. NULL means "never reported" --
    # the UI shows a dash rather than an invented reading.
    battery    = models.SmallIntegerField(null=True, blank=True, db_column='Battery')  # percent
    signal     = models.SmallIntegerField(null=True, blank=True, db_column='Signal')   # GT06 GSM level, 0-4
    # Last time the tracker contacted the server at all (login, heartbeat or
    # GPS). A parked tracker keeps sending heartbeats without new GPS fixes.
    last_seen  = models.DateTimeField(null=True, blank=True, db_column='LastSeen')
    created_at = models.DateTimeField(auto_now_add=True, db_column='CreatedAt')
    updated_at = models.DateTimeField(auto_now=True,     db_column='UpdatedAt')

    class Meta:
        db_table = 'Vehicles'

    def __str__(self):
        return f"{self.name} ({self.imei})"

    @property
    def latest_log(self):
        return GPSLog.objects.filter(imei=self.imei).order_by('-timestamp').first()


class GPSLog(models.Model):
    log_id     = models.BigAutoField(primary_key=True, db_column='LogID')
    imei       = models.CharField(max_length=15, db_column='IMEI')
    latitude   = models.DecimalField(max_digits=10, decimal_places=8, db_column='Latitude')
    longitude  = models.DecimalField(max_digits=11, decimal_places=8, db_column='Longitude')
    speed      = models.FloatField(default=0, db_column='Speed')
    direction  = models.FloatField(default=0, db_column='Direction')
    altitude   = models.FloatField(default=0, db_column='Altitude')
    satellites = models.SmallIntegerField(default=0, db_column='Satellites')
    timestamp  = models.DateTimeField(db_column='Timestamp')
    created_at = models.DateTimeField(auto_now_add=True, db_column='CreatedAt')

    class Meta:
        db_table = 'GPSLogs'
        ordering = ['-timestamp']


class Driver(models.Model):
    driver_id      = models.AutoField(primary_key=True, db_column='DriverID')
    name           = models.CharField(max_length=100, db_column='Name')
    phone          = models.CharField(max_length=20,  db_column='Phone',   default='')
    license        = models.CharField(max_length=50,  db_column='License', default='')
    license_expiry = models.DateField(null=True, blank=True, db_column='LicenseExpiry')
    vehicle        = models.CharField(max_length=100, db_column='Vehicle', default='Unassigned')
    status         = models.CharField(max_length=20,  db_column='Status',  default='active')
    created_at     = models.DateTimeField(auto_now_add=True, db_column='CreatedAt')
    updated_at     = models.DateTimeField(auto_now=True,     db_column='UpdatedAt')

    class Meta:
        db_table = 'Drivers'
        ordering = ['name']


class Alert(models.Model):
    alert_id    = models.AutoField(primary_key=True, db_column='AlertID')
    type        = models.CharField(max_length=50,  db_column='Type')
    vehicle     = models.CharField(max_length=100, db_column='Vehicle',     default='')
    imei        = models.CharField(max_length=15,  db_column='IMEI',        default='')
    alert_time  = models.DateTimeField(auto_now_add=True, db_column='AlertTime')
    location    = models.CharField(max_length=200, db_column='Location',    default='')
    speed       = models.FloatField(null=True, blank=True, db_column='Speed')
    status      = models.CharField(max_length=20,  db_column='Status',      default='unread')
    description = models.TextField(db_column='Description', default='')
    created_at  = models.DateTimeField(auto_now_add=True, db_column='CreatedAt')

    class Meta:
        db_table = 'Alerts'
        ordering = ['-alert_time']


class GPSDevice(models.Model):
    device_id       = models.AutoField(primary_key=True, db_column='DeviceID')
    imei            = models.CharField(max_length=15, unique=True, db_column='IMEI')
    model           = models.CharField(max_length=100, db_column='Model',          default='')
    sim_number      = models.CharField(max_length=20,  db_column='SIMNumber',      default='')
    vehicle         = models.CharField(max_length=100, db_column='Vehicle',        default='Unassigned')
    gps_status      = models.CharField(max_length=20,  db_column='GPSStatus',      default='offline')
    last_connection = models.CharField(max_length=50,  db_column='LastConnection', default='')
    last_update     = models.CharField(max_length=50,  db_column='LastUpdate',     default='')
    protocol        = models.CharField(max_length=50,  db_column='Protocol',       default='GT06')
    created_at      = models.DateTimeField(auto_now_add=True, db_column='CreatedAt')

    class Meta:
        db_table = 'GPSDevices'


class Client(models.Model):
    client_id   = models.AutoField(primary_key=True, db_column='ClientID')
    name        = models.CharField(max_length=100, db_column='Name')
    username    = models.CharField(max_length=50, unique=True, db_column='Username')
    email       = models.CharField(max_length=200, db_column='Email')
    password    = models.CharField(max_length=255, db_column='Password')
    role        = models.CharField(max_length=20,  db_column='Role',        default='staff')
    status      = models.CharField(max_length=20,  db_column='Status',      default='active')
    permissions = models.TextField(db_column='Permissions', default='[]')
    # Restricts this user to one Vehicle group (the same free-text group a
    # vehicle is tagged with on the Vehicles/GPS Devices pages) -- blank
    # means unrestricted, see every group. Admins always see every group
    # regardless of this value (enforced in the login response below).
    vehicle_group = models.CharField(max_length=255, db_column='VehicleGroup', default='', blank=True)  # comma-separated list of groups
    last_login  = models.CharField(max_length=50,  db_column='LastLogin',   default='Never')
    created_at  = models.DateTimeField(auto_now_add=True, db_column='CreatedAt')

    # ── Login security ──────────────────────────────────────────
    # Issued on a successful /clients/login/ call and sent back on every
    # later request as `Authorization: Token <auth_token>` (see
    # vehicles/auth.py) -- the API used to accept every request with no
    # credential at all, so this is what actually locks it down now.
    # Cleared (regenerated) on every fresh login, so an old token from a
    # previous device/browser stops working once a new one is issued.
    auth_token = models.CharField(max_length=64, unique=True, null=True, blank=True, db_column='AuthToken')

    # ── Per-user request limit ──────────────────────────────────
    # Set by an admin on the Add/Edit User form. `request_limit` of None
    # (or 0) means unlimited. The window resets itself the first time it's
    # checked after `request_count_reset_at` has passed -- see
    # vehicles/throttling.py for the enforcement side. Admin accounts are
    # always exempt regardless of what's stored here (enforced in the
    # throttle, same convention as the vehicle_group restriction above).
    REQUEST_LIMIT_PERIODS = [('day', 'Day'), ('month', 'Month'), ('year', 'Year')]
    request_limit         = models.PositiveIntegerField(null=True, blank=True, db_column='RequestLimit')
    request_limit_period  = models.CharField(max_length=10, choices=REQUEST_LIMIT_PERIODS, default='month', db_column='RequestLimitPeriod')
    request_count         = models.PositiveIntegerField(default=0, db_column='RequestCount')
    request_count_reset_at = models.DateTimeField(null=True, blank=True, db_column='RequestCountResetAt')

    # ── Telegram OTP login ────────────────────────────────────────
    # phone_number is set by an admin on the Add/Edit User form (the
    # user's real Telegram-registered number). telegram_chat_id starts
    # empty and is only filled in once that person actually opens the
    # bot in Telegram and shares their contact -- Telegram bots can't
    # message a phone number directly, only a chat that's already been
    # opened with them. Until telegram_chat_id is set, OTP login for
    # that account can't work yet (see client_login in views.py).
    phone_number     = models.CharField(max_length=30, db_column='PhoneNumber', default='', blank=True)
    telegram_chat_id = models.CharField(max_length=40, db_column='TelegramChatId', null=True, blank=True)
    otp_code         = models.CharField(max_length=10, db_column='OtpCode', null=True, blank=True)
    otp_expires_at   = models.DateTimeField(db_column='OtpExpiresAt', null=True, blank=True)

    class Meta:
        db_table = 'Clients'

    # ── Password helpers ─────────────────────────────────────────
    # Client.password used to be stored and compared as plain text. These
    # wrap Django's own salted-hash machinery (the same one auth.User uses)
    # so new/changed passwords are always hashed going forward, while
    # `verify_password` still accepts an old, not-yet-migrated plaintext
    # value on its way in (see client_login in views.py, which re-hashes
    # it the moment that happens).
    def set_password(self, raw_password):
        self.password = make_password(raw_password)

    def verify_password(self, raw_password):
        try:
            identify_hasher(self.password)
        except ValueError:
            # Not a recognised hash format -- a legacy plaintext row from
            # before this field was hashed. Compare directly.
            return self.password == raw_password
        return check_password(raw_password, self.password)

    # ── OTP helpers ───────────────────────────────────────────────
    OTP_VALID_MINUTES = 5

    def generate_otp(self):
        """Create a fresh 6-digit code, valid for OTP_VALID_MINUTES, and
        save it. Returns the plain code so the caller can send it."""
        import secrets as _secrets
        from django.utils import timezone as _timezone
        import datetime as _datetime
        code = f'{_secrets.randbelow(1_000_000):06d}'
        self.otp_code = code
        self.otp_expires_at = _timezone.now() + _datetime.timedelta(minutes=self.OTP_VALID_MINUTES)
        self.save(update_fields=['otp_code', 'otp_expires_at'])
        return code

    def verify_otp(self, code):
        """Check the code and, win or lose, consume it -- a code can only
        ever be tried successfully once, and a wrong guess doesn't leave
        the real one guessable by retrying."""
        from django.utils import timezone as _timezone
        valid = bool(
            self.otp_code and code and self.otp_code == str(code).strip()
            and self.otp_expires_at and _timezone.now() <= self.otp_expires_at
        )
        self.otp_code = None
        self.otp_expires_at = None
        self.save(update_fields=['otp_code', 'otp_expires_at'])
        return valid


class Geofence(models.Model):
    geofence_id = models.AutoField(primary_key=True, db_column='GeofenceID')
    name        = models.CharField(max_length=100, db_column='Name')
    type        = models.CharField(max_length=20,  db_column='Type',        default='circle')
    center_lat  = models.DecimalField(max_digits=10, decimal_places=8, null=True, blank=True, db_column='CenterLat')
    center_lng  = models.DecimalField(max_digits=11, decimal_places=8, null=True, blank=True, db_column='CenterLng')
    radius      = models.FloatField(default=500, db_column='Radius')
    coordinates = models.TextField(db_column='Coordinates', default='[]')
    enabled     = models.BooleanField(default=True,  db_column='Enabled')
    alert_entry = models.BooleanField(default=True,  db_column='AlertEntry')
    alert_exit  = models.BooleanField(default=True,  db_column='AlertExit')
    created_at  = models.DateTimeField(auto_now_add=True, db_column='CreatedAt')

    class Meta:
        db_table = 'Geofences'

from django.db import models

class MaintenanceLog(models.Model):
    SERVICE_TYPES = [
        ('Oil Change',      'Oil Change'),
        ('Tire Rotation',   'Tire Rotation'),
        ('Tire Replacement','Tire Replacement'),
        ('Brake Service',   'Brake Service'),
        ('Air Filter',      'Air Filter'),
        ('Spark Plugs',     'Spark Plugs'),
        ('Battery',         'Battery'),
        ('Transmission',    'Transmission'),
        ('Cooling System',  'Cooling System'),
        ('AC Service',      'AC Service'),
        ('Inspection',      'Inspection'),
        ('Other',           'Other'),
    ]
    STATUS = [
        ('completed', 'Completed'),
        ('scheduled', 'Scheduled'),
        ('overdue',   'Overdue'),
    ]
    log_id          = models.AutoField(primary_key=True)
    vehicle_id      = models.IntegerField()
    vehicle_name    = models.CharField(max_length=100)
    # TextField (not CharField) — with ~45 possible service types now, selecting many at once
    # could produce a comma-joined string longer than a fixed max_length would safely hold.
    service_type    = models.TextField()
    date            = models.DateField()
    odometer        = models.IntegerField(default=0)
    cost            = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    technician      = models.CharField(max_length=100, blank=True)
    notes           = models.TextField(blank=True)
    next_date       = models.DateField(null=True, blank=True)
    next_odometer   = models.IntegerField(null=True, blank=True)
    status          = models.CharField(max_length=20, choices=STATUS, default='completed')
    created_at      = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table  = 'MaintenanceLogs'
        ordering  = ['-date']

class FuelLog(models.Model):
    FUEL_TYPES = [
        ('Gasoline', 'Gasoline'),
        ('Diesel',   'Diesel'),
        ('Electric', 'Electric'),
    ]
    log_id               = models.AutoField(primary_key=True)
    vehicle_id           = models.IntegerField()
    vehicle_name         = models.CharField(max_length=100)
    date                 = models.DateField()
    liters               = models.DecimalField(max_digits=8, decimal_places=2)
    cost_per_liter       = models.DecimalField(max_digits=8, decimal_places=3)
    total_cost           = models.DecimalField(max_digits=10, decimal_places=2)
    odometer             = models.IntegerField()
    distance_since_last  = models.IntegerField(default=0)
    fuel_type            = models.CharField(max_length=20, choices=FUEL_TYPES, default='Gasoline')
    station              = models.CharField(max_length=100, blank=True)
    full_tank            = models.BooleanField(default=True)
    notes                = models.TextField(blank=True)
    created_at           = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'FuelLogs'
        ordering = ['-date']

class SparePart(models.Model):
    CATEGORIES = [
        ('Engine',      'Engine'),
        ('Brakes',      'Brakes'),
        ('Tires',       'Tires'),
        ('Electrical',  'Electrical'),
        ('Body',        'Body'),
        ('Filters',     'Filters'),
        ('Fluids',      'Fluids'),
        ('Other',       'Other'),
    ]
    part_id       = models.AutoField(primary_key=True)
    name          = models.CharField(max_length=150)
    part_number   = models.CharField(max_length=100, blank=True)
    category      = models.CharField(max_length=20, choices=CATEGORIES, default='Other')
    unit          = models.CharField(max_length=20, default='pcs')
    quantity      = models.IntegerField(default=0)
    reorder_level = models.IntegerField(default=0)
    unit_price    = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    supplier      = models.CharField(max_length=150, blank=True)
    location      = models.CharField(max_length=100, blank=True)
    notes         = models.TextField(blank=True)
    created_at    = models.DateTimeField(auto_now_add=True)
    updated_at    = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'SpareParts'
        ordering = ['name']

    def __str__(self):
        return self.name


class StockMovement(models.Model):
    MOVEMENT_TYPES = [
        ('in',  'Stock In'),
        ('out', 'Stock Out'),
    ]
    movement_id   = models.AutoField(primary_key=True)
    part          = models.ForeignKey(SparePart, on_delete=models.CASCADE, related_name='movements')
    movement_type = models.CharField(max_length=10, choices=MOVEMENT_TYPES)
    quantity      = models.IntegerField()
    vehicle_name  = models.CharField(max_length=100, blank=True)
    date          = models.DateField()
    reference     = models.CharField(max_length=150, blank=True)
    notes         = models.TextField(blank=True)
    created_at    = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'StockMovements'
        ordering = ['-date', '-movement_id']


class VehicleDocument(models.Model):
    DOC_TYPES = [
        ('insurance',   'Insurance'),
        ('road_tax',    'Road Tax'),
        ('inspection',  'Inspection'),
        ('registration','Registration'),
        ('permit',      'Permit'),
        ('other',       'Other'),
    ]
    document_id    = models.AutoField(primary_key=True)
    vehicle_name    = models.CharField(max_length=100)
    doc_type        = models.CharField(max_length=20, choices=DOC_TYPES, default='other')
    document_number = models.CharField(max_length=100, blank=True)
    issuer          = models.CharField(max_length=150, blank=True)
    issue_date      = models.DateField(null=True, blank=True)
    expiry_date     = models.DateField()
    cost            = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    notes           = models.TextField(blank=True)
    created_at      = models.DateTimeField(auto_now_add=True)
    updated_at      = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'VehicleDocuments'
        ordering = ['expiry_date']


class Expense(models.Model):
    CATEGORIES = [
        ('repair',   'Repair'),
        ('parts',    'Parts'),
        ('fuel',     'Fuel'),
        ('insurance','Insurance'),
        ('document', 'Document/Permit'),
        ('fine',     'Fine'),
        ('other',    'Other'),
    ]
    expense_id   = models.AutoField(primary_key=True)
    vehicle_name = models.CharField(max_length=100, blank=True)
    category     = models.CharField(max_length=20, choices=CATEGORIES, default='other')
    amount       = models.DecimalField(max_digits=10, decimal_places=2)
    date         = models.DateField()
    description  = models.CharField(max_length=255, blank=True)
    receipt_no   = models.CharField(max_length=100, blank=True)
    notes        = models.TextField(blank=True)
    created_at   = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'Expenses'
        ordering = ['-date']


class CustomReportType(models.Model):
    """A user-created report "type" in the Reports page (e.g. a saved set
    of export columns under a custom name like "Test3"). Previously kept
    only in browser localStorage -- moved here so it's shared across
    everyone using the fleet, not just whoever created it on their own
    computer."""
    key        = models.CharField(max_length=120, unique=True)
    label      = models.CharField(max_length=150)
    columns    = models.JSONField(default=list, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'CustomReportTypes'
        ordering = ['created_at']


class SavedReport(models.Model):
    """A report created on the Reports page -- what it covers (devices,
    date range, columns) plus, for a scheduled report, when it should
    run. Previously kept only in browser localStorage -- moved here so a
    report one person builds is visible to everyone else on the fleet,
    and survives clearing browser data."""
    title        = models.CharField(max_length=200)
    type         = models.CharField(max_length=120)
    type_label   = models.CharField(max_length=150, blank=True)
    format       = models.CharField(max_length=10)  # html | xlsx | pdf
    devices      = models.JSONField(default=list, blank=True)   # vehicle ids
    device_count = models.IntegerField(default=0)
    date_from    = models.CharField(max_length=10)  # YYYY-MM-DD
    date_to      = models.CharField(max_length=10)  # YYYY-MM-DD
    speed_limit  = models.IntegerField(default=0)
    stops        = models.CharField(max_length=20, default='all')
    metas        = models.CharField(max_length=20, default='none')
    skip_blank   = models.BooleanField(default=False)
    columns      = models.JSONField(default=list, blank=True)
    schedule     = models.JSONField(null=True, blank=True)
    created_at   = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'SavedReports'
        ordering = ['-created_at']
