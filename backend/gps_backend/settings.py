from pathlib import Path
from decouple import config

BASE_DIR = Path(__file__).resolve().parent.parent

SECRET_KEY  = config('SECRET_KEY', default='django-insecure-gps-dev-key')
# Defaults to False now (production-safe) -- local dev's own .env sets
# DEBUG=True explicitly, so this only changes behaviour for a deployment
# that never set the variable at all, which should never be running with
# debug pages/tracebacks exposed to the internet.
DEBUG       = config('DEBUG', default=False, cast=bool)
# '*' accepted a Host header for any domain at all. Override with a
# comma-separated ALLOWED_HOSTS env var if this ever moves behind a real
# domain name instead of the bare VPS IP.
ALLOWED_HOSTS = config('ALLOWED_HOSTS', default='208.122.29.50,localhost,127.0.0.1').split(',')

# Vehicle/photo fields store images as base64 data-URLs directly on the
# model (see carmaint VehicleRoster.photo), so a single JSON request body
# can be a few MB. Django's default DATA_UPLOAD_MAX_MEMORY_SIZE (2.5MB)
# was silently rejecting those requests with a 400 before they ever
# reached a view -- raise it well above what a compressed photo needs.
DATA_UPLOAD_MAX_MEMORY_SIZE = 15 * 1024 * 1024  # 15MB
FILE_UPLOAD_MAX_MEMORY_SIZE = 15 * 1024 * 1024  # 15MB

INSTALLED_APPS = [
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',
    'rest_framework',
    'corsheaders',
    'vehicles',
    'carmaint',
]

MIDDLEWARE = [
    'corsheaders.middleware.CorsMiddleware',
    'django.middleware.security.SecurityMiddleware',
    'django.contrib.sessions.middleware.SessionMiddleware',
    'django.middleware.common.CommonMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
    'django.middleware.clickjacking.XFrameOptionsMiddleware',
]

ROOT_URLCONF = 'gps_backend.urls'

TEMPLATES = [{
    'BACKEND': 'django.template.backends.django.DjangoTemplates',
    'DIRS': [],
    'APP_DIRS': True,
    'OPTIONS': {'context_processors': [
        'django.template.context_processors.debug',
        'django.template.context_processors.request',
        'django.contrib.auth.context_processors.auth',
        'django.contrib.messages.context_processors.messages',
    ]},
}]

WSGI_APPLICATION = 'gps_backend.wsgi.application'

# ── MySQL Database ─────────────────────────────────────────────────────────────
DATABASES = {
    'default': {
        'ENGINE':   'django.db.backends.mysql',
        'NAME':     config('DB_NAME', default='kvh_gpstracker'),
        'HOST':     config('DB_HOST', default='localhost'),
        'PORT':     config('DB_PORT', default='3307'),
        'USER':     config('DB_USER', default='kvh_app'),
        'PASSWORD': config('DB_PASSWORD', default=''),
        'OPTIONS': {
            'charset': 'utf8mb4',
        },
    },
}
# The "Car Maintenance" feature set (the `carmaint` app) used to live in its own
# separate database via a DB router (carmaint/db_router.py, now unused). It has
# been merged back into the single 'default' database above, so its tables
# (VehicleRoster, VehicleUsers, OtherWorks, …) live alongside the Vehicles/
# Drivers/GPSLogs tables in kvh_gpstracker — one database, no router needed.

# ── REST Framework ─────────────────────────────────────────────────────────────
# Used to be AllowAny on every endpoint -- anyone on the internet, logged
# in or not, could read or write every vehicle/user/GPS log. Every request
# now needs the token issued by /clients/login/ (see vehicles/auth.py),
# except that login endpoint itself which opts out explicitly.
REST_FRAMEWORK = {
    'DEFAULT_AUTHENTICATION_CLASSES': ['vehicles.auth.ClientTokenAuthentication'],
    'DEFAULT_PERMISSION_CLASSES':     ['rest_framework.permissions.IsAuthenticated'],
    'DEFAULT_THROTTLE_CLASSES':       ['vehicles.throttling.ClientRequestLimitThrottle'],
    'DEFAULT_THROTTLE_RATES': {
        'login':      '10/min',  # brute-force guard on the login endpoint, keyed by IP
        'otp_verify': '20/min',  # brute-force guard on the OTP-code endpoint, keyed by IP
        'otp_resend': '3/min',   # each resend sends a real Telegram message, keep this tight
    },
    'DEFAULT_RENDERER_CLASSES':   ['rest_framework.renderers.JSONRenderer'],
}

# ── CORS ───────────────────────────────────────────────────────────────────────
# Used to accept a request from ANY website, which combined with the open
# API above meant any page on the internet could call it from a visitor's
# browser. Restricted to where the app is actually served from -- override
# with a comma-separated CORS_ALLOWED_ORIGINS env var if a domain gets
# pointed at this server later.
CORS_ALLOW_ALL_ORIGINS = False
CORS_ALLOWED_ORIGINS = config(
    'CORS_ALLOWED_ORIGINS',
    default='http://208.122.29.50,http://localhost:5173,http://127.0.0.1:5173'
).split(',')

# ── Telegram OTP login ──────────────────────────────────────────────────────────
# Set these in backend/.env (never commit the real token). Get TELEGRAM_BOT_TOKEN
# from @BotFather. TELEGRAM_BOT_USERNAME is just the bot's @handle (no leading
# @), shown to admins/users so they know which bot to message to link their
# phone number -- see vehicles/telegram_bot.py and the poll_telegram command.
TELEGRAM_BOT_TOKEN    = config('TELEGRAM_BOT_TOKEN', default='')
TELEGRAM_BOT_USERNAME = config('TELEGRAM_BOT_USERNAME', default='')

LANGUAGE_CODE = 'en-us'
TIME_ZONE     = 'Asia/Phnom_Penh'
USE_I18N      = True
USE_TZ        = True

STATIC_URL = '/static/'
DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'
