import json
import secrets
import datetime
import pytz
from django.conf import settings
from django.utils import timezone
from django.contrib.auth.hashers import make_password, identify_hasher
from rest_framework import viewsets, status
from rest_framework.decorators import action, api_view, authentication_classes, permission_classes, throttle_classes
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.generics import get_object_or_404
from django.db import IntegrityError, models as djmodels
from .throttling import LoginRateThrottle, OtpVerifyThrottle, OtpResendThrottle
from .telegram_bot import send_otp
from .models import MaintenanceLog, FuelLog
from .serializers import MaintenanceLogSerializer, FuelLogSerializer
from .models import SparePart, StockMovement, VehicleDocument, Expense
from .serializers import (
    SparePartSerializer, StockMovementSerializer,
    VehicleDocumentSerializer, ExpenseSerializer,
)

from .models import Vehicle, GPSLog, Driver, Alert, GPSDevice, Client, Geofence
from .serializers import (
    VehicleSerializer, GPSLogSerializer, ReceiveGPSSerializer, DeviceStatusSerializer,
    DriverSerializer, AlertSerializer, GPSDeviceSerializer,
    ClientSerializer, GeofenceSerializer,
)

# Cambodia timezone
CAMBODIA_TZ = pytz.timezone('Asia/Phnom_Penh')

def cambodia_now():
    return timezone.now().astimezone(CAMBODIA_TZ).strftime('%Y-%m-%d %H:%M')

# How long a vehicle must hold a low speed before the map marks it
# 'stopped' instead of 'moving' -- see receive_gps(). Set a bit under the
# device's own report interval (10s, see GPS Devices' SMS config) so a
# single noisy fix never flips it on its own -- it always takes at least a
# second consecutive low-speed reading -- while still reacting within one
# extra cycle of a genuine stop, not several.
STOP_GRACE_SECONDS = 8


