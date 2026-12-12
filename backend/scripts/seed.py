"""Development seed: one demo user with ~3 months of realistic job-hunt history.

    cd backend && uv run python -m scripts.seed

The history itself comes from `app/services/demo/history.py`, which also fills the
temporary accounts behind "Try the demo". This script is for local work: an account with a
known password that lasts. Every run deletes that user (cascading all of its data) and
recreates it. Refuses to run in production, where visitors get their own demo account.
"""

import sys
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import hash_password
from app.db.session import SessionLocal  # creates the engine only; connects on first use
from app.models import User
from app.models.enums import ApplicationStatus
from app.services import users as users_service
from app.services.demo.data import DEMO_NAME, HISTORY_DAYS
from app.services.demo.history import SeedSummary, create_history

DEMO_EMAIL = "sam.okafor@jobtrack-demo.com"
DEMO_PASSWORD = "demo-password-2026"  # noqa: S105  (local demo account, printed on purpose)


def _delete_demo_user(db: Session) -> None:
    existing = db.scalar(select(User).where(User.email == DEMO_EMAIL))
    if existing is not None:
        users_service.delete_user(db, existing)  # ON DELETE CASCADE removes all its data


def seed_demo_data(db: Session, *, now: datetime | None = None) -> SeedSummary:
    """Recreate the demo user and its history, ending at `now` (default: the real now)."""
    now = now or datetime.now(UTC)
    joined = now - timedelta(days=HISTORY_DAYS + 1)
    _delete_demo_user(db)
    # Created directly, not through sign-up: no DNS check of the fictional domain and no
    # verification email. Confirmed from the start, so no "confirm your email" banner.
    user = User(
        email=DEMO_EMAIL,
        password_hash=hash_password(DEMO_PASSWORD),
        full_name=DEMO_NAME,
        created_at=joined,
        email_verified_at=joined,
    )
    db.add(user)
    db.commit()
    return create_history(db, user, now=now)


def main() -> int:
    settings = get_settings()
    if settings.environment == "production":
        print("Refusing to seed: ENVIRONMENT is production.", file=sys.stderr)
        return 1

    with SessionLocal() as db:
        summary = seed_demo_data(db)

    statuses = ", ".join(  # pipeline order: wishlist, applied, ... withdrawn
        f"{s.value} {summary.by_status[s]}" for s in ApplicationStatus if summary.by_status[s]
    )
    print(f"Seeded {summary.applications} applications ({statuses}),")
    print(f"{summary.notes} notes and {summary.contacts} contacts over {HISTORY_DAYS} days;")
    print(
        f"{summary.resumes} resume versions, {summary.reminders} reminders "
        f"and {summary.events} calendar events around today."
    )
    print(f"Sign in as {DEMO_EMAIL} / {DEMO_PASSWORD}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
