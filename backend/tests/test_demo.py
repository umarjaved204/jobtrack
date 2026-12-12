"""Temporary demo accounts: POST /auth/demo, their limits, expiry and what they can't do."""

import threading
import uuid
from collections.abc import Callable, Iterator
from datetime import UTC, date, datetime, time, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core import clock
from app.core.config import get_settings
from app.core.errors import ServiceUnavailableError
from app.models import Application, ApplicationEvent, RefreshToken, ResumeVersion, User
from app.models.enums import ApplicationStatus, EmailTokenPurpose
from app.schemas.auth import RegisterRequest
from app.services import analytics, email_tokens, password_reset, users
from app.services import auth as auth_service
from app.services.demo import accounts
from app.services.demo.data import DEMO_APPLICATIONS
from app.services.demo.history import create_history
from tests.conftest import auth_header
from tests.fake_email import FakeEmailSender

DEMO = "/api/v1/auth/demo"
NOW = datetime(2026, 12, 14, 12, 0, tzinfo=UTC)


def start_demo(client: TestClient) -> dict[str, Any]:
    response = client.post(DEMO, json={})
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def demo_count(db: Session) -> int:
    return db.scalar(select(func.count()).select_from(User).where(User.is_demo)) or 0


def _bare_demo(db: Session, *, expires_at: datetime) -> User:
    """A demo account without history (fast)."""
    user = User(
        email=f"demo-{uuid.uuid4().hex}@{accounts.DEMO_EMAIL_DOMAIN}",
        password_hash="not-a-real-hash",
        full_name="Sam Okafor",
        is_demo=True,
        expires_at=expires_at,
    )
    db.add(user)
    db.commit()
    return user


# --------------------------------------------------------------------------- creation


def test_signs_the_visitor_into_their_own_filled_account(
    client: TestClient, refresh_cookie_name: str
) -> None:
    before = datetime.now(UTC)
    body = start_demo(client)

    user = body["user"]
    assert user["is_demo"] is True
    assert user["email"].endswith(".invalid")  # reserved: mail can never reach it
    lifetime = datetime.fromisoformat(user["expires_at"]) - before
    assert timedelta(hours=24) <= lifetime < timedelta(hours=24, minutes=1)

    headers = auth_header(body["access_token"])
    page = client.get("/api/v1/applications", headers=headers).json()
    assert page["total"] == DEMO_APPLICATIONS
    assert client.get("/api/v1/resumes", headers=headers).json()
    assert client.get("/api/v1/reminders", headers=headers).json()

    # A normal session: the cookie restores it after a reload.
    assert refresh_cookie_name in client.cookies
    refreshed = client.post("/api/v1/auth/refresh")
    assert refreshed.status_code == 200
    assert refreshed.json()["user"]["id"] == user["id"]


def test_visitors_never_share_an_account(client: TestClient) -> None:
    first, second = start_demo(client), start_demo(client)

    assert first["user"]["id"] != second["user"]["id"]
    listing = client.get("/api/v1/applications", headers=auth_header(first["access_token"])).json()
    response = client.get(
        f"/api/v1/applications/{listing['items'][0]['id']}",
        headers=auth_header(second["access_token"]),
    )
    assert response.status_code == 404


@pytest.mark.parametrize("at", [time(0, 5), time(13, 0), time(23, 50)])
def test_the_history_fills_every_stage_at_any_time_of_day(db: Session, at: time) -> None:
    now = datetime.combine(date(2026, 12, 14), at, tzinfo=UTC)
    user = accounts.create_demo_account(db, now=now)

    statuses = set(db.scalars(select(Application.status).where(Application.user_id == user.id)))
    assert statuses == set(ApplicationStatus)
    period = analytics.Period(start=now.date() - timedelta(days=90), end=now.date())
    stages = [stage.count for stage in analytics.funnel(db, user, period).stages]
    assert stages == sorted(stages, reverse=True) and stages[-1] >= 1
    newest = db.scalar(select(func.max(ApplicationEvent.created_at)))
    assert newest is not None and newest < now


def test_sends_no_email(client: TestClient, fake_email: FakeEmailSender) -> None:
    start_demo(client)
    assert fake_email.sent == []


