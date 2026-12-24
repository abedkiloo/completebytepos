"""
Django settings for CompleteBytePOS project.
All deployment-specific values come from environment variables — see .env.example.
"""
import sys
from datetime import timedelta
from pathlib import Path

from dotenv import load_dotenv

from config.cache import build_caches
from config.database import build_databases
from config.env import (
    env_bool,
    env_csv_or_lines,
    env_int,
    env_list,
    env_path,
    env_str,
    is_ip_like_host,
    merge_unique_list,
    normalize_public_host,
    public_host_origins,
)

# Build paths inside the project like this: BASE_DIR / 'subdir'.
BASE_DIR = Path(__file__).resolve().parent.parent

# Load .env: workspace root (be+fe layout) overrides be/.env
load_dotenv(BASE_DIR / '.env')
load_dotenv(BASE_DIR.parent / '.env', override=True)

# ---------------------------------------------------------------------------
# Core
# ---------------------------------------------------------------------------
_INSECURE_SECRET_FALLBACK = 'django-insecure-change-me-before-production'
SECRET_KEY = env_str('SECRET_KEY', _INSECURE_SECRET_FALLBACK)
DEBUG = env_bool('DEBUG', True)
# Refuse the documented insecure default outside local DEBUG (deploy misconfig).
if not DEBUG and SECRET_KEY == _INSECURE_SECRET_FALLBACK:
    raise RuntimeError(
        'SECRET_KEY must be set to a unique value when DEBUG=False.'
    )

# Fresh-install wipe: allowed only on empty DBs, or when both of these are set.
ALLOW_DESTRUCTIVE_FRESH_INSTALL = env_bool('ALLOW_DESTRUCTIVE_FRESH_INSTALL', False)
FRESH_INSTALL_SECRET = env_str('FRESH_INSTALL_SECRET', '')

# Daraja STK callback hardening (optional in local/sandbox).
DARAJA_CALLBACK_SECRET = env_str('DARAJA_CALLBACK_SECRET', '')
DARAJA_CALLBACK_IPS = env_list('DARAJA_CALLBACK_IPS', [])

# Optional: require session/JWT before serving /media/. Default off because
# <img src> cannot send Bearer tokens; prefer unguessable paths + upload checks.
MEDIA_REQUIRE_AUTH = env_bool('MEDIA_REQUIRE_AUTH', False)

# Docker internals only. Never add scanner Hosts or bridge IPs (172.18.x.x).
_DOCKER_ALLOWED_HOSTS = [
    'localhost',
    '127.0.0.1',
    '0.0.0.0',
    'backend',
    'frontend',
    'completebytepos_backend',
]
PUBLIC_HOST = normalize_public_host(
    env_str('PUBLIC_HOST') or env_str('SERVER_IP') or env_str('SERVER_PUBLIC_IP')
)
# Hostnames only — strip accidental https:// from ALLOWED_HOSTS (common misconfig).
ALLOWED_HOSTS = merge_unique_list(
    [normalize_public_host(h) for h in env_list('ALLOWED_HOSTS', _DOCKER_ALLOWED_HOSTS)],
    _DOCKER_ALLOWED_HOSTS,
    [PUBLIC_HOST] if PUBLIC_HOST else [],
)
_PUBLIC_ORIGINS = public_host_origins(PUBLIC_HOST)

# ---------------------------------------------------------------------------
# Application
# ---------------------------------------------------------------------------
INSTALLED_APPS = [
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',
    'rest_framework',
    'rest_framework_simplejwt',
    'rest_framework_simplejwt.token_blacklist',
    'corsheaders',
    'products',
    'sales',
    'inventory',
    'store',
    'accounts',
    'reports',
    'barcodes',
    'expenses',
    'accounting',
    'income',
    'bankaccounts',
    'transfers',
    'suppliers',
    'employees',
    'appraisals',
    'payroll',
    'daily_notes',
    'agents',
    'dispatch',
    'delivery',
    'payments',
    'messaging',
    'settings',
    'approvals',
    'idempotency',
    'cms',
]

