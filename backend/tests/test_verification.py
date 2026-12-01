"""Email verification: tokens, the emailed link, and the verify/resend/config endpoints."""

import re
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.email import EmailKind
from app.core.security import hash_email_token
from app.models import EmailToken, User
from app.models.enums import EmailTokenPurpose
from app.services import email_tokens
from app.services.email_tokens import INVALID_LINK
from tests.conftest import auth_header
from tests.fake_email import FakeEmailSender

VERIFY = "/api/v1/auth/verify-email"
RESEND = "/api/v1/auth/verify-email/resend"
LINK = re.compile(r"http://localhost:5173/verify-email#token=([A-Za-z0-9_-]{43})")

Register = Callable[..., dict[str, Any]]


def token_from(text: str) -> str:
    match = LINK.search(text)
    assert match, text
    return match.group(1)


def only_verification_token(fake_email: FakeEmailSender) -> str:
    [email] = fake_email.of_kind(EmailKind.VERIFY_EMAIL)
    return token_from(email.text)


@pytest.fixture
def delivery_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "email_delivery", "disabled")


# ---------------------------------------------------------------- sign-up sends a link


def test_sign_up_sends_one_verification_link(
    register: Register, fake_email: FakeEmailSender
) -> None:
    body = register(email="chidi.obi@mailbox-ok.com", full_name="Chidi Obi")

    [email] = fake_email.sent
    assert email.kind == EmailKind.VERIFY_EMAIL
    assert email.to == "chidi.obi@mailbox-ok.com"
    assert email.subject == "Confirm your email address for JobTrack"
    assert email.text.startswith("Hi Chidi,")
    assert "expires in 24 hours" in email.text
    token_from(email.text)
    # Usable before confirming: signed in, and not yet verified.
    assert body["user"]["email_verified_at"] is None


def test_only_the_tokens_hash_is_stored(
    register: Register, fake_email: FakeEmailSender, db: Session
) -> None:
    register()
    token = only_verification_token(fake_email)

    [row] = db.scalars(select(EmailToken)).all()
    assert row.token_hash == hash_email_token(token)
    assert token not in row.token_hash
    assert row.purpose == EmailTokenPurpose.VERIFY_EMAIL
    assert row.expires_at - row.created_at == pytest.approx(
        timedelta(hours=24), abs=timedelta(seconds=5)
    )


def test_sign_up_sends_nothing_when_delivery_is_disabled(
    delivery_disabled: None, register: Register, fake_email: FakeEmailSender, db: Session
) -> None:
    register()

    assert fake_email.sent == []
    assert db.scalars(select(EmailToken)).all() == []  # no token without an email


def test_a_failed_send_never_fails_the_sign_up(
    register: Register, fake_email: FakeEmailSender
) -> None:
    fake_email.fail = True

    body = register()  # asserts 201 itself

    assert body["access_token"]


# ---------------------------------------------------------------- verifying


def test_the_link_confirms_the_address_once(
    client: TestClient, register: Register, fake_email: FakeEmailSender
) -> None:
    access = register()["access_token"]
    token = only_verification_token(fake_email)

    response = client.post(VERIFY, json={"token": token})
    assert response.status_code == 204

    me = client.get("/api/v1/users/me", headers=auth_header(access)).json()
    assert me["email_verified_at"] is not None

    again = client.post(VERIFY, json={"token": token})
    assert again.status_code == 400
    assert again.json() == {"detail": INVALID_LINK}


def test_verifying_needs_no_session(
    client: TestClient, register: Register, fake_email: FakeEmailSender, db: Session
) -> None:
    """The link may open in another browser or on another device."""
    register(email="lina.haddad@mailbox-ok.com")
    token = only_verification_token(fake_email)
    client.cookies.clear()

    assert client.post(VERIFY, json={"token": token}).status_code == 204
    user = db.scalars(select(User).where(User.email == "lina.haddad@mailbox-ok.com")).one()
    assert user.email_verified_at is not None


@pytest.mark.parametrize(
    "token",
    [
        "not-a-real-token-but-the-right-length-abcdefg",
        "x",
    ],
)
def test_unknown_tokens_are_refused_with_one_message(client: TestClient, token: str) -> None:
    response = client.post(VERIFY, json={"token": token})

    assert response.status_code == 400
    assert response.json() == {"detail": INVALID_LINK}


