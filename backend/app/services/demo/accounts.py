"""Temporary demo accounts: "Try the demo" gives each visitor their own, already filled.

- **One per visitor**, so nobody sees or breaks anyone else's data. Nothing to share or
  leak: the password is random and never shown, and the browser is simply signed in.
- **They expire** after `demo_account_hours`. From that moment requests are refused (see
  `get_current_user`); the rows go the next time someone starts a demo. There's no
  scheduled job: the free host sleeps, so nothing would run it on time.
- **A cap** on how many exist at once bounds the storage they can use. At the cap new ones
  are refused rather than the oldest deleted: otherwise anyone could wipe other visitors'
  demos by starting new ones.
- **No email**: addresses are under `.invalid`, reserved by RFC 2606 to never exist, and the
  email flows refuse demo accounts.
"""

import math
import secrets
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import ServiceUnavailableError
from app.core.security import hash_password
from app.models import User
from app.services import users as users_service
from app.services.demo.data import DEMO_APPLICATIONS, DEMO_NAME
from app.services.demo.history import create_history

DEMO_DISABLED = "Demo accounts aren’t available on this server"
DEMO_FULL = "The demo is full right now. Please try again shortly, or create a free account."
DEMO_EMAIL_DOMAIN = "jobtrack.invalid"

# Any constant works: it names the lock that makes "count, then create" one step.
_CREATE_LOCK = 20_261_212


def demo_accounts_enabled() -> bool:
    return get_settings().demo_max_accounts > 0


def create_demo_account(db: Session, *, now: datetime | None = None) -> User:
    """Delete expired demo accounts, then create and fill a new one. Raises
    ServiceUnavailableError when demos are switched off or the cap is reached."""
    if not demo_accounts_enabled():
        raise ServiceUnavailableError(DEMO_DISABLED)
    now = now or datetime.now(UTC)
    user = _reserve_account(db, now)
    try:
        _fill(db, user, now)
    except BaseException:
        # Don't leave an empty account holding a place until it expires.
        db.rollback()
        users_service.delete_user(db, user)
        raise
    return user


def _reserve_account(db: Session, now: datetime) -> User:
    """Clean up and take a place, in one short transaction. The lock queues concurrent
    requests here, so they can't all count the same free place (and their clean-ups can't
    deadlock). It ends with the commit, before the slower filling starts."""
    settings = get_settings()
    db.execute(select(func.pg_advisory_xact_lock(_CREATE_LOCK)))
    db.execute(  # ON DELETE CASCADE removes everything they owned
        delete(User).where(User.is_demo, User.expires_at <= now),
        execution_options={"synchronize_session": False},
    )
    live, next_expiry = db.execute(
        select(func.count(), func.min(User.expires_at)).where(User.is_demo)
    ).one()
    if live >= settings.demo_max_accounts:
        db.commit()  # keep the clean-up and release the lock
        wait = (next_expiry or now) - now  # until the next place frees up
        retry_after = max(math.ceil(wait.total_seconds()), 1)
        raise ServiceUnavailableError(DEMO_FULL, headers={"Retry-After": str(retry_after)})

    user = User(
        email=f"demo-{secrets.token_hex(8)}@{DEMO_EMAIL_DOMAIN}",
        password_hash=hash_password(secrets.token_urlsafe(32)),  # nobody ever knows it
        full_name=DEMO_NAME,
        is_demo=True,
        expires_at=now + timedelta(hours=settings.demo_account_hours),
    )
    db.add(user)
    db.commit()
    return user


def _fill(db: Session, user: User, now: datetime) -> None:
    """Create the history in a single transaction. The services commit after every change
    (~180 times); in a session joined to ours with "rollback_only", those commits flush but
    don't end the transaction. That's much faster, and all of it is saved or none."""
    with Session(
        bind=db.connection(),
        join_transaction_mode="rollback_only",
        autoflush=False,  # as SessionLocal
        expire_on_commit=False,
    ) as joined:
        owner = joined.get_one(User, user.id)
        create_history(joined, owner, now=now, applications=DEMO_APPLICATIONS)
    db.commit()