MIDDLEWARE = [
    'django.middleware.security.SecurityMiddleware',
    'django.contrib.sessions.middleware.SessionMiddleware',
    'corsheaders.middleware.CorsMiddleware',
    'django.middleware.common.CommonMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'accounts.middleware.PasswordChangeRequiredMiddleware',
    'idempotency.middleware.IdempotencyMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
    'django.middleware.clickjacking.XFrameOptionsMiddleware',
]

try:
    import whitenoise  # noqa: F401

    MIDDLEWARE.insert(1, 'whitenoise.middleware.WhiteNoiseMiddleware')
except ImportError:
    pass

ROOT_URLCONF = 'config.urls'

TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        'DIRS': [],
        'APP_DIRS': True,
        'OPTIONS': {
            'context_processors': [
                'django.template.context_processors.debug',
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
            ],
        },
    },
]

WSGI_APPLICATION = 'config.wsgi.application'

# ---------------------------------------------------------------------------
# Database
# ---------------------------------------------------------------------------
RUNNING_TESTS = 'test' in sys.argv
DATABASES = build_databases(base_dir=BASE_DIR, running_tests=RUNNING_TESTS)

# LocMem only for now (no Redis). Leave REDIS_URL unset; prefer 1 Gunicorn
# worker × more threads so cache/throttles stay in-process. Redis later.
CACHES = build_caches(running_tests=RUNNING_TESTS)

# ---------------------------------------------------------------------------
# Auth / i18n
# ---------------------------------------------------------------------------
AUTH_PASSWORD_VALIDATORS = [
    {'NAME': 'django.contrib.auth.password_validation.UserAttributeSimilarityValidator'},
    {'NAME': 'django.contrib.auth.password_validation.MinimumLengthValidator'},
    {'NAME': 'django.contrib.auth.password_validation.CommonPasswordValidator'},
    {'NAME': 'django.contrib.auth.password_validation.NumericPasswordValidator'},
]

LANGUAGE_CODE = env_str('LANGUAGE_CODE', 'en-us')
TIME_ZONE = env_str('TIME_ZONE', 'Africa/Nairobi')
USE_I18N = True
USE_TZ = True
# Digits only, no plus. Applied when saving customer/user/supplier/employee phones.
DEFAULT_PHONE_COUNTRY_CODE = env_str('DEFAULT_PHONE_COUNTRY_CODE', '254')

# ---------------------------------------------------------------------------
# Static / media
# ---------------------------------------------------------------------------
STATIC_URL = env_str('STATIC_URL', '/static/')
STATIC_ROOT = env_path('STATIC_ROOT', BASE_DIR / 'staticfiles')

try:
    import whitenoise  # noqa: F401

    STATICFILES_STORAGE = env_str(
        'STATICFILES_STORAGE',
        'whitenoise.storage.CompressedManifestStaticFilesStorage',
    )
except ImportError:
    pass

# Four catalog photos, each up to 2 MiB, travel in one save.
DATA_UPLOAD_MAX_MEMORY_SIZE = 12 * 1024 * 1024
FILE_UPLOAD_MAX_MEMORY_SIZE = 3 * 1024 * 1024

MEDIA_URL = env_str('MEDIA_URL', '/media/')
# Avoid Docker /app paths during manage.py test / pytest (local .env often sets MEDIA_ROOT=/app/media).
_argv0 = Path(sys.argv[0]).name if sys.argv else ''
_running_tests = (
    'test' in sys.argv
    or 'pytest' in _argv0
    or any('pytest' in (a or '') for a in sys.argv)
)
if _running_tests:
    MEDIA_ROOT = BASE_DIR / 'test_media'
else:
    MEDIA_ROOT = env_path('MEDIA_ROOT', BASE_DIR / 'media')
