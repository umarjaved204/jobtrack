"""Email verification (ADR 0002): non-blocking, so an unverified account works normally;
the app shows a banner with a "resend" button until the address is confirmed.

Emails are built here and sent by the router after the response (`deliver`), so a slow or
failing mail server never delays or fails a sign-up. Seed and demo accounts are created
through the service, not the endpoint, and so never receive email.
"""

from datetime import UTC, datetime, timedelta

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.email import EmailKind, OutgoingEmail
from app.core.errors import ConflictError, ForbiddenError
from app.models import User
from app.models.enums import EmailTokenPurpose
from app.services import email_tokens

ALREADY_VERIFIED = "Your email address is already confirmed"
DEMO_NO_EMAIL = "Demo accounts don’t use email"


def verification_email(db: Session, user: User) -> OutgoingEmail:
    """Issue a new verification token (older links stop working) and build its email."""
    settings = get_settings()
    hours = settings.email_verify_token_hours
    raw = email_tokens.issue(db, user, EmailTokenPurpose.VERIFY_EMAIL, timedelta(hours=hours))
    # The token goes in the fragment: browsers never send it to a server (no access logs,
    # no Referer), and the page reads it with JavaScript, then removes it from the URL.
    link = f"{settings.public_app_url}/verify-email#token={raw}"
    first_name = user.full_name.split()[0]
    return OutgoingEmail(
        to=user.email,
        subject="Confirm your email address for JobTrack",
        text=(
            f"Hi {first_name},\n\n"
            "Please confirm the email address for your JobTrack account by opening this "
            f"link:\n\n{link}\n\n"
            f"The link works once and expires in {hours} hours.\n\n"
            "If you didn’t create a JobTrack account, you can ignore this email.\n"
        ),
        kind=EmailKind.VERIFY_EMAIL,
    )


def resend_verification(db: Session, user: User) -> OutgoingEmail:
    if user.is_demo:
        raise ForbiddenError(DEMO_NO_EMAIL)
    if user.email_verified_at is not None:
        raise ConflictError(ALREADY_VERIFIED)
    return verification_email(db, user)


def verify_email(db: Session, raw_token: str) -> User:
    """Spend the token and mark the address confirmed (idempotent for the user: confirming
    again with a fresh link keeps the first time). Raises InvalidEmailTokenError."""
    user = email_tokens.spend(db, raw_token, EmailTokenPurpose.VERIFY_EMAIL)
    if user.email_verified_at is None:
        user.email_verified_at = datetime.now(UTC)
    db.commit()
    return user
