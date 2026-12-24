# Custom token authentication for the Client model.
#
# The API used to have no authentication at all (every endpoint was
# AllowAny) -- a request from anywhere on the internet, with no login,
# could read or write any vehicle, user, GPS log, etc. This is what
# actually locks it down: every request (other than /clients/login/
# itself) must now carry the token issued at login, or it's rejected.
#
# Client isn't Django's own auth.User, so DRF's built-in TokenAuthentication
# (which expects an auth.User) doesn't fit directly -- this wraps the same
# idea around the existing Client model and its new `auth_token` field
# instead of adding a second, parallel user system.
from rest_framework.authentication import BaseAuthentication
from rest_framework.exceptions import AuthenticationFailed
from .models import Client


class AuthenticatedClient:
    """
    Thin wrapper so a Client row can stand in for `request.user` -- DRF's
    permission classes (IsAuthenticated, etc.) just check
    `request.user.is_authenticated`, and view code across this app reads
    `request.user.client_id` / `.role` / etc. the same way it already reads
    a Client instance, via attribute delegation below.
    """
    is_authenticated = True
    is_anonymous = False

    def __init__(self, client):
        self._client = client

    def __getattr__(self, name):
        return getattr(self._client, name)

    def __repr__(self):
        return f'AuthenticatedClient({self._client.username!r})'


class ClientTokenAuthentication(BaseAuthentication):
    keyword = 'Token'

    def authenticate(self, request):
        header = request.META.get('HTTP_AUTHORIZATION', '')
        if not header:
            return None  # no credential supplied -- let permission_classes decide (anonymous)

        parts = header.split()
        if len(parts) != 2 or parts[0] != self.keyword:
            raise AuthenticationFailed('Invalid Authorization header. Expected "Token <token>".')

        token = parts[1].strip()
        if not token:
            raise AuthenticationFailed('Invalid token.')

        try:
            client = Client.objects.get(auth_token=token)
        except Client.DoesNotExist:
            raise AuthenticationFailed('Invalid or expired token.')

        if client.status != 'active':
            raise AuthenticationFailed('This account has been deactivated.')

        return (AuthenticatedClient(client), token)

    def authenticate_header(self, request):
        return self.keyword
