"""
Long-polls Telegram's getUpdates endpoint to link a Client's phone number
to their Telegram chat so OTP login can message them later.

Why polling instead of a webhook: Telegram webhooks must be HTTPS, and this
server is currently plain HTTP (no domain/SSL yet). Long-polling only makes
OUTBOUND requests to Telegram, so it needs nothing public-facing at all --
it works exactly the same whether or not this site ever gets HTTPS.

What it does, forever, in a loop:
  1. Ask Telegram for any new messages since the last one we saw.
  2. For each message that shares a contact (the person tapped the
     "Share Contact" button after messaging the bot), normalize that
     phone number and look for a Client row with a matching phone_number.
  3. If found, save that chat's id as the Client's telegram_chat_id and
     reply confirming the link. If not found, reply saying the number
     isn't recognized (an admin needs to set it on the Users page first).
  4. On a plain /start with no contact yet, reply with instructions to
     tap "Share Contact".

Intended to run as a long-lived systemd service (see the project's deploy
notes), not invoked ad hoc -- but safe to Ctrl+C and restart any time; it
resumes from Telegram's own update offset, nothing is lost or re-processed.

    python manage.py poll_telegram
"""
import time

import requests
from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from vehicles.models import Client
from vehicles.telegram_bot import phones_match, send_message, send_contact_request, API_BASE

POLL_TIMEOUT_SECONDS = 30  # Telegram long-poll timeout per request


class Command(BaseCommand):
    help = "Long-polls Telegram for new messages and links shared contacts to Client accounts."

    def handle(self, *args, **options):
        if not settings.TELEGRAM_BOT_TOKEN:
            raise CommandError(
                'TELEGRAM_BOT_TOKEN is not set in backend/.env -- add it (from @BotFather) and restart.'
            )

        self.stdout.write(self.style.SUCCESS('Telegram polling started. Ctrl+C to stop.'))
        offset = None
        while True:
            try:
                updates = self._get_updates(offset)
            except requests.RequestException as e:
                # A transient network hiccup talking to Telegram shouldn't
                # kill the whole service -- log it and keep going.
                self.stderr.write(f'Telegram getUpdates failed, retrying: {e}')
                time.sleep(5)
                continue

            for update in updates:
                offset = update['update_id'] + 1
                self._handle_update(update)

    def _get_updates(self, offset):
        url = API_BASE.format(token=settings.TELEGRAM_BOT_TOKEN, method='getUpdates')
        params = {'timeout': POLL_TIMEOUT_SECONDS}
        if offset is not None:
            params['offset'] = offset
        # A couple of seconds of slack over Telegram's own long-poll timeout
        # so the HTTP request itself doesn't time out first.
        resp = requests.post(url, json=params, timeout=POLL_TIMEOUT_SECONDS + 10)
        data = resp.json()
        if not data.get('ok'):
            raise requests.RequestException(data.get('description', 'unknown error'))
        return data['result']

    def _handle_update(self, update):
        message = update.get('message')
        if not message:
            return
        chat_id = message['chat']['id']
        contact = message.get('contact')

        if contact and contact.get('phone_number'):
            self._link_contact(chat_id, contact['phone_number'])
            return

        text = (message.get('text') or '').strip()
        if text.startswith('/start'):
            send_contact_request(
                chat_id,
                "Welcome! To receive your login codes here, tap the button below "
                "to share your contact -- it must be the same phone number your "
                "admin set on your account."
            )

    def _link_contact(self, chat_id, phone_number):
        match = None
        for client in Client.objects.exclude(phone_number='').exclude(phone_number__isnull=True):
            if phones_match(client.phone_number, phone_number):
                match = client
                break

        if not match:
            send_message(
                chat_id,
                "This phone number isn't on any account yet. Ask your admin to "
                "add it on the Users page, then message me again."
            )
            return

        match.telegram_chat_id = str(chat_id)
        match.save(update_fields=['telegram_chat_id'])
        send_message(
            chat_id,
            f"Linked! You'll now receive login codes here for the account \"{match.username}\".",
            reply_markup={'remove_keyboard': True},
        )
