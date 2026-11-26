import logging
import smtplib
from email.message import EmailMessage
from typing import Any, ClassVar, Self

import pytest

from app.core import email as email_module
from app.core.config import Settings
from app.core.email import (
    DisabledEmailSender,
    EmailDeliveryError,
    EmailKind,
    OutgoingEmail,
    SmtpEmailSender,
    deliver,
    email_delivery_enabled,
    get_email_sender,
)
from tests.fake_email import FakeEmailSender

TOKEN_LINK = "http://localhost:5173/verify-email#token=s3cr3t-single-use-token"
MESSAGE = OutgoingEmail(
    to="amara.osei@mailbox-ok.com",
    subject="Confirm your email for JobTrack",
    text=f"Open this link to confirm your email:\n{TOKEN_LINK}\n",
    kind=EmailKind.VERIFY_EMAIL,
)


class RecordingSMTP:
    """Stands in for smtplib.SMTP: records the connection and what was sent."""

    instances: ClassVar[list["RecordingSMTP"]] = []

    def __init__(self, host: str, port: int, timeout: float) -> None:
        self.address = (host, port, timeout)
        self.messages: list[EmailMessage] = []
        RecordingSMTP.instances.append(self)

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def send_message(self, message: EmailMessage) -> dict[str, Any]:
        self.messages.append(message)
        return {}


@pytest.fixture
def smtp(monkeypatch: pytest.MonkeyPatch) -> type[RecordingSMTP]:
    RecordingSMTP.instances = []
    monkeypatch.setattr(smtplib, "SMTP", RecordingSMTP)
    return RecordingSMTP


def smtp_sender() -> SmtpEmailSender:
    return SmtpEmailSender(
        host="mailpit", port=1025, from_address="JobTrack <no-reply@jobtrack.local>", timeout=5.0
    )


def test_smtp_sender_sends_a_plain_text_message(smtp: type[RecordingSMTP]) -> None:
    smtp_sender().send(MESSAGE)

    [connection] = smtp.instances
    assert connection.address == ("mailpit", 1025, 5.0)
    [sent] = connection.messages
    assert sent["From"] == "JobTrack <no-reply@jobtrack.local>"
    assert sent["To"] == MESSAGE.to
    assert sent["Subject"] == MESSAGE.subject
    assert sent.get_content_type() == "text/plain"
    assert TOKEN_LINK in sent.get_content()


@pytest.mark.parametrize(
    "error",
    [
        ConnectionRefusedError(111, "Connection refused"),
        TimeoutError("timed out"),
        smtplib.SMTPRecipientsRefused({"amara.osei@mailbox-ok.com": (550, b"no such user")}),
    ],
)
def test_smtp_failures_become_delivery_errors_without_the_address(
    monkeypatch: pytest.MonkeyPatch, error: Exception
) -> None:
    def failing_smtp(*_: object, **__: object) -> None:
        raise error

    monkeypatch.setattr(smtplib, "SMTP", failing_smtp)

    with pytest.raises(EmailDeliveryError) as raised:
        smtp_sender().send(MESSAGE)

    assert "amara.osei" not in str(raised.value)
    assert raised.value.__cause__ is None  # not chained: the cause can quote the recipient


def test_disabled_sender_refuses_instead_of_pretending() -> None:
    with pytest.raises(EmailDeliveryError, match="disabled"):
        DisabledEmailSender().send(MESSAGE)


def test_deliver_logs_the_kind_only(caplog: pytest.LogCaptureFixture) -> None:
    sender = FakeEmailSender()

    with caplog.at_level(logging.INFO, logger="app.core.email"):
        deliver(sender, MESSAGE)

    assert sender.sent == [MESSAGE]
    assert caplog.messages == ["Email sent: verify_email"]


def test_deliver_swallows_and_logs_failures(caplog: pytest.LogCaptureFixture) -> None:
    sender = FakeEmailSender(fail=True)

    with caplog.at_level(logging.INFO, logger="app.core.email"):
        deliver(sender, MESSAGE)  # doesn't raise: it runs after the response

    assert sender.sent == []
    [record] = caplog.records
    assert record.levelno == logging.WARNING
    assert record.getMessage().startswith("Email not sent: verify_email")
    # Never the token, the link or the recipient.
    assert "s3cr3t" not in caplog.text
    assert "amara.osei" not in caplog.text


def test_sender_follows_the_delivery_setting(monkeypatch: pytest.MonkeyPatch) -> None:
    smtp_settings = Settings(email_delivery="smtp", smtp_host="mailpit", smtp_port=2525)
    monkeypatch.setattr(email_module, "get_settings", lambda: smtp_settings)
    sender = get_email_sender()
    assert isinstance(sender, SmtpEmailSender)
    assert (sender.host, sender.port) == ("mailpit", 2525)
    assert email_delivery_enabled(smtp_settings)

    disabled = Settings(email_delivery="disabled")
    monkeypatch.setattr(email_module, "get_settings", lambda: disabled)
    assert isinstance(get_email_sender(), DisabledEmailSender)
    assert not email_delivery_enabled(disabled)


def test_tests_cannot_open_real_smtp_connections() -> None:
    with pytest.raises(AssertionError, match="Real SMTP"):
        smtplib.SMTP("localhost", 1025)
