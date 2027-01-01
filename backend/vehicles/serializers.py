import json
import datetime
from django.utils import timezone
from rest_framework import serializers
from .models import Vehicle, GPSLog, Driver, Alert, GPSDevice, Client, Geofence

# A vehicle with no GPS ping in this long is reported as 'offline' to the
# frontend regardless of whatever moving/stopped value is stored on it --
# that stored value only reflects the last ping it DID send, so without a
# freshness check a device that lost power mid-drive would show as
# permanently 'moving' forever.
OFFLINE_TIMEOUT_MINUTES = 10

# A vehicle still flagged 'moving' in the DB that hasn't sent a single new
# GPS fix in this long almost certainly isn't actually still moving at its
# last reported speed -- a moving GT06 tracker reports every few seconds,
# so a silence this long means it stopped (or lost signal) right after that
# last fix, not that it's still cruising at 21kph a while later. Kept short
# (not the full OFFLINE_TIMEOUT_MINUTES) so Live Tracking's 5s auto-sync
# reflects an actual stop near real time. The default device report
# interval is 10s (see GPS Devices' SMS config) -- 10s here raced against
# that and flipped a genuinely still-moving vehicle to amber/Stopped for a
# moment every single cycle, right before its next on-time fix arrived.
# Set above the report interval with a buffer for normal network jitter.
MOVING_STALE_SECONDS = 25


class GPSLogSerializer(serializers.ModelSerializer):
    class Meta:
        model  = GPSLog
        fields = ['log_id', 'latitude', 'longitude', 'speed',
                  'direction', 'altitude', 'satellites', 'timestamp']


class VehicleSerializer(serializers.ModelSerializer):
    lat         = serializers.SerializerMethodField()
    lng         = serializers.SerializerMethodField()
    speed       = serializers.SerializerMethodField()
    last_update = serializers.SerializerMethodField()
    status_since = serializers.SerializerMethodField()
    live_status = serializers.SerializerMethodField()

    class Meta:
        model  = Vehicle
        fields = ['vehicle_id', 'imei', 'name', 'type', 'plate',
                  'brand', 'model', 'color', 'location', 'distance_unit',
                  'fuel_type', 'notes', 'photo',
                  'owner', 'group', 'status', 'live_status', 'battery', 'signal', 'last_seen',
                  'lat', 'lng', 'speed', 'last_update', 'status_since',
                  'created_at', 'updated_at']
        # battery/signal/last_seen only ever come from the tracker itself.
        read_only_fields = ['vehicle_id', 'created_at', 'updated_at',
                            'battery', 'signal', 'last_seen',
                            'lat', 'lng', 'speed', 'last_update', 'status_since', 'live_status']
        extra_kwargs = {
            'imei':    { 'required': False, 'allow_null': True, 'allow_blank': True, 'default': None },
            'brand':   { 'required': False, 'default': '',            'allow_blank': True },
            'model':   { 'required': False, 'default': '',            'allow_blank': True },
            'color':   { 'required': False, 'default': '',            'allow_blank': True },
            'location':{ 'required': False, 'default': '',            'allow_blank': True },
            'distance_unit': { 'required': False, 'default': 'Km',    'allow_blank': True },
            'fuel_type':     { 'required': False, 'default': 'Diesel','allow_blank': True },
            'notes':   { 'required': False, 'default': '',            'allow_blank': True },
            'photo':   { 'required': False, 'allow_null': True,       'allow_blank': True, 'default': None },
            'owner':   { 'required': False, 'default': 'Unassigned',  'allow_blank': True },
            'status':  { 'required': False, 'default': 'parked'},
            'type':    { 'required': False, 'default': 'car'   },
            'plate':   { 'required': False, 'default': '',      'allow_blank': True },
        }

    def validate_imei(self, value):
        # A vehicle created without a GPS device submits imei:"" — treat that the
        # same as "no imei" (None) so it doesn't collide with other device-less
        # vehicles under the column's unique constraint.
        return value or None

    def get_lat(self, obj):
        log = obj.latest_log
        return float(log.latitude) if log else None

    def get_lng(self, obj):
        log = obj.latest_log
        return float(log.longitude) if log else None

    def get_speed(self, obj):
        # Show 0 once the vehicle isn't actually considered 'moving' --
        # otherwise a vehicle that was last seen doing 13km/h, then went
        # quiet, keeps displaying that stale non-zero speed forever even
        # though live_status has already reclassified it as stopped/
        # stopped_long/offline.
        log = obj.latest_log
        if not log:
            return 0
        return log.speed if self._live_status(obj) == 'moving' else 0

    def get_last_update(self, obj):
        log = obj.latest_log
        return log.timestamp.isoformat() if log else None

    def _live_status_and_since(self, obj):
        # Authoritative status + "stopped/silent since" timestamp for
        # display, computed together since they're reclassified together.
        # A vehicle that has never sent a single GPS fix is 'offline' (grey).
        log = obj.latest_log
        if not log:
            return 'offline', None
        elapsed = timezone.now() - log.timestamp
        if elapsed <= datetime.timedelta(minutes=OFFLINE_TIMEOUT_MINUTES):
            if obj.status == 'moving':
                # Trust receive_gps()'s own debounced moving/stopped call
                # here -- it already requires a low-speed reading to hold
                # for STOP_GRACE_SECONDS before flipping the stored status,
                # specifically so a single noisy/zero fix doesn't flicker
                # the display. Re-overriding that from a single log's speed
                # here would undo that debounce. The only thing this layer
                # still needs to catch is genuine silence -- no new fix at
                # all for a while despite still being flagged moving.
                if elapsed >= datetime.timedelta(seconds=MOVING_STALE_SECONDS):
                    return 'stopped', log.timestamp.isoformat()
                return 'moving', (obj.status_since.isoformat() if obj.status_since else None)
            return obj.status, (obj.status_since.isoformat() if obj.status_since else None)
        # Once its last fix is older than OFFLINE_TIMEOUT_MINUTES we stop
        # trusting the stored moving/stopped value entirely (a device that
        # lost power mid-drive would otherwise show as permanently 'moving'
        # forever) and instead color it purely by how long it's actually
        # been silent: amber up to 24h, escalating to red beyond that -- no
        # separate dead-grey tier for merely being stale. "Stale" here
        # always means measuring the duration from the last GPS ping itself,
        # since the stored status_since may be from a much older transition,
        # or never set at all.
        if elapsed >= datetime.timedelta(hours=24):
            return 'stopped_long', log.timestamp.isoformat()
        return 'stopped', log.timestamp.isoformat()

    def _live_status(self, obj):
        return self._live_status_and_since(obj)[0]

    def get_live_status(self, obj):
        return self._live_status_and_since(obj)[0]

    def get_status_since(self, obj):
        return self._live_status_and_since(obj)[1]