@pytest.mark.parametrize(
    "request_args",
    [{"data": {"a": "b"}}, {"content": "{}", "headers": {"Content-Type": "text/plain"}}, {}],
    ids=["html form", "text/plain", "no body"],
)
def test_only_accepts_json_so_other_sites_cant_post_here(
    client: TestClient, db: Session, request_args: dict[str, Any]
) -> None:
    """A cross-site form would otherwise replace the visitor's session with a demo one."""
    response = client.post(DEMO, **request_args)

    assert response.status_code == 422
    assert "set-cookie" not in response.headers
    assert demo_count(db) == 0


def test_a_failure_while_filling_leaves_nothing_behind(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fails_at_the_end(*args: Any, **kwargs: Any) -> None:
        create_history(*args, **kwargs)
        raise RuntimeError("database went away")

    monkeypatch.setattr(accounts, "create_history", fails_at_the_end)
    with pytest.raises(RuntimeError, match="went away"):
        accounts.create_demo_account(db)

    assert demo_count(db) == 0
    assert db.scalar(select(func.count()).select_from(Application)) == 0


# --------------------------------------------------------------------------- expiry


def test_an_expired_account_is_refused_before_it_is_deleted(
    client: TestClient, db: Session
) -> None:
    body = start_demo(client)
    user = db.get_one(User, uuid.UUID(body["user"]["id"]))
    token = db.scalars(select(RefreshToken).where(RefreshToken.user_id == user.id)).one()
    assert token.expires_at == user.expires_at  # not the usual 30 days

    past = datetime.now(UTC) - timedelta(seconds=1)
    user.expires_at = token.expires_at = past
    db.commit()

    headers = auth_header(body["access_token"])  # itself valid for another 15 minutes
    assert client.get("/api/v1/users/me", headers=headers).status_code == 401
    assert client.post("/api/v1/auth/refresh").status_code == 401


def test_starting_a_demo_deletes_expired_ones_and_nothing_else(db: Session) -> None:
    expired = accounts.create_demo_account(db, now=NOW - timedelta(hours=25))
    live = _bare_demo(db, expires_at=NOW + timedelta(minutes=1))
    real = auth_service.register_user(
        db,
        RegisterRequest(
            email="ayesha.khan@example.com", password="correct-horse-battery", full_name="Ayesha"
        ),
    )
    expired_id = expired.id

    new = accounts.create_demo_account(db, now=NOW)

    assert set(db.scalars(select(User.id))) == {live.id, real.id, new.id}
    for model in (Application, ResumeVersion):  # cascaded
        assert db.scalar(select(func.count()).where(model.user_id == expired_id)) == 0


def test_the_database_ties_demo_accounts_to_an_expiry(db: Session) -> None:
    for is_demo, expires_at in ((True, None), (False, NOW)):
        db.add(
            User(
                email=f"{uuid.uuid4().hex}@example.com",
                password_hash="x",
                full_name="X",
                is_demo=is_demo,
                expires_at=expires_at,
            )
        )
        with pytest.raises(IntegrityError, match="ck_users_demo_expires"):
            db.commit()
        db.rollback()


# --------------------------------------------------------------------------- limits


def test_limits_demos_per_ip(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "rate_limit_demo_per_ip", 1)
    start_demo(client)

    response = client.post(DEMO, json={})

    assert response.status_code == 429
    assert int(response.headers["Retry-After"]) > 0
    # Its own limit: signing in still works.
    login = {"email": "ayesha.khan@example.com", "password": "wrong-password"}
    assert client.post("/api/v1/auth/login", json=login).status_code == 401


def test_at_the_cap_new_demos_wait_and_existing_ones_stay(
    client: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "demo_max_accounts", 1)
    existing = _bare_demo(db, expires_at=datetime.now(UTC) + timedelta(minutes=10))

    response = client.post(DEMO, json={})

    assert response.status_code == 503
    assert response.json()["detail"] == accounts.DEMO_FULL
    assert 0 < int(response.headers["Retry-After"]) <= 600  # when the next place frees up
    assert list(db.scalars(select(User.id))) == [existing.id]


def test_an_expired_account_frees_its_place(db: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "demo_max_accounts", 1)
    _bare_demo(db, expires_at=NOW)

    assert accounts.create_demo_account(db, now=NOW).is_demo
    assert demo_count(db) == 1


def test_can_be_switched_off(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    assert client.get("/api/v1/auth/config").json()["demo_accounts"] is True
    monkeypatch.setattr(get_settings(), "demo_max_accounts", 0)

    assert client.get("/api/v1/auth/config").json()["demo_accounts"] is False
    response = client.post(DEMO, json={})
    assert response.status_code == 503
    assert response.json()["detail"] == accounts.DEMO_DISABLED


# --------------------------------------------------------------------------- what a demo can't do


def test_email_actions_are_refused(
    client: TestClient, db: Session, fake_email: FakeEmailSender
) -> None:
    body = start_demo(client)
    headers = auth_header(body["access_token"])

    resend = client.post("/api/v1/auth/verify-email/resend", headers=headers)
    assert resend.status_code == 403
    # No endpoint changes an address: the profile refuses the field.
    changed = client.patch("/api/v1/users/me", headers=headers, json={"email": "me@mailbox-ok.com"})
    assert changed.status_code == 422
    # `.invalid` isn't accepted as an address; the service refuses it too.
    reset = client.post("/api/v1/auth/password-reset", json={"email": body["user"]["email"]})
    assert reset.status_code == 422
    assert password_reset.reset_email_for(db, body["user"]["email"]) is None
    assert fake_email.sent == []


def test_a_visitor_can_delete_their_demo(client: TestClient, db: Session) -> None:
    body = start_demo(client)

    response = client.delete("/api/v1/users/me", headers=auth_header(body["access_token"]))

    assert response.status_code == 204
    assert demo_count(db) == 0


def test_ordinary_accounts_are_unchanged(
    register: Callable[..., dict[str, Any]], db: Session
) -> None:
    body = register()
    assert body["user"]["is_demo"] is False
    assert body["user"]["expires_at"] is None
    user = db.get_one(User, uuid.UUID(body["user"]["id"]))
    assert email_tokens.issue(db, user, EmailTokenPurpose.VERIFY_EMAIL, timedelta(hours=1))


# --------------------------------------------------------------------------- concurrency


def test_backdating_one_request_never_changes_another_ones_clock() -> None:
    inside, checked = threading.Event(), threading.Event()
    backdated: list[datetime] = []

    def seeding() -> None:
        with clock.use_clock(clock.ManualClock(NOW - timedelta(days=90))):
            inside.set()
            checked.wait(timeout=5)
            backdated.append(clock.now())

    thread = threading.Thread(target=seeding)
    thread.start()
    assert inside.wait(timeout=5)
    meanwhile = clock.now()
    checked.set()
    thread.join(timeout=5)

    assert abs(meanwhile - datetime.now(UTC)) < timedelta(seconds=10)
    assert backdated == [NOW - timedelta(days=90)]


@pytest.fixture
def committed_demos(engine: Engine) -> Iterator[None]:
    """For tests whose demos are committed for real, on their own connections."""
    yield
    with Session(engine) as session:
        session.execute(delete(User).where(User.is_demo))
        session.commit()


def test_simultaneous_visitors_cant_exceed_the_cap(
    engine: Engine, committed_demos: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "demo_max_accounts", 2)
    monkeypatch.setattr(accounts, "create_history", lambda *_, **__: None)  # only the race
    with Session(engine) as session:  # one to clean up, so the deletes race too
        _bare_demo(session, expires_at=datetime.now(UTC) - timedelta(hours=1))
    start = threading.Barrier(6)
    results: list[str] = []

    def visit() -> None:
        with Session(engine) as session:
            start.wait(timeout=5)
            try:
                accounts.create_demo_account(session)
                results.append("created")
            except ServiceUnavailableError:
                results.append("full")
            except BaseException as exc:  # asserted below, in the test thread
                results.append(repr(exc))

    threads = [threading.Thread(target=visit) for _ in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=15)

    assert sorted(results) == ["created"] * 2 + ["full"] * 4
    with Session(engine) as session:
        assert demo_count(session) == 2


def test_a_real_transaction_is_committed_whole(engine: Engine, committed_demos: None) -> None:
    """The `db` fixture wraps everything in savepoints; this runs as production does."""
    with Session(engine) as session:
        user_id = accounts.create_demo_account(session).id
    with Session(engine) as other:
        saved = other.scalar(
            select(func.count()).select_from(Application).where(Application.user_id == user_id)
        )
        assert saved == DEMO_APPLICATIONS
        users.delete_user(other, other.get_one(User, user_id))