# Serve uploads from Django/gunicorn when not using S3 (required when DEBUG=False).
SERVE_MEDIA = env_bool('SERVE_MEDIA', True)
# Browser-facing base for image_url (nginx on FRONTEND_PORT proxies /media/ → backend).
MEDIA_PUBLIC_BASE_URL = env_str('MEDIA_PUBLIC_BASE_URL')
MEDIA_PUBLIC_PORT = env_int('MEDIA_PUBLIC_PORT', 0) or None
# In DEBUG, CRA serves the app on :3000 without /media unless setupProxy is used;
# prefer relative /media/ URLs from the API (absolute base is set in production).
if not MEDIA_PUBLIC_BASE_URL and PUBLIC_HOST and not DEBUG:
    _fe_port = env_str('FRONTEND_PORT', '3000')
    _use_https = env_bool('USE_SECURE_PROXY_SSL_HEADER', False) or not is_ip_like_host(
        PUBLIC_HOST
    )
    _scheme = 'https' if _use_https else 'http'
    # Domain behind host nginx on :443 — no :3000 in browser URLs.
    if _use_https and not is_ip_like_host(PUBLIC_HOST) and ':' not in PUBLIC_HOST:
        MEDIA_PUBLIC_BASE_URL = f'{_scheme}://{PUBLIC_HOST}'
        MEDIA_PUBLIC_PORT = None
    else:
        MEDIA_PUBLIC_BASE_URL = f'{_scheme}://{PUBLIC_HOST}:{_fe_port}'
        if MEDIA_PUBLIC_PORT is None:
            try:
                MEDIA_PUBLIC_PORT = int(_fe_port)
            except ValueError:
                MEDIA_PUBLIC_PORT = 3000

DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'

# ---------------------------------------------------------------------------
# REST / JWT
# ---------------------------------------------------------------------------
REST_FRAMEWORK = {
    'DEFAULT_AUTHENTICATION_CLASSES': [
        'rest_framework_simplejwt.authentication.JWTAuthentication',
    ],
    'DEFAULT_PERMISSION_CLASSES': [
        'rest_framework.permissions.IsAuthenticated',
    ],
    'DEFAULT_FILTER_BACKENDS': [
        'utils.list_ordering.NameSavedOrderingFilter',
    ],
    'DEFAULT_PAGINATION_CLASS': 'utils.pagination.StandardResultsSetPagination',
    'PAGE_SIZE': env_int('API_PAGE_SIZE', 10),
    'DEFAULT_RENDERER_CLASSES': [
        'rest_framework.renderers.JSONRenderer',
    ],
    'DEFAULT_PARSER_CLASSES': [
        'rest_framework.parsers.JSONParser',
        'rest_framework.parsers.FormParser',
        'rest_framework.parsers.MultiPartParser',
    ],
    'EXCEPTION_HANDLER': 'config.exceptions.custom_exception_handler',
    'URL_FORMAT_OVERRIDE': None,
    'FORMAT_SUFFIX_KWARG': None,
    'DEFAULT_THROTTLE_RATES': {
        'login': env_str('THROTTLE_LOGIN_RATE', '10/min'),
        'sms_blast': env_str('THROTTLE_SMS_BLAST_RATE', '5/hour'),
        # Expensive authenticated reads only (applied per-view). Sale checkout
        # stays unthrottled so cashiers are never blocked mid-tender.
        'reports': env_str('THROTTLE_REPORTS_RATE', '120/min'),
        'heavy_read': env_str('THROTTLE_HEAVY_READ_RATE', '60/min'),
    },
}

# Short TTL for idempotent report aggregates (product trends). 0 disables.
REPORT_CACHE_SECONDS = env_int('REPORT_CACHE_SECONDS', 20)

