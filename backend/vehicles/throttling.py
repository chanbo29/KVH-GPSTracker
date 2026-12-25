# Per-user request limits, set by an admin on the Add/Edit User form
# (Users page -> "Request Limit" + "Limit Period").
#
# This is the enforcement side of that feature: every authenticated
# request against the API counts against the logged-in client's quota
# for their chosen period (day/month/year), and once it's used up they
# get a 429 until the period rolls over. Admin accounts are always
# exempt, same convention as the vehicle_group restriction elsewhere in
# this app -- a limit is something an admin sets *for other people*, it
# was never meant to be able to lock an admin out of their own system.
from datetime import timedelta
from django.utils import timezone
from rest_framework.throttling import BaseThrottle, AnonRateThrottle
from .auth import AuthenticatedClient


def _period_start_of_next(period, now):
    """The next calendar boundary for 'day' / 'month' / 'year' after `now`."""
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    if period == 'day':
        return midnight + timedelta(days=1)
    if period == 'year':
        return midnight.replace(year=midnight.year + 1, month=1, day=1)
    # 'month' (and anything unrecognised -- fail toward the safer, shorter window)
    if midnight.month == 12:
        return midnight.replace(year=midnight.year + 1, month=1, day=1)
    return midnight.replace(month=midnight.month + 1, day=1)


class ClientRequestLimitThrottle(BaseThrottle):
    def __init__(self):
        self._wait_seconds = None

    def allow_request(self, request, view):
        user = getattr(request, 'user', None)
        if not isinstance(user, AuthenticatedClient):
            return True  # unauthenticated -- IsAuthenticated already rejects these before this ever runs

        client = user._client
        if client.role == 'admin':
            return True  # admins are never limited

        limit = client.request_limit
        if not limit:  # None or 0 == unlimited
            return True

        now = timezone.now()
        reset_at = client.request_count_reset_at
        if reset_at is None or now >= reset_at:
            client.request_count = 0
            client.request_count_reset_at = _period_start_of_next(client.request_limit_period, now)
            reset_at = client.request_count_reset_at

        if client.request_count >= limit:
            self._wait_seconds = max(1, int((reset_at - now).total_seconds()))
            return False

        client.request_count += 1
        client.save(update_fields=['request_count', 'request_count_reset_at'])
        return True

    def wait(self):
        return self._wait_seconds


class LoginRateThrottle(AnonRateThrottle):
    # Brute-force guard on /clients/login/ specifically -- keyed by IP
    # since there's no account to key it to before a login succeeds.
    scope = 'login'


class OtpVerifyThrottle(AnonRateThrottle):
    # Brute-force guard on /clients/verify-otp/ -- a 6-digit code is only
    # ~1M possibilities, so this is defense in depth alongside the code's
    # own 5-minute expiry and single-use consumption, not the only thing
    # standing between a guesser and a real code.
    scope = 'otp_verify'


class OtpResendThrottle(AnonRateThrottle):
    # Keeps "Resend code" from being spammed (each resend sends a real
    # Telegram message and invalidates the previous code) -- deliberately
    # much tighter than otp_verify, which only needs to survive guessing,
    # not repeated sends.
    scope = 'otp_resend'
