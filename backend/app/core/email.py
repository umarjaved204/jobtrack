"""Outgoing email (verification and password-reset links; ADR 0002).

Senders take a fully built message and deliver it. Which one runs is `EMAIL_DELIVERY`:

- `smtp`: plain SMTP to `SMTP_HOST:SMTP_PORT`. Local dev and e2e point it at Mailpit, a mail
  catcher (docker-compose `mailpit`). No TLS or auth: it's for a catcher on the same network,
  not a real relay (Render's free plan blocks outbound SMTP anyway).
- `disabled`: nothing is sent. The deployed demo runs like this; the UI hides what depends on
  email instead of claiming one was sent.

Emails carry single-use tokens, so their bodies and links are never logged, and neither is
the recipient: logs name the kind of email only.
"""

import logging
import smtplib
from dataclasses import dataclass
from email.message import EmailMessage
from enum import StrEnum
from typing import Protocol

from app.core.config import Settings, get_settings

logger = logging.getLogger(__name__)


class EmailKind(StrEnum):
    VERIFY_EMAIL = "verify_email"
    PASSWORD_RESET = "password_reset"  # noqa: S105  # an email kind, not a password


@dataclass(frozen=True)
class OutgoingEmail:
    to: str
    subject: str
    text: str
    kind: EmailKind


class EmailDeliveryError(Exception):
    """The message couldn't be handed over. The message text never includes the email."""


class EmailSender(Protocol):
    def send(self, email: OutgoingEmail) -> None:
        """Deliver `email` or raise EmailDeliveryError."""
        ...


class SmtpEmailSender:
    def __init__(self, *, host: str, port: int, from_address: str, timeout: float) -> None:
        self.host = host
        self.port = port
        self.from_address = from_address
        self.timeout = timeout

    def send(self, email: OutgoingEmail) -> None:
        message = EmailMessage()
        message["From"] = self.from_address
        message["To"] = email.to
        message["Subject"] = email.subject
        message.set_content(email.text)
        try:
            with smtplib.SMTP(self.host, self.port, timeout=self.timeout) as smtp:
                smtp.send_message(message)
        except (OSError, smtplib.SMTPException) as exc:
            # smtplib's own messages can quote the recipient; keep only the exception type.
            raise EmailDeliveryError(f"SMTP delivery failed ({type(exc).__name__})") from None


class DisabledEmailSender:
    """For EMAIL_DELIVERY=disabled. Callers check `email_delivery_enabled()` first and never
    get here; reaching it is a bug, so it fails loudly instead of pretending to send."""

    def send(self, email: OutgoingEmail) -> None:
        raise EmailDeliveryError(f"Email delivery is disabled ({email.kind})")


def email_delivery_enabled(settings: Settings | None = None) -> bool:
    return (settings or get_settings()).email_delivery != "disabled"


def get_email_sender() -> EmailSender:
    """FastAPI dependency; tests override it with a recording fake (tests/fake_email.py)."""
    settings = get_settings()
    if settings.email_delivery == "smtp":
        return SmtpEmailSender(
            host=settings.smtp_host,
            port=settings.smtp_port,
            from_address=settings.email_from,
            timeout=settings.smtp_timeout_seconds,
        )
    return DisabledEmailSender()


def deliver(sender: EmailSender, email: OutgoingEmail) -> None:
    """Send without raising, for background tasks after the response: a failed send is
    logged (kind only) and the user can ask for another email."""
    try:
        sender.send(email)
    except EmailDeliveryError as exc:
        logger.warning("Email not sent: %s (%s)", email.kind, exc)
    else:
        logger.info("Email sent: %s", email.kind)