# ── Vehicle ───────────────────────────────────────────────────
class VehicleViewSet(viewsets.ModelViewSet):
    queryset         = Vehicle.objects.all()
    serializer_class = VehicleSerializer
    lookup_field     = 'imei'

    def get_object(self):
        # Most vehicles are looked up by IMEI (lookup_field='imei'), but a vehicle
        # with no GPS device attached has an empty imei, so there's no IMEI to put
        # in the URL for it. For that case, fall back to matching on the numeric
        # vehicle_id (primary key) instead of 404ing.
        lookup_value = self.kwargs.get(self.lookup_url_kwarg or self.lookup_field)
        queryset = self.filter_queryset(self.get_queryset())
        if lookup_value and str(lookup_value).isdigit():
            try:
                obj = queryset.get(imei=lookup_value)
            except Vehicle.DoesNotExist:
                obj = get_object_or_404(queryset, vehicle_id=lookup_value)
        else:
            obj = get_object_or_404(queryset, imei=lookup_value)
        self.check_object_permissions(self.request, obj)
        return obj

    def get_queryset(self):
        qs      = Vehicle.objects.all()
        vtype   = self.request.query_params.get('type')
        vstatus = self.request.query_params.get('status')
        if vtype:   qs = qs.filter(type=vtype)
        if vstatus: qs = qs.filter(status=vstatus)
        return qs

    def _sync_driver_vehicle(self, vehicle):
        # Vehicle.owner and Driver.vehicle are two independent free-text
        # fields matched only by name -- there's no FK between them. The
        # Vehicles page's driver picker only ever wrote Vehicle.owner, so
        # a driver assigned this way never got the matching Driver row's
        # own `vehicle` field updated. That field is what a group-
        # restricted staff account's driver list is actually filtered on
        # (see frontend api/client.js drivers.list()), so those drivers
        # looked like they'd vanished even though they were never lost.
        #
        # Free up whichever driver this vehicle's plate used to point to
        # (covers reassignment and stale data), then point the newly
        # chosen driver (matched by name) at this vehicle's plate.
        Driver.objects.filter(vehicle=vehicle.plate).update(vehicle='Unassigned')
        if vehicle.owner and vehicle.owner != 'Unassigned':
            Driver.objects.filter(name=vehicle.owner).update(vehicle=vehicle.plate)

    def create(self, request, *args, **kwargs):
        print("=== VEHICLE CREATE ===")
        print("DATA:", request.data)
        serializer = self.get_serializer(data=request.data)
        if not serializer.is_valid():
            print("=== ERRORS ===", serializer.errors)
            return Response(serializer.errors, status=400)
        try:
            self.perform_create(serializer)
        except IntegrityError:
            # Most likely a second vehicle with no IMEI — some DB setups only allow
            # one NULL/blank value under a unique constraint.
            return Response(
                {'imei': ['Another vehicle with no GPS device already exists. Only one vehicle without a device is allowed at a time — attach a device to it first, or give this one an IMEI.']},
                status=400,
            )
        self._sync_driver_vehicle(serializer.instance)
        return Response(serializer.data, status=201)

    def update(self, request, *args, **kwargs):
        partial  = kwargs.pop('partial', False)
        instance = self.get_object()
        serializer = self.get_serializer(instance, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)
        self.perform_update(serializer)
        self._sync_driver_vehicle(serializer.instance)
        return Response(serializer.data)

    def partial_update(self, request, *args, **kwargs):
        kwargs['partial'] = True
        return self.update(request, *args, **kwargs)

    @action(detail=True, methods=['get'], url_path='recent-track')
    def recent_track(self, request, imei=None):
        # Short, recent GPS trail for Live Tracking's route-trail line --
        # distinct from `history` (a full day's playback log): this returns
        # just the last few minutes of fixes so a vehicle that's already
        # moving shows its recent path the moment the page loads, instead
        # of starting with a blank trail that only builds up from scratch
        # as new live fixes arrive after that.
        vehicle = self.get_object()
        try:
            minutes = int(request.query_params.get('minutes', 15))
        except ValueError:
            minutes = 15
        since = timezone.now() - datetime.timedelta(minutes=minutes)
        logs = GPSLog.objects.filter(imei=vehicle.imei, timestamp__gte=since).order_by('timestamp')[:300]
        return Response(GPSLogSerializer(logs, many=True).data)

    @action(detail=True, methods=['get'])
    def history(self, request, imei=None):
        vehicle    = self.get_object()
        date       = request.query_params.get('date')
        start_date = request.query_params.get('start_date')
        end_date   = request.query_params.get('end_date')
        logs       = GPSLog.objects.filter(imei=vehicle.imei)

        # Either a single `date` (original, single-day playback) or a
        # `start_date`/`end_date` pair (multi-day playback, added later --
        # "from that day to that day" instead of only ever one day at a
        # time). Not timestamp__date=date / timestamp__date__range=(...):
        # those rely on MySQL's CONVERT_TZ() to translate the UTC-stored
        # timestamp into Asia/Phnom_Penh, which silently returns NULL (so
        # the filter matches nothing) unless MySQL's timezone tables have
        # been loaded on the server. Computing the local range's start/end
        # in Python and filtering with a plain range comparison sidesteps
        # that dependency.
        if start_date or end_date:
            if not (start_date and end_date):
                return Response({'date': ['Provide both start_date and end_date.']}, status=400)
            try:
                day_start = datetime.datetime.strptime(start_date, '%Y-%m-%d').date()
                day_end   = datetime.datetime.strptime(end_date, '%Y-%m-%d').date()
            except ValueError:
                return Response({'date': ['Use YYYY-MM-DD.']}, status=400)
            if day_end < day_start:
                day_start, day_end = day_end, day_start
            start = CAMBODIA_TZ.localize(datetime.datetime.combine(day_start, datetime.time.min))
            end   = CAMBODIA_TZ.localize(datetime.datetime.combine(day_end, datetime.time.min)) + datetime.timedelta(days=1)
            logs  = logs.filter(timestamp__gte=start, timestamp__lt=end)
            # A multi-day range needs a much higher cap than one day ever
            # did -- several trackers phoning in every few seconds over a
            # week of playback would otherwise get cut off after a few
            # hours of the first day.
            cap = 5000
        elif date:
            try:
                day = datetime.datetime.strptime(date, '%Y-%m-%d').date()
            except ValueError:
                return Response({'date': ['Use YYYY-MM-DD.']}, status=400)
            start = CAMBODIA_TZ.localize(datetime.datetime.combine(day, datetime.time.min))
            end   = start + datetime.timedelta(days=1)
            logs  = logs.filter(timestamp__gte=start, timestamp__lt=end)
            cap = 500
        else:
            cap = 500
        # GPSLog's default ordering (Meta.ordering = ['-timestamp']) is
        # newest-first, which is right for live/alert views but wrong for
        # History playback, which needs oldest-first (morning -> night).
        logs = logs.order_by('timestamp')
        return Response(GPSLogSerializer(logs[:cap], many=True).data)

    @action(detail=True, methods=['get'], url_path='history-dates')
    def history_dates(self, request, imei=None):
        # Which calendar days (Cambodia time) have at least one GPS fix for
        # this vehicle in a given month -- powers the small availability
        # dot shown under each day in the History page's date picker, so
        # staff don't have to click through empty days to find real data.
        vehicle = self.get_object()
        month   = request.query_params.get('month')  # 'YYYY-MM'
        if not month:
            return Response({'month': ['Use YYYY-MM.']}, status=400)
        try:
            year, mon = (int(x) for x in month.split('-'))
            start = CAMBODIA_TZ.localize(datetime.datetime(year, mon, 1))
        except (ValueError, TypeError):
            return Response({'month': ['Use YYYY-MM.']}, status=400)
        end = CAMBODIA_TZ.localize(
            datetime.datetime(year + 1, 1, 1) if mon == 12 else datetime.datetime(year, mon + 1, 1)
        )
        timestamps = GPSLog.objects.filter(
            imei=vehicle.imei, timestamp__gte=start, timestamp__lt=end,
        ).values_list('timestamp', flat=True)
        days = sorted({ts.astimezone(CAMBODIA_TZ).date().isoformat() for ts in timestamps})
        return Response(days)

    # Called by tcp_server.py on tracker login, heartbeat and disconnect, so
    # it stays open for the same reason as receive-gps below. Stores the
    # tracker's real battery/signal and when it was last heard from. The
    # online/offline `status` is not written to Vehicle.status, which holds
    # moving/stopped/parked.
    @action(detail=False, methods=['post'], url_path='device-status',
            authentication_classes=[], permission_classes=[AllowAny])
    def device_status(self, request):
        ser = DeviceStatusSerializer(data=request.data)
        if not ser.is_valid():
            return Response(ser.errors, status=status.HTTP_400_BAD_REQUEST)
        d = ser.validated_data
        fields = {k: d[k] for k in ('battery', 'signal') if d.get(k) is not None}
        if d.get('status') != 'offline':   # a disconnect isn't contact
            fields['last_seen'] = timezone.now()
        vehicles = Vehicle.objects.filter(imei=d['imei'])
        if not vehicles.exists():
            return Response({'error': f"IMEI {d['imei']} not registered."}, status=404)
        if fields:
            vehicles.update(**fields)
        return Response({'status': 'ok', 'imei': d['imei']})

    # Called directly by the GPS trackers' own backend relay (not a
    # logged-in Client), so this one endpoint must stay open even
    # after the rest of the API requires a token -- otherwise every
    # vehicle's live position would stop updating the moment auth
    # was turned on.
    @action(detail=False, methods=['post'], url_path='receive-gps',
            authentication_classes=[], permission_classes=[AllowAny])
    def receive_gps(self, request):
        ser = ReceiveGPSSerializer(data=request.data)
        if not ser.is_valid():
            return Response(ser.errors, status=status.HTTP_400_BAD_REQUEST)
        d = ser.validated_data
        try:
            vehicle = Vehicle.objects.get(imei=d['imei'])
        except Vehicle.DoesNotExist:
            return Response(
                {'error': f"IMEI {d['imei']} not registered."},
                status=404
            )
        # Use the device's own GPS fix time when it sent one (GT06 packets
        # carry this, UTC, "YYYY-MM-DD HH:MM:SS") rather than always stamping
        # "now" -- otherwise a backlog the device buffered while offline and
        # replays on reconnect (points from days ago) gets recorded as if it
        # just happened, which both corrupts today's history/distance
        # figures and makes the live map jump to wherever that old point
        # was. Guarded: only trust it if it parses and isn't absurdly far in
        # the future (a confused/unsynced device clock) -- fall back to the
        # server's own receipt time otherwise.
        log_timestamp = timezone.now()
        raw_ts = d.get('timestamp')
        if raw_ts:
            try:
                parsed = datetime.datetime.strptime(raw_ts, '%Y-%m-%d %H:%M:%S')
                parsed = pytz.utc.localize(parsed)
                if parsed <= timezone.now() + datetime.timedelta(minutes=5):
                    log_timestamp = parsed
            except ValueError:
                pass

        GPSLog.objects.create(
            imei       = d['imei'],
            latitude   = d['latitude'],
            longitude  = d['longitude'],
            speed      = d['speed'],
            direction  = d['direction'],
            altitude   = d['altitude'],
            satellites = d['satellites'],
            timestamp  = log_timestamp,
        )
        # A vehicle holding a LOW speed (0-5 km/h -- traffic, creeping
        # forward, a sharp turn, or genuinely stopped) only flips to
        # 'stopped' after sustaining that for STOP_GRACE_SECONDS, to avoid
        # flickering the map between moving/stopped on a single noisy fix.
        # This deliberately treats an exact 0 km/h reading the same as a
        # merely slow one -- a single 0 can just as easily be GPS drift or
        # a momentary dead stop at a light as a real parking, and a device
        # reporting every ~10s means the very next fix (10s later) either
        # confirms it (flips to stopped, backdated to when the slow-down
        # actually started) or clears it (stays moving) either way. While
        # within the grace window the vehicle is still reported as
        # 'moving'.
        now = timezone.now()
        is_slow = d['speed'] <= 5
        update_fields = {'last_seen': now}
        update_fields.update({k: d[k] for k in ('battery', 'signal') if d.get(k) is not None})

        if is_slow:
            if vehicle.status == 'moving':
                slow_since = vehicle.slow_since or now
                elapsed = (now - slow_since).total_seconds()
                if elapsed >= STOP_GRACE_SECONDS:
                    update_fields['status'] = 'stopped'
                    update_fields['status_since'] = slow_since
                    update_fields['slow_since'] = None
                else:
                    update_fields['slow_since'] = slow_since
            else:
                # already stopped -- stays stopped, status_since untouched
                update_fields['slow_since'] = None
        else:
            if vehicle.status != 'moving':
                update_fields['status'] = 'moving'
                update_fields['status_since'] = now
            update_fields['slow_since'] = None

        Vehicle.objects.filter(imei=d['imei']).update(**update_fields)
        return Response({'status': 'ok', 'imei': d['imei']})

    @action(detail=False, methods=['get'])
    def stats(self, request):
        qs = Vehicle.objects.all()
        return Response({
            'total':   qs.count(),
            'moving':  qs.filter(status='moving').count(),
            'stopped': qs.filter(status='stopped').count(),
            'online':  qs.exclude(status='offline').count(),
            'offline': qs.filter(status='offline').count(),
            'alerts':  Alert.objects.filter(status='unread').count(),
        })


