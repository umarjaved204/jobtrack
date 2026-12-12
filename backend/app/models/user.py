import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, ForeignKey, String, false
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, CreatedAtMixin, UUIDPrimaryKeyMixin
from app.models.enums import EmailTokenPurpose, ThemePreference, str_enum


class User(UUIDPrimaryKeyMixin, CreatedAtMixin, Base):
    __tablename__ = "users"
    __table_args__ = (
        # The service lowercases emails; the constraint guarantees uniqueness is case-insensitive.
        CheckConstraint("email = lower(email)", name="email_lowercase"),
        # Demo accounts always expire; real ones never do.
        CheckConstraint("is_demo = (expires_at IS NOT NULL)", name="demo_expires"),
    )

    email: Mapped[str] = mapped_column(String(320), unique=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    full_name: Mapped[str] = mapped_column(String(120))
    theme: Mapped[ThemePreference] = mapped_column(
        str_enum(ThemePreference, "theme"),
        default=ThemePreference.SYSTEM,
        server_default=ThemePreference.SYSTEM.value,
    )
    accent: Mapped[str] = mapped_column(String(20), default="vermilion", server_default="vermilion")
    # Set when the user opens a verification link. Verification never blocks using the app.
    email_verified_at: Mapped[datetime | None]
    # A visitor's temporary demo account (app/services/demo/accounts.py), refused and then
    # deleted after `expires_at`.
    is_demo: Mapped[bool] = mapped_column(default=False, server_default=false())
    expires_at: Mapped[datetime | None]


class RefreshToken(UUIDPrimaryKeyMixin, CreatedAtMixin, Base):
    """One row per issued refresh token. Only the SHA-256 hash is stored, never the token.

    Tokens form *families*: each login starts a new family_id and every rotation keeps
    it. Detected reuse revokes one family (one device/session), not the whole account.
    """

    __tablename__ = "refresh_tokens"

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    family_id: Mapped[uuid.UUID] = mapped_column(index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    expires_at: Mapped[datetime]
    revoked_at: Mapped[datetime | None]


class EmailToken(UUIDPrimaryKeyMixin, CreatedAtMixin, Base):
    """A single-use token sent by email (verify the address, reset the password; ADR 0002).

    Like refresh tokens, only the SHA-256 hash is stored. A token is spent by setting
    `used_at`; issuing a new one for the same purpose spends the user's older ones, so only
    the latest link works.
    """

    __tablename__ = "email_tokens"

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    purpose: Mapped[EmailTokenPurpose] = mapped_column(
        str_enum(EmailTokenPurpose, "email_token_purpose")
    )
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    expires_at: Mapped[datetime]
    used_at: Mapped[datetime | None]
