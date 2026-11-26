"""Single-use tokens sent by email: issue and spend (ADR 0002 "Email verification and
password reset"). Shared by email verification and password reset.

- Random 256-bit tokens; only sha256(token) is stored (as for refresh tokens).
- Each token has one purpose and never works for another.
- Issuing a token spends the user's earlier unused tokens of that purpose: only the latest
  link works.
- Spending happens only through POST endpoints, never on a GET of the link, so mail
  scanners and link prefetchers can't use a token up.
"""

from datetime import UTC, datetime, timedelta

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.core.security import generate_email_token, hash_email_token
from app.models import EmailToken, User
from app.models.enums import EmailTokenPurpose

INVALID_LINK = "This link is invalid or has expired. Ask for a new one."


class InvalidEmailTokenError(AppError):
    """Unknown, spent, expired or for another purpose: one message for all (400)."""

    def __init__(self) -> None:
        super().__init__(INVALID_LINK)


def issue(db: Session, user: User, purpose: EmailTokenPurpose, lifetime: timedelta) -> str:
    """Create a token and return the raw value (for the link). Commits."""
    now = datetime.now(UTC)
    _spend_open_tokens(db, user, purpose, now)
    raw = generate_email_token()
    db.add(
        EmailToken(
            user_id=user.id,
            purpose=purpose,
            token_hash=hash_email_token(raw),
            expires_at=now + lifetime,
        )
    )
    db.commit()
    return raw


def spend(db: Session, raw: str, purpose: EmailTokenPurpose) -> User:
    """Mark the token used and return its user, or raise InvalidEmailTokenError.

    Doesn't commit: the caller commits the spend together with what the token allows (the
    verification, the new password), so a failure there leaves the token usable.
    """
    now = datetime.now(UTC)
    # FOR UPDATE: two requests with the same token are serialised; the second sees used_at.
    token = db.scalar(
        select(EmailToken).where(EmailToken.token_hash == hash_email_token(raw)).with_for_update()
    )
    if (
        token is None
        or token.purpose != purpose
        or token.used_at is not None
        or token.expires_at <= now
    ):
        raise InvalidEmailTokenError
    user = db.get(User, token.user_id)
    if user is None:  # unreachable thanks to ON DELETE CASCADE, but keeps types honest
        raise InvalidEmailTokenError
    token.used_at = now
    return user


def _spend_open_tokens(db: Session, user: User, purpose: EmailTokenPurpose, now: datetime) -> None:
    db.execute(
        update(EmailToken)
        .where(
            EmailToken.user_id == user.id,
            EmailToken.purpose == purpose,
            EmailToken.used_at.is_(None),
        )
        .values(used_at=now)
    )