# ── Driver ────────────────────────────────────────────────────
class DriverViewSet(viewsets.ModelViewSet):
    queryset         = Driver.objects.all()
    serializer_class = DriverSerializer

    def get_queryset(self):
        qs = Driver.objects.all()
        s  = self.request.query_params.get('status')
        if s: qs = qs.filter(status=s)
        return qs


# ── Alert ─────────────────────────────────────────────────────
class AlertViewSet(viewsets.ModelViewSet):
    queryset         = Alert.objects.all()
    serializer_class = AlertSerializer

    def get_queryset(self):
        qs    = Alert.objects.all()
        atype = self.request.query_params.get('type')
        ast   = self.request.query_params.get('status')
        if atype: qs = qs.filter(type=atype)
        if ast:   qs = qs.filter(status=ast)
        return qs

    @action(detail=False, methods=['post'], url_path='mark-all-read')
    def mark_all_read(self, request):
        Alert.objects.filter(status='unread').update(status='read')
        return Response({'status': 'ok'})


# ── GPS Device ────────────────────────────────────────────────
class GPSDeviceViewSet(viewsets.ModelViewSet):
    queryset         = GPSDevice.objects.all()
    serializer_class = GPSDeviceSerializer

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        # The real "this vehicle has a device" link the rest of the app
        # checks is Vehicle.imei, not this row's existence -- deleting only
        # this GPSDevice row left that IMEI stuck on its vehicle forever,
        # so the vehicle looked permanently "already has a GPS device
        # attached" even after the device itself was gone.
        updated = Vehicle.objects.filter(imei=instance.imei).update(imei=None)
        if updated:
            print(f"=== DELETING GPS DEVICE: {instance.imei} | cleared from {updated} vehicle(s) ===")
        instance.delete()
        return Response(status=204)