class ReceiveGPSSerializer(serializers.Serializer):
    imei       = serializers.CharField(max_length=15)
    latitude   = serializers.FloatField()
    longitude  = serializers.FloatField()
    speed      = serializers.FloatField(default=0)
    direction  = serializers.FloatField(default=0)
    altitude   = serializers.FloatField(default=0)
    satellites = serializers.IntegerField(default=0)
    # No defaults: GT06 GPS packets don't carry these, and a default here
    # would overwrite the real heartbeat reading on every single fix.
    battery    = serializers.IntegerField(required=False, allow_null=True, min_value=0, max_value=100)
    signal     = serializers.IntegerField(required=False, allow_null=True, min_value=0, max_value=4)
    # The device's own GPS fix time ("YYYY-MM-DD HH:MM:SS", UTC, from the
    # GT06 packet) -- optional so older/other senders without it still work.
    # Without this, every point (including a multi-day backlog dumped on
    # reconnect) got stamped with the server's receipt time, making stale
    # replayed history look like a live position update.
    timestamp  = serializers.CharField(max_length=32, required=False, allow_blank=True, allow_null=True)


class DeviceStatusSerializer(serializers.Serializer):
    imei    = serializers.CharField(max_length=15)
    status  = serializers.CharField(max_length=20, required=False)
    battery = serializers.IntegerField(required=False, allow_null=True, min_value=0, max_value=100)
    signal  = serializers.IntegerField(required=False, allow_null=True, min_value=0, max_value=4)


class DriverSerializer(serializers.ModelSerializer):
    class Meta:
        model  = Driver
        fields = ['driver_id', 'name', 'phone', 'license',
                  'license_expiry', 'vehicle', 'status', 'created_at']
        read_only_fields = ['driver_id', 'created_at']
        extra_kwargs = {
            'phone':          { 'required': False, 'default': '',            'allow_blank': True },
            'license':        { 'required': False, 'default': '',            'allow_blank': True },
            'license_expiry': { 'required': False, 'allow_null': True,       'default': None     },
            'vehicle':        { 'required': False, 'default': 'Unassigned',  'allow_blank': True },
            'status':         { 'required': False, 'default': 'active',      'allow_blank': True },
        }