def test_an_expired_link_is_refused(
    client: TestClient, register: Register, fake_email: FakeEmailSender, db: Session
) -> None:
    register()
    token = only_verification_token(fake_email)
    row = db.scalars(select(EmailToken)).one()
    row.expires_at = datetime.now(UTC) - timedelta(seconds=1)
    db.commit()

    assert client.post(VERIFY, json={"token": token}).status_code == 400


def test_a_token_for_another_purpose_is_refused(
    client: TestClient, register: Register, db: Session
) -> None:
    register(email="noor.ali@mailbox-ok.com")
    user = db.scalars(select(User).where(User.email == "noor.ali@mailbox-ok.com")).one()
    reset_token = email_tokens.issue(
        db, user, EmailTokenPurpose.PASSWORD_RESET, timedelta(minutes=30)
    )

    assert client.post(VERIFY, json={"token": reset_token}).status_code == 400
    assert user.email_verified_at is None


def test_verify_validates_the_body(client: TestClient) -> None:
    assert client.post(VERIFY, json={}).status_code == 422
    assert client.post(VERIFY, json={"token": "a" * 201}).status_code == 422


def test_verify_is_rate_limited_per_ip(client: TestClient) -> None:
    limit = get_settings().rate_limit_auth_per_ip
    for _ in range(limit):
        client.post(VERIFY, json={"token": "guess"})

    response = client.post(VERIFY, json={"token": "guess"})

    assert response.status_code == 429
    assert int(response.headers["Retry-After"]) > 0


def test_opening_the_link_page_spends_nothing(
    client: TestClient, register: Register, fake_email: FakeEmailSender
) -> None:
    """Scanners and prefetchers GET links: there's no GET that takes a token."""
    register()
    token = only_verification_token(fake_email)

    assert client.get(VERIFY, params={"token": token}).status_code == 405
    assert client.post(VERIFY, json={"token": token}).status_code == 204


# ---------------------------------------------------------------- resending


def test_resend_sends_a_new_link_and_retires_the_old_one(
    client: TestClient, register: Register, fake_email: FakeEmailSender
) -> None:
    access = register()["access_token"]
    first = only_verification_token(fake_email)

    response = client.post(RESEND, headers=auth_header(access))
    assert response.status_code == 202

    _, second_email = fake_email.of_kind(EmailKind.VERIFY_EMAIL)
    second = token_from(second_email.text)
    assert second != first
    assert client.post(VERIFY, json={"token": first}).status_code == 400
    assert client.post(VERIFY, json={"token": second}).status_code == 204


def test_resend_needs_a_session(client: TestClient) -> None:
    assert client.post(RESEND).status_code == 401


def test_resend_after_confirming_is_a_conflict(
    client: TestClient, register: Register, fake_email: FakeEmailSender
) -> None:
    access = register()["access_token"]
    client.post(VERIFY, json={"token": only_verification_token(fake_email)})

    response = client.post(RESEND, headers=auth_header(access))

    assert response.status_code == 409
    assert len(fake_email.sent) == 1


def test_resend_is_rate_limited_per_user(
    client: TestClient, register: Register, fake_email: FakeEmailSender
) -> None:
    access = register()["access_token"]
    limit = get_settings().rate_limit_verify_resend_per_user
    for _ in range(limit):
        assert client.post(RESEND, headers=auth_header(access)).status_code == 202

    response = client.post(RESEND, headers=auth_header(access))

    assert response.status_code == 429
    assert len(fake_email.sent) == 1 + limit


def test_resend_is_unavailable_when_delivery_is_disabled(
    delivery_disabled: None, client: TestClient, register: Register, fake_email: FakeEmailSender
) -> None:
    access = register()["access_token"]

    response = client.post(RESEND, headers=auth_header(access))

    assert response.status_code == 503
    assert response.json() == {"detail": "Email isn’t available on this server"}
    assert fake_email.sent == []


# ---------------------------------------------------------------- config


def test_config_says_whether_email_is_sent(client: TestClient) -> None:
    assert client.get("/api/v1/auth/config").json() == {"email_delivery": True}


def test_config_without_delivery(delivery_disabled: None, client: TestClient) -> None:
    assert client.get("/api/v1/auth/config").json() == {"email_delivery": False}