def _parse_request_limit(value):
    """'' / None / 0 all mean unlimited (stored as NULL)."""
    if value in (None, '', 'null'):
        return None
    try:
        n = int(value)
    except (TypeError, ValueError):
        return None
    return n if n > 0 else None


def _friendly_integrity_error(exc):
    """Turn a raw MySQL duplicate-key error into something a user can
    actually act on, e.g. "Duplicate entry 'chanbo' for key 'Username'"
    becomes "That username is already taken."."""
    import re
    msg = str(exc)
    m = re.search(r"Duplicate entry '(.+?)' for key '([^']+)'", msg)
    if m:
        key = m.group(2).lower()
        if 'username' in key:
            field = 'username'
        elif 'email' in key:
            field = 'email'
        else:
            field = 'value'
        return f"That {field} is already taken. Please choose a different one."
    return "Could not save this user -- please check the details and try again."


# ── Client ────────────────────────────────────────────────────
class ClientViewSet(viewsets.ModelViewSet):
    queryset         = Client.objects.all()
    serializer_class = ClientSerializer

    def get_queryset(self):
        qs   = Client.objects.all()
        role = self.request.query_params.get('role')
        st   = self.request.query_params.get('status')
        if role: qs = qs.filter(role=role)
        if st:   qs = qs.filter(status=st)
        return qs

    def create(self, request, *args, **kwargs):
        print("=== CLIENT CREATE ===")
        print("DATA:", request.data)

        perms = request.data.get('permissions', [])
        if isinstance(perms, list):
            perms_json = json.dumps(perms)
        else:
            perms_json = '[]'

        try:
            client = Client(
                name        = request.data.get('name', ''),
                username    = request.data.get('username', ''),
                email       = request.data.get('email', ''),
                # Hashed on the way in -- see Client.set_password(). The
                # password field is never stored or returned in plain text.
                password    = make_password(request.data.get('password', '')),
                role        = request.data.get('role', 'staff'),
                status      = request.data.get('status', 'active'),
                permissions = perms_json,
                vehicle_group = request.data.get('vehicle_group', ''),
                last_login  = 'Never',
                request_limit        = _parse_request_limit(request.data.get('request_limit')),
                request_limit_period = request.data.get('request_limit_period') or 'month',
                phone_number = request.data.get('phone_number', ''),
            )
            client.save()
            print(f"=== CREATED: {client.name} | Perms: {client.permissions} ===")
            serializer = self.get_serializer(client)
            return Response(serializer.data, status=201)
        except IntegrityError as e:
            print(f"=== CREATE INTEGRITY ERROR: {e} ===")
            return Response({'error': _friendly_integrity_error(e)}, status=400)
        except Exception as e:
            print(f"=== CREATE ERROR: {e} ===")
            return Response({'error': str(e)}, status=400)

    def update(self, request, *args, **kwargs):
        print("=== CLIENT UPDATE ===")
        print("DATA RECEIVED:", request.data)

        instance = self.get_object()

        if 'name' in request.data:
            instance.name = request.data['name']
        if 'username' in request.data:
            instance.username = request.data['username']
        if 'email' in request.data:
            instance.email = request.data['email']
        if 'role' in request.data:
            instance.role = request.data['role']
        if 'status' in request.data:
            instance.status = request.data['status']
        if 'vehicle_group' in request.data:
            instance.vehicle_group = request.data['vehicle_group']
        if 'phone_number' in request.data:
            new_phone = request.data['phone_number'] or ''
            if new_phone != instance.phone_number:
                # The old Telegram link (if any) was for the previous
                # number -- clear it so OTPs don't go to the wrong person,
                # and require them to re-link their contact.
                instance.phone_number = new_phone
                instance.telegram_chat_id = None

        # Only update password if provided -- hashed, never stored plain.
        if 'password' in request.data and request.data['password']:
            instance.password = make_password(request.data['password'])

        if 'request_limit' in request.data:
            instance.request_limit = _parse_request_limit(request.data['request_limit'])
            # A changed limit should apply from a clean window, not carry
            # over whatever count/reset-time the old limit had.
            instance.request_count = 0
            instance.request_count_reset_at = None
        if 'request_limit_period' in request.data and request.data['request_limit_period']:
            instance.request_limit_period = request.data['request_limit_period']

        # Convert permissions list to JSON string
        if 'permissions' in request.data:
            perms = request.data['permissions']
            if isinstance(perms, list):
                instance.permissions = json.dumps(perms)
            elif isinstance(perms, str):
                instance.permissions = perms
            else:
                instance.permissions = '[]'
            print(f"PERMISSIONS SAVING: {instance.permissions}")

        try:
            instance.save()
        except IntegrityError as e:
            print(f"=== UPDATE INTEGRITY ERROR: {e} ===")
            return Response({'error': _friendly_integrity_error(e)}, status=400)
        print(f"=== UPDATE SUCCESS: {instance.name} ===")
        print(f"Role: {instance.role}")
        print(f"Permissions: {instance.permissions}")

        serializer = self.get_serializer(instance)
        return Response(serializer.data)

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        print(f"=== DELETING USER: {instance.name} | ID: {instance.client_id} ===")
        instance.delete()
        print("=== DELETED SUCCESSFULLY ===")
        return Response(status=204)


