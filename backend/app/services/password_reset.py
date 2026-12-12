"""Password reset by emailed link (ADR 0002).

- Asking for a link never reveals whether an account exists: the endpoint answers the same
  way for every address, and only known addresses get an email. The remaining difference
  is issuing one token row (a few milliseconds, below network jitter, and sampling it is
  capped by the per-IP and per-email rate limits).
- A successful reset revokes every refresh-token family of the user (all devices sign
  out); access tokens already issued expire within their 15 minutes.
- The link proves the user controls the inbox, so a reset also confirms the address.
"""

from datetime import UTC, datetime, timedelta

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.email import EmailKind, OutgoingEmail
from app.core.security import hash_password
from app.models import RefreshToken, User
from app.models.enums import EmailTokenPurpose
from app.services import email_tokens


def reset_email_for(db: Session, email: str) -> OutgoingEmail | None:
    """Issue a reset token (older links stop working) and build its email, or None when
    no account uses `email` (already normalised to lower case) or it's a demo account."""
    user = db.scalar(select(User).where(User.email == email))
    if user is None or user.is_demo:
        return None
    settings = get_settings()
    minutes = settings.email_reset_token_minutes
    raw = email_tokens.issue(db, user, EmailTokenPurpose.PASSWORD_RESET, timedelta(minutes=minutes))
    # In the fragment, as for verification: never sent to a server, removed from the URL
    # by the page. The page sends the token only with the new password.
    link = f"{settings.public_app_url}/reset-password#token={raw}"
    first_name = user.full_name.split()[0]
    return OutgoingEmail(
        to=user.email,
        subject="Reset your JobTrack password",
        text=(
            f"Hi {first_name},\n\n"
            "Someone asked to reset the password for your JobTrack account. To choose a new "
            f"password, open this link:\n\n{link}\n\n"
            f"The link works once and expires in {minutes} minutes. Resetting signs you out "
            "on every device.\n\n"
            "If you didn’t ask for this, you can ignore this email: your password hasn’t "
            "changed.\n"
        ),
        kind=EmailKind.PASSWORD_RESET,
    )


def reset_password(db: Session, raw_token: str, new_password: str) -> User:
    """Spend the token, set the new password and sign out every session, in one commit.
    Raises InvalidEmailTokenError (the token stays usable if anything else fails)."""
    user = email_tokens.spend(db, raw_token, EmailTokenPurpose.PASSWORD_RESET)
    now = datetime.now(UTC)
    user.password_hash = hash_password(new_password)
    if user.email_verified_at is None:
        user.email_verified_at = now
    db.execute(
        update(RefreshToken)
        .where(RefreshToken.user_id == user.id, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=now)
    )
    db.commit()
    return user
