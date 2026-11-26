"""A recording stand-in for the email sender.

conftest.py installs one for every API test (via the `get_email_sender` dependency) and makes
any real SMTP connection fail the test. Tests read what would have been sent from `sent`.
"""

from dataclasses import dataclass, field

from app.core.email import EmailDeliveryError, EmailKind, OutgoingEmail


@dataclass
class FakeEmailSender:
    sent: list[OutgoingEmail] = field(default_factory=list)
    # Set to make the next sends fail, as an unreachable mail server would.
    fail: bool = False

    def send(self, email: OutgoingEmail) -> None:
        if self.fail:
            raise EmailDeliveryError("fake delivery failure")
        self.sent.append(email)

    def of_kind(self, kind: EmailKind) -> list[OutgoingEmail]:
        return [e for e in self.sent if e.kind == kind]