# ── Geofence ──────────────────────────────────────────────────
class GeofenceViewSet(viewsets.ModelViewSet):
    queryset         = Geofence.objects.all()
    serializer_class = GeofenceSerializer


# ── Client Login ──────────────────────────────────────────────
# No auth required to reach this (you don't have a token yet) -- but it IS
# rate-limited per-IP (LoginRateThrottle, see settings.py DEFAULT_THROTTLE_RATES
# for the 'login' scope) so it can't be used to brute-force passwords.
@api_view(['POST'])
@authentication_classes([])
@permission_classes([AllowAny])
@throttle_classes([LoginRateThrottle])
def client_login(request):
    username     = request.data.get('username', '').strip()
    phone_number = request.data.get('phone_number', '').strip()
    password     = request.data.get('password', '').strip()

    print(f"=== LOGIN ATTEMPT: {username or phone_number} ===")

    if not password or not (username or phone_number):
        return Response(
            {'error': 'Please enter your password, and a username or phone number'},
            status=400
        )

    if phone_number:
        # Login by phone number -- same last-8-digit comparison used to
        # match an incoming Telegram contact (see telegram_bot.phones_match),
        # so "012 345 678" and "+855 12 345 678" both find the same account.
        from .telegram_bot import phones_match
        client = next(
            (c for c in Client.objects.exclude(phone_number='').exclude(phone_number__isnull=True)
             if phones_match(c.phone_number, phone_number)),
            None
        )
        if client is None:
            print(f"=== USER NOT FOUND (phone): {phone_number} ===")
            return Response(
                {'error': 'Invalid phone number or password'},
                status=400
            )
    else:
        try:
            client = Client.objects.get(username=username)
        except Client.DoesNotExist:
            print(f"=== USER NOT FOUND: {username} ===")
            return Response(
                {'error': 'Invalid username or password'},
                status=400
            )

    if client.status != 'active':
        print(f"=== USER INACTIVE: {username or phone_number} ===")
        return Response(
            {'error': 'Your account is inactive. Contact administrator.'},
            status=400
        )

    if not client.verify_password(password):
        print(f"=== WRONG PASSWORD: {username or phone_number} ===")
        return Response(
            {'error': 'Invalid phone number or password'} if phone_number
            else {'error': 'Invalid username or password'},
            status=400
        )

    # verify_password() accepts a not-yet-migrated plaintext row (see
    # Client.verify_password) -- the moment one logs in successfully,
    # re-save it hashed so it's never stored in plain text again.
    try:
        identify_hasher(client.password)
    except ValueError:
        client.set_password(password)
        client.save(update_fields=['password'])

    # Telegram OTP 2FA: once an account has a phone number, Telegram
    # linking is mandatory before login succeeds -- it's not enough to
    # just have the number on file, since that's the admin setting it up,
    # not the user proving they hold that phone. A user whose number is
    # set but who hasn't yet messaged the bot (see poll_telegram) is
    # refused here and told how to link; once linked, every login needs
    # a fresh code. An account with no phone number at all logs in with
    # just the password, same as before.
    if client.phone_number:
        if not client.telegram_chat_id:
            print(f"=== TELEGRAM NOT LINKED: {username or phone_number} ===")
            # 200, not an error status -- same convention as otp_required
            # below: the password was correct, this is the next step of
            # login, not a failure the frontend should show as one.
            return Response({
                'telegram_link_required': True,
                'bot_username': settings.TELEGRAM_BOT_USERNAME,
            })
        code = client.generate_otp()
        try:
            send_otp(client.telegram_chat_id, code)
        except Exception as e:
            print(f"=== TELEGRAM SEND FAILED for {username or phone_number}: {e} ===")
            return Response(
                {'error': 'Could not send your login code via Telegram. Please try again shortly.'},
                status=502
            )
        print(f"=== OTP SENT: {username or phone_number} ===")
        return Response({'otp_required': True, 'client_id': client.client_id})

    return _issue_login_response(client)