SIMPLE_JWT = {
    'ACCESS_TOKEN_LIFETIME': timedelta(minutes=env_int('JWT_ACCESS_TOKEN_MINUTES', 30)),
    'REFRESH_TOKEN_LIFETIME': timedelta(days=env_int('JWT_REFRESH_TOKEN_DAYS', 7)),
    'ROTATE_REFRESH_TOKENS': env_bool('JWT_ROTATE_REFRESH_TOKENS', True),
    'BLACKLIST_AFTER_ROTATION': env_bool('JWT_BLACKLIST_AFTER_ROTATION', True),
    'UPDATE_LAST_LOGIN': env_bool('JWT_UPDATE_LAST_LOGIN', False),
    'ALGORITHM': env_str('JWT_ALGORITHM', 'HS256'),
    'SIGNING_KEY': env_str('JWT_SIGNING_KEY', SECRET_KEY),
    'AUTH_HEADER_TYPES': tuple(
        env_list('JWT_AUTH_HEADER_TYPES', ['Bearer'])
    ),
    'AUTH_HEADER_NAME': env_str('JWT_AUTH_HEADER_NAME', 'HTTP_AUTHORIZATION'),
    'USER_ID_FIELD': 'id',
    'USER_ID_CLAIM': 'user_id',
    'AUTH_TOKEN_CLASSES': ('rest_framework_simplejwt.tokens.AccessToken',),
    'TOKEN_TYPE_CLAIM': 'token_type',
}

# ---------------------------------------------------------------------------
# Security (cookies / HTTPS)
# ---------------------------------------------------------------------------
CSRF_TRUSTED_ORIGINS = merge_unique_list(
    env_csv_or_lines(
        'CSRF_TRUSTED_ORIGINS',
        [
            'http://localhost:3000',
            'http://127.0.0.1:3000',
            'http://localhost:8000',
        ],
    ),
    _PUBLIC_ORIGINS,
)
CSRF_COOKIE_HTTPONLY = env_bool('CSRF_COOKIE_HTTPONLY', False)
CSRF_COOKIE_SAMESITE = env_str('CSRF_COOKIE_SAMESITE', 'Lax')
CSRF_COOKIE_SECURE = env_bool('CSRF_COOKIE_SECURE', False)

SESSION_COOKIE_HTTPONLY = env_bool('SESSION_COOKIE_HTTPONLY', True)
SESSION_COOKIE_SAMESITE = env_str('SESSION_COOKIE_SAMESITE', 'Lax')
SESSION_COOKIE_SECURE = env_bool('SESSION_COOKIE_SECURE', False)

SECURE_SSL_REDIRECT = env_bool('SECURE_SSL_REDIRECT', False)
if env_bool('USE_SECURE_PROXY_SSL_HEADER', False):
    SECURE_PROXY_SSL_HEADER = ('HTTP_X_FORWARDED_PROTO', 'https')

# ---------------------------------------------------------------------------
# CORS
# ---------------------------------------------------------------------------
CORS_ALLOW_ALL_ORIGINS = env_bool('CORS_ALLOW_ALL_ORIGINS', DEBUG)
CORS_ALLOW_CREDENTIALS = env_bool('CORS_ALLOW_CREDENTIALS', True)

_default_cors_origins = [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:8000',
    'http://frontend:80',
    'http://frontend',
]
# Marketing website (static site) that reads /api/public/website/.
WEBSITE_PUBLIC_ORIGINS = env_csv_or_lines(
    'WEBSITE_PUBLIC_ORIGINS',
    [


        'https://omuwenga.com',
        'http://omuwenga.com',
    ],
)
WEBSITE_SHOW_PRICES = env_bool('WEBSITE_SHOW_PRICES', False)
# One shared secret for the marketing site. Required on /api/public/website/.
# Send it as X-Website-Key or Authorization: Bearer. Empty refuses every caller.
WEBSITE_API_KEY = env_str('WEBSITE_API_KEY', '')

CORS_ALLOWED_ORIGINS = merge_unique_list(
    env_csv_or_lines('CORS_ALLOWED_ORIGINS', _default_cors_origins),
    _PUBLIC_ORIGINS,
    WEBSITE_PUBLIC_ORIGINS,
)

