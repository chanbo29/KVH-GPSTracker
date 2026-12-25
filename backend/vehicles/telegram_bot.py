# Thin wrapper around the Telegram Bot HTTP API. Everything here is an
# OUTBOUND https request to api.telegram.org (sendMessage, getUpdates) --
# none of it needs this server to have its own HTTPS/SSL set up, since we
# never receive an inbound webhook call from Telegram. See
# management/commands/poll_telegram.py for the inbound side (long-polling
# getUpdates instead of a webhook, for the same reason).
import re
import requests
from django.conf import settings

API_BASE = 'https://api.telegram.org/bot{token}/{method}'


class TelegramNotConfigured(Exception):
    pass


def _call(method, **params):
    if not settings.TELEGRAM_BOT_TOKEN:
        raise TelegramNotConfigured('TELEGRAM_BOT_TOKEN is not set in backend/.env')
    url = API_BASE.format(token=settings.TELEGRAM_BOT_TOKEN, method=method)
    resp = requests.post(url, json=params, timeout=10)
    data = resp.json()
    if not data.get('ok'):
        raise RuntimeError(f"Telegram API error: {data.get('description', data)}")
    return data['result']


def send_message(chat_id, text, reply_markup=None, parse_mode=None):
    params = {'chat_id': chat_id, 'text': text}
    if reply_markup is not None:
        params['reply_markup'] = reply_markup
    if parse_mode is not None:
        params['parse_mode'] = parse_mode
    return _call('sendMessage', **params)


def send_contact_request(chat_id, text):
    """A message with a one-tap "Share my contact" button, instead of
    making the person dig through Telegram's attachment menu by hand."""
    return send_message(chat_id, text, reply_markup={
        'keyboard': [[{'text': 'Share my contact', 'request_contact': True}]],
        'one_time_keyboard': True,
        'resize_keyboard': True,
    })


def send_otp(chat_id, code):
    # Wrapping the code in <code> (HTML parse_mode) renders it bold/
    # monospace AND makes it tap-to-copy in every Telegram client (mobile,
    # desktop, web) -- no custom keyboard/button needed for that, Telegram
    # does it natively for anything in a <code> tag.
    #
    # The code is the very first thing in the message (not tucked after a
    # heading/blank line) because a phone's lock-screen/banner preview only
    # shows the opening part of the text -- leading with the digits means
    # the code is readable right there, without opening Telegram at all
    # (as long as the user's own "Show previews" notification setting for
    # Telegram is on; that's a phone setting, not something this app
    # controls).
    return send_message(
        chat_id,
        f"🔐 <code>{code}</code> is your KVH Fleet login code.\n"
        f"Tap it to copy. Expires in 5 minutes.\n\n"
        f"If you didn't try to log in, you can ignore this message.",
        parse_mode='HTML',
    )


def normalize_phone(raw):
    """Strip everything but digits -- turns '+855 12 345 678' into
    '85512345678'. Doesn't handle the leading-0-vs-country-code mismatch
    on its own; use phones_match() to compare two numbers."""
    if not raw:
        return ''
    return re.sub(r'\D', '', raw)


def phones_match(a, b):
    """True if two phone numbers are the same subscriber number, allowing
    for the two formats people actually type/send:
      - local, with a leading trunk '0' ('012 345 678')
      - international, with the country code instead ('+855123456 78')
    Comparing only the last 8 digits sidesteps that mismatch without
    needing to know the country code -- an admin typing a Cambodian
    number locally and a user's phone sharing it internationally (as
    Telegram's contact-share always does) still match."""
    da, db = normalize_phone(a), normalize_phone(b)
    if not da or not db:
        return False
    return da[-8:] == db[-8:]