def _issue_login_response(client):
    """Shared by client_login (no 2FA needed) and client_verify_otp (2FA
    just passed) -- issues the real session token and the same response
    shape either way."""
    # Issue a fresh token -- this both logs the device in and silently
    # invalidates whatever token this account had before (e.g. an old
    # browser session), same as rotating credentials on every login.
    token = secrets.token_hex(32)

    # Update last login — Cambodia time (UTC+7)
    Client.objects.filter(pk=client.client_id).update(
        last_login=cambodia_now(), auth_token=token
    )

    # Parse permissions
    try:
        perms = json.loads(client.permissions)
        if not isinstance(perms, list):
            perms = []
    except Exception:
        perms = []

    # Admin always gets full access -- including to every vehicle group,
    # regardless of what's stored on the record.
    vehicle_group = client.vehicle_group
    if client.role == 'admin':
        perms = [
            'dashboard', 'live', 'vehicles', 'history',
            'alerts', 'drivers', 'geofences', 'reports',
            'devices', 'users', 'settings',
        ]
        vehicle_group = ''

    print(f"=== LOGIN SUCCESS: {client.username} | Role: {client.role} | Perms: {perms} ===")

    return Response({
        'client_id':   client.client_id,
        'name':        client.name,
        'username':    client.username,
        'email':       client.email,
        'role':        client.role,
        'status':      client.status,
        'permissions': perms,
        'vehicle_group': vehicle_group,
        'token':       token,
        'request_limit':        client.request_limit,
        'request_limit_period': client.request_limit_period,
    })