_extra_cors_headers = env_csv_or_lines(
    'CORS_EXTRA_ALLOWED_HEADERS',
    ['x-branch-id', 'X-Branch-ID', 'x-website-key', 'X-Website-Key', 'ngrok-skip-browser-warning'],
)
# SPA / Flutter always send X-Client-Channel. Keep it allowed even when
# .env overrides CORS_EXTRA_ALLOWED_HEADERS without that name.
for _cors_header in ('x-client-channel', 'X-Client-Channel'):
    if _cors_header not in _extra_cors_headers:
        _extra_cors_headers.append(_cors_header)
try:
    from corsheaders.defaults import default_headers

    CORS_ALLOWED_HEADERS = list(default_headers) + _extra_cors_headers
except ImportError:
    CORS_ALLOWED_HEADERS = [
        'accept',
        'accept-encoding',
        'authorization',
        'content-type',
        'origin',
        'user-agent',
        'x-csrftoken',
        'x-requested-with',
        *_extra_cors_headers,
    ]
# django-cors-headers reads CORS_ALLOW_HEADERS (not CORS_ALLOWED_HEADERS).
CORS_ALLOW_HEADERS = list(CORS_ALLOWED_HEADERS)

CORS_ALLOW_METHODS = env_csv_or_lines(
    'CORS_ALLOW_METHODS',
    ['DELETE', 'GET', 'OPTIONS', 'PATCH', 'POST', 'PUT'],
)

_cors_regex_default = [
    r'^https://.*\.ngrok-free\.app$',
    r'^https://.*\.ngrok\.io$',
    r'^https://.*\.ngrok\.app$',
]
CORS_ALLOWED_ORIGIN_REGEXES = env_csv_or_lines(
    'CORS_ALLOWED_ORIGIN_REGEXES',
    _cors_regex_default,
)

CORS_EXPOSE_HEADERS = env_csv_or_lines(
    'CORS_EXPOSE_HEADERS',
    ['content-type', 'authorization'],
)
CORS_PREFLIGHT_MAX_AGE = env_int('CORS_PREFLIGHT_MAX_AGE', 86400)

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------
LOG_LEVEL = env_str('LOG_LEVEL', 'INFO')
DJANGO_LOG_LEVEL = env_str('DJANGO_LOG_LEVEL', LOG_LEVEL)
DJANGO_REQUEST_LOG_LEVEL = env_str('DJANGO_REQUEST_LOG_LEVEL', 'ERROR')

_LOG_HANDLERS = {
    'console': {
        'level': LOG_LEVEL,
        'class': 'logging.StreamHandler',
        'formatter': 'simple',
    },
}
if not RUNNING_TESTS:
    logs_dir = env_path('LOG_DIR', BASE_DIR / 'logs')
    # Local manage.py against a Docker-oriented .env (LOG_DIR=/app/logs).
    if str(logs_dir).startswith('/app') and not Path('/app').exists():
        logs_dir = BASE_DIR / 'logs'
    logs_dir.mkdir(parents=True, exist_ok=True)
    _LOG_HANDLERS['file'] = {
        'level': env_str('LOG_FILE_LEVEL', 'ERROR'),
        'class': 'logging.FileHandler',
        'filename': logs_dir / 'error.log',
        'formatter': 'verbose',
    }
    _LOG_HANDLERS['api_file'] = {
        'level': env_str('LOG_API_FILE_LEVEL', 'INFO'),
        'class': 'logging.FileHandler',
        'filename': logs_dir / 'api.log',
        'formatter': 'verbose',
    }

_FILE_HANDLERS = ['file'] if 'file' in _LOG_HANDLERS else ['console']