class AlertSerializer(serializers.ModelSerializer):
    class Meta:
        model  = Alert
        fields = ['alert_id', 'type', 'vehicle', 'imei', 'alert_time',
                  'location', 'speed', 'status', 'description', 'created_at']
        read_only_fields = ['alert_id', 'alert_time', 'created_at']
        extra_kwargs = {
            'vehicle':     { 'required': False, 'default': ''      },
            'imei':        { 'required': False, 'default': ''      },
            'location':    { 'required': False, 'default': ''      },
            'speed':       { 'required': False, 'allow_null': True },
            'status':      { 'required': False, 'default': 'unread'},
            'description': { 'required': False, 'default': ''      },
        }


class GPSDeviceSerializer(serializers.ModelSerializer):
    class Meta:
        model  = GPSDevice
        fields = ['device_id', 'imei', 'model', 'sim_number', 'vehicle',
                  'gps_status', 'last_connection', 'last_update',
                  'protocol', 'created_at']
        read_only_fields = ['device_id', 'created_at']
        extra_kwargs = {
            'model':           { 'required': False, 'default': '',           'allow_blank': True },
            'sim_number':      { 'required': False, 'default': '',           'allow_blank': True },
            'vehicle':         { 'required': False, 'default': 'Unassigned', 'allow_blank': True },
            'gps_status':      { 'required': False, 'default': 'offline',    'allow_blank': True },
            'last_connection': { 'required': False, 'default': '',           'allow_blank': True },
            'last_update':     { 'required': False, 'default': '',           'allow_blank': True },
            'protocol':        { 'required': False, 'default': 'GT06',       'allow_blank': True },
        }

class ClientSerializer(serializers.ModelSerializer):
    permissions = serializers.SerializerMethodField()
    # Never expose the raw telegram_chat_id (it's an internal messaging
    # address, not something the UI needs) or otp_code/otp_expires_at (a
    # live code, even expired, has no business leaving the server) --
    # just whether this account has completed the Telegram link or not.
    telegram_linked = serializers.SerializerMethodField()

    class Meta:
        model  = Client
        fields = ['client_id', 'name', 'username', 'email', 'password',
                  'role', 'status', 'permissions', 'vehicle_group', 'last_login', 'created_at',
                  'request_limit', 'request_limit_period', 'request_count', 'request_count_reset_at',
                  'phone_number', 'telegram_linked']
        read_only_fields = ['client_id', 'created_at', 'request_count', 'request_count_reset_at', 'telegram_linked']
        extra_kwargs = {
            # write_only: a saved (hashed) password is never sent back out in
            # a GET response -- ClientViewSet.create/update handle hashing
            # and writing it themselves, this serializer never writes it.
            'password':   { 'required': False, 'default': '', 'allow_blank': True, 'write_only': True },
            'role':       { 'required': False, 'default': 'staff'  },
            'status':     { 'required': False, 'default': 'active' },
            'last_login': { 'required': False, 'default': 'Never'  },
            'email':      { 'required': False, 'default': '',      'allow_blank': True },
            'vehicle_group': { 'required': False, 'default': '',   'allow_blank': True },
            'request_limit': { 'required': False, 'allow_null': True },
            'request_limit_period': { 'required': False, 'default': 'month' },
            'phone_number': { 'required': False, 'default': '',   'allow_blank': True },
        }

    def get_permissions(self, obj):
        try:
            result = json.loads(obj.permissions)
            return result if isinstance(result, list) else []
        except Exception:
            return []

    def get_telegram_linked(self, obj):
        return bool(obj.telegram_chat_id)

    def to_internal_value(self, data):
        data = data.copy()
        if 'permissions' in data:
            perms = data['permissions']
            if isinstance(perms, list):
                data['permissions'] = json.dumps(perms)
            elif isinstance(perms, str):
                try:
                    json.loads(perms)
                except Exception:
                    data['permissions'] = '[]'
            else:
                data['permissions'] = '[]'
        else:
            data['permissions'] = '[]'
        return super().to_internal_value(data)

    def update(self, instance, validated_data):
        if 'password' in validated_data and not validated_data['password']:
            validated_data.pop('password')
        return super().update(instance, validated_data)

    def create(self, validated_data):
        if 'permissions' not in validated_data:
            validated_data['permissions'] = '[]'
        return super().create(validated_data)