# ── Client OTP Verify ────────────────────────────────────────────
# Second step of login once client_login has replied {otp_required: true}.
# No auth required to reach this either (same reasoning as client_login),
# but rate-limited per-IP so the 6-digit code can't just be brute-forced.
@api_view(['POST'])
@authentication_classes([])
@permission_classes([AllowAny])
@throttle_classes([OtpVerifyThrottle])
def client_verify_otp(request):
    client_id = request.data.get('client_id')
    code      = str(request.data.get('code', '')).strip()

    if not client_id or not code:
        return Response({'error': 'client_id and code are required'}, status=400)

    try:
        client = Client.objects.get(pk=client_id)
    except (Client.DoesNotExist, ValueError, TypeError):
        # Same generic message as a wrong code -- don't reveal whether
        # the client_id itself was valid.
        return Response({'error': 'Invalid or expired code'}, status=400)

    if client.status != 'active':
        return Response({'error': 'Your account is inactive. Contact administrator.'}, status=400)

    if not client.verify_otp(code):
        return Response({'error': 'Invalid or expired code'}, status=400)

    return _issue_login_response(client)


# ── Client OTP Resend ────────────────────────────────────────────
# Lets someone on the OTP screen ask for a fresh code (e.g. the first one
# never arrived) without starting the whole login over from the password
# step. Deliberately tightly throttled (see otp_resend in settings.py) --
# each call sends a real Telegram message and immediately invalidates
# whatever code was issued before.
@api_view(['POST'])
@authentication_classes([])
@permission_classes([AllowAny])
@throttle_classes([OtpResendThrottle])
def client_resend_otp(request):
    client_id = request.data.get('client_id')
    if not client_id:
        return Response({'error': 'client_id is required'}, status=400)

    try:
        client = Client.objects.get(pk=client_id)
    except (Client.DoesNotExist, ValueError, TypeError):
        # Same generic response either way -- don't reveal whether this
        # client_id is real.
        return Response({'ok': True})

    if client.status != 'active' or not client.telegram_chat_id:
        return Response({'ok': True})

    code = client.generate_otp()
    try:
        send_otp(client.telegram_chat_id, code)
    except Exception as e:
        print(f"=== TELEGRAM RESEND FAILED for client {client_id}: {e} ===")
        return Response({'error': 'Could not resend your login code via Telegram. Please try again shortly.'}, status=502)

    return Response({'ok': True})