LOGGING = {
    'version': 1,
    'disable_existing_loggers': False,
    'formatters': {
        'verbose': {
            'format': '{levelname} {asctime} [{module}] {message}',
            'style': '{',
            'datefmt': '%Y-%m-%d %H:%M:%S',
        },
        'simple': {
            'format': '{levelname} {asctime} {message}',
            'style': '{',
            'datefmt': '%Y-%m-%d %H:%M:%S',
        },
    },
    'handlers': _LOG_HANDLERS,
    'root': {
        'handlers': ['console'],
        'level': LOG_LEVEL,
    },
    'loggers': {
        'django': {
            'handlers': ['console'],
            'level': DJANGO_LOG_LEVEL,
            'propagate': False,
        },
        'django.request': {
            'handlers': _FILE_HANDLERS,
            'level': DJANGO_REQUEST_LOG_LEVEL,
            'propagate': False,
        },
        # Internet scanners send fake Host headers. Reject them; do not log a
        # full traceback for every probe.
        'django.security.DisallowedHost': {
            'handlers': ['console'],
            'level': 'WARNING',
            'propagate': False,
        },
        'settings': {'handlers': ['console'], 'level': LOG_LEVEL, 'propagate': False},
        'sales': {'handlers': ['console'], 'level': LOG_LEVEL, 'propagate': False},
        'inventory': {'handlers': ['console'], 'level': LOG_LEVEL, 'propagate': False},
        'barcodes': {'handlers': _FILE_HANDLERS, 'level': 'ERROR', 'propagate': False},
        'config': {'handlers': _FILE_HANDLERS, 'level': 'ERROR', 'propagate': False},
        'corsheaders': {
            'handlers': ['console'],
            'level': env_str('CORS_LOG_LEVEL', 'WARNING'),
            'propagate': False,
        },
        'accounts': {
            'handlers': ['console', *_FILE_HANDLERS],
            'level': LOG_LEVEL,
            'propagate': False,
        },
    },
}

# ---------------------------------------------------------------------------
# Daraja / SMS (S10) — secrets from env only; never exposed to mobile clients
# ---------------------------------------------------------------------------
DARAJA_ENV = env_str('DARAJA_ENV', 'sandbox')
DARAJA_CONSUMER_KEY = env_str('DARAJA_CONSUMER_KEY', '')
DARAJA_CONSUMER_SECRET = env_str('DARAJA_CONSUMER_SECRET', '')
DARAJA_SHORTCODE = env_str('DARAJA_SHORTCODE', '174379')
DARAJA_PASSKEY = env_str('DARAJA_PASSKEY', '')
DARAJA_CALLBACK_URL = env_str('DARAJA_CALLBACK_URL', '')
SMS_BRAND_BLURB = env_str(
    'SMS_BRAND_BLURB',
    'Thank you for shopping with {store_name}.',
)
PUBLIC_INVOICE_BASE_URL = env_str('PUBLIC_INVOICE_BASE_URL', 'https://example.com/i')
# SMS: Mobile Sasa (preferred) — https://docs.mobilesasa.com/sms/send
# Set SMS_PROVIDER=mobilesasa (or leave blank when token+sender are set).
# UAT never sends live SMS (STACK_NAME / PUBLIC_HOST contain "uat").
STACK_NAME = env_str('STACK_NAME', '')
_SMS_UAT_HOST = bool(PUBLIC_HOST and 'uat.' in PUBLIC_HOST.lower())
_SMS_UAT_STACK = 'uat' in STACK_NAME.lower()
SMS_LIVE_DISABLED = _SMS_UAT_HOST or _SMS_UAT_STACK
SMS_PROVIDER = 'fake' if SMS_LIVE_DISABLED else env_str('SMS_PROVIDER', '')
MOBILESASA_API_TOKEN = '' if SMS_LIVE_DISABLED else env_str('MOBILESASA_API_TOKEN', '')
MOBILESASA_SENDER_ID = '' if SMS_LIVE_DISABLED else env_str('MOBILESASA_SENDER_ID', '')
AFRICASTALKING_API_KEY = '' if SMS_LIVE_DISABLED else env_str('AFRICASTALKING_API_KEY', '')
AFRICASTALKING_USERNAME = '' if SMS_LIVE_DISABLED else env_str('AFRICASTALKING_USERNAME', '')

# Google Maps Platform — Routes API only. Browser and app keys never live here.
# See docs/MAPS.md. Leave the placeholder until billing keys are issued.
GOOGLE_MAPS_SERVER_KEY = env_str('GOOGLE_MAPS_SERVER_KEY', '')