class GeofenceSerializer(serializers.ModelSerializer):
    center      = serializers.SerializerMethodField()
    coordinates = serializers.SerializerMethodField()

    class Meta:
        model  = Geofence
        fields = ['geofence_id', 'name', 'type', 'center_lat', 'center_lng',
                  'center', 'radius', 'coordinates', 'enabled',
                  'alert_entry', 'alert_exit', 'created_at']
        read_only_fields = ['geofence_id', 'created_at']
        extra_kwargs = {
            'type':        { 'required': False, 'default': 'circle' },
            'center_lat':  { 'required': False, 'allow_null': True  },
            'center_lng':  { 'required': False, 'allow_null': True  },
            'radius':      { 'required': False, 'default': 500      },
            'enabled':     { 'required': False, 'default': True     },
            'alert_entry': { 'required': False, 'default': True     },
            'alert_exit':  { 'required': False, 'default': True     },
        }

    def get_center(self, obj):
        if obj.center_lat and obj.center_lng:
            return { 'lat': float(obj.center_lat), 'lng': float(obj.center_lng) }
        return None

    def get_coordinates(self, obj):
        try:
            return json.loads(obj.coordinates)
        except Exception:
            return []

    def to_internal_value(self, data):
        data = data.copy()
        if 'coordinates' in data and isinstance(data['coordinates'], list):
            data['coordinates'] = json.dumps(data['coordinates'])
        if 'center' in data and isinstance(data['center'], dict):
            data['center_lat'] = data['center'].get('lat')
            data['center_lng'] = data['center'].get('lng')
        return super().to_internal_value(data)

from rest_framework import serializers
from .models import MaintenanceLog, FuelLog

class MaintenanceLogSerializer(serializers.ModelSerializer):
    class Meta:
        model  = MaintenanceLog
        fields = '__all__'

    def validate(self, data):
        for f in ['technician','notes']:
            data.setdefault(f, '')
        return data


class FuelLogSerializer(serializers.ModelSerializer):
    consumption = serializers.SerializerMethodField()
    cost_per_km  = serializers.SerializerMethodField()

    class Meta:
        model  = FuelLog
        fields = '__all__'

    def get_consumption(self, obj):
        # L/100km
        if obj.distance_since_last and obj.distance_since_last > 0:
            return round(float(obj.liters) / obj.distance_since_last * 100, 2)
        return None

    def get_cost_per_km(self, obj):
        if obj.distance_since_last and obj.distance_since_last > 0:
            return round(float(obj.total_cost) / obj.distance_since_last, 3)
        return None


from .models import SparePart, StockMovement, VehicleDocument, Expense
from django.utils import timezone as _tz


class SparePartSerializer(serializers.ModelSerializer):
    stock_status = serializers.SerializerMethodField()

    class Meta:
        model  = SparePart
        fields = '__all__'

    def get_stock_status(self, obj):
        if obj.quantity <= 0:
            return 'out'
        if obj.quantity <= obj.reorder_level:
            return 'low'
        return 'ok'


class StockMovementSerializer(serializers.ModelSerializer):
    part_name = serializers.CharField(source='part.name', read_only=True)

    class Meta:
        model  = StockMovement
        fields = '__all__'


class VehicleDocumentSerializer(serializers.ModelSerializer):
    expiry_status = serializers.SerializerMethodField()

    class Meta:
        model  = VehicleDocument
        fields = '__all__'

    def get_expiry_status(self, obj):
        if not obj.expiry_date:
            return 'unknown'
        days = (obj.expiry_date - _tz.localdate()).days
        if days < 0:
            return 'expired'
        if days <= 30:
            return 'expiring_soon'
        return 'valid'


class ExpenseSerializer(serializers.ModelSerializer):
    class Meta:
        model  = Expense
        fields = '__all__'


from .models import CustomReportType, SavedReport

class CustomReportTypeSerializer(serializers.ModelSerializer):
    class Meta:
        model  = CustomReportType
        fields = '__all__'


class SavedReportSerializer(serializers.ModelSerializer):
    class Meta:
        model  = SavedReport
        fields = '__all__'