# ── Client Logout ─────────────────────────────────────────────
# Requires a valid token (so it can clear the right one); clearing it here
# means that exact token stops working immediately, everywhere it's in use.
@api_view(['POST'])
@permission_classes([IsAuthenticated])
def client_logout(request):
    Client.objects.filter(pk=request.user.client_id).update(auth_token=None)
    return Response(status=204)


class MaintenanceLogViewSet(viewsets.ModelViewSet):
    queryset         = MaintenanceLog.objects.all()
    serializer_class = MaintenanceLogSerializer
 
    def get_queryset(self):
        qs = super().get_queryset()
        vehicle_id = self.request.query_params.get('vehicle_id')
        status_f   = self.request.query_params.get('status')
        if vehicle_id: qs = qs.filter(vehicle_id=vehicle_id)
        if status_f:   qs = qs.filter(status=status_f)
        # Auto-mark overdue records
        today = timezone.localdate()
        qs.filter(status='scheduled', next_date__lt=today).update(status='overdue')
        return qs
 
    def destroy(self, request, *args, **kwargs):
        self.get_object().delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
 
 
class FuelLogViewSet(viewsets.ModelViewSet):
    queryset         = FuelLog.objects.all()
    serializer_class = FuelLogSerializer
 
    def get_queryset(self):
        qs = super().get_queryset()
        vehicle_id = self.request.query_params.get('vehicle_id')
        if vehicle_id: qs = qs.filter(vehicle_id=vehicle_id)
        return qs
 
    def perform_create(self, serializer):
        # Auto-calculate distance since last fill for same vehicle
        vehicle_id = serializer.validated_data.get('vehicle_id')
        odometer   = serializer.validated_data.get('odometer', 0)
        last = FuelLog.objects.filter(vehicle_id=vehicle_id).order_by('-odometer').first()
        distance = (odometer - last.odometer) if last and odometer > last.odometer else 0
        serializer.save(distance_since_last=distance)
 
    def destroy(self, request, *args, **kwargs):
        self.get_object().delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

class SparePartViewSet(viewsets.ModelViewSet):
    queryset         = SparePart.objects.all()
    serializer_class = SparePartSerializer

    def get_queryset(self):
        qs = super().get_queryset()
        category = self.request.query_params.get('category')
        if category: qs = qs.filter(category=category)
        return qs

    def destroy(self, request, *args, **kwargs):
        self.get_object().delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class StockMovementViewSet(viewsets.ModelViewSet):
    queryset         = StockMovement.objects.all()
    serializer_class = StockMovementSerializer

    def get_queryset(self):
        qs = super().get_queryset()
        part_id = self.request.query_params.get('part_id')
        if part_id: qs = qs.filter(part_id=part_id)
        return qs

    def perform_create(self, serializer):
        movement = serializer.save()
        delta = movement.quantity if movement.movement_type == 'in' else -movement.quantity
        SparePart.objects.filter(pk=movement.part_id).update(
            quantity=djmodels.F('quantity') + delta
        )

    def destroy(self, request, *args, **kwargs):
        movement = self.get_object()
        delta = -movement.quantity if movement.movement_type == 'in' else movement.quantity
        SparePart.objects.filter(pk=movement.part_id).update(
            quantity=djmodels.F('quantity') + delta
        )
        movement.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class VehicleDocumentViewSet(viewsets.ModelViewSet):
    queryset         = VehicleDocument.objects.all()
    serializer_class = VehicleDocumentSerializer

    def destroy(self, request, *args, **kwargs):
        self.get_object().delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class ExpenseViewSet(viewsets.ModelViewSet):
    queryset         = Expense.objects.all()
    serializer_class = ExpenseSerializer

    def get_queryset(self):
        qs = super().get_queryset()
        category = self.request.query_params.get('category')
        if category: qs = qs.filter(category=category)
        return qs

    def destroy(self, request, *args, **kwargs):
        self.get_object().delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


from .models import CustomReportType, SavedReport
from .serializers import CustomReportTypeSerializer, SavedReportSerializer

class CustomReportTypeViewSet(viewsets.ModelViewSet):
    queryset         = CustomReportType.objects.all()
    serializer_class = CustomReportTypeSerializer

    def destroy(self, request, *args, **kwargs):
        self.get_object().delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class SavedReportViewSet(viewsets.ModelViewSet):
    queryset         = SavedReport.objects.all()
    serializer_class = SavedReportSerializer

    def destroy(self, request, *args, **kwargs):
        self.get_object().delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
