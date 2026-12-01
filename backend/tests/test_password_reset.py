"""Password reset: asking for a link (no account enumeration) and setting a new password."""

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
from app.models import EmailToken, RefreshToken, User
from app.models.enums import EmailTokenPurpose
from app.services import email_tokens
from app.services.email_tokens import INVALID_LINK
from tests.conftest import DEFAULT_PASSWORD, auth_header
from tests.fake_email import FakeEmailSender

REQUEST = "/api/v1/auth/password-reset"
CONFIRM = "/api/v1/auth/password-reset/confirm"
LOGIN = "/api/v1/auth/login"
REFRESH = "/api/v1/auth/refresh"
LINK = re.compile(r"http://localhost:5173/reset-password#token=([A-Za-z0-9_-]{43})")
NEW_PASSWORD = "harbour-lights-at-dusk"
EMAIL = "tomasz.nowak@mailbox-ok.com"

Register = Callable[..., dict[str, Any]]


def reset_tokens(fake_email: FakeEmailSender) -> list[str]:
    tokens = []
    for email in fake_email.of_kind(EmailKind.PASSWORD_RESET):
        match = LINK.search(email.text)
        assert match, email.text
        tokens.append(match.group(1))
    return tokens


def ask_for_link(client: TestClient, email: str = EMAIL) -> None:
    response = client.post(REQUEST, json={"email": email})
    assert response.status_code == 202, response.text


def log_in(client: TestClient, password: str, email: str = EMAIL) -> int:
    return client.post(LOGIN, json={"email": email, "password": password}).status_code


@pytest.fixture
def account(register: Register, fake_email: FakeEmailSender) -> dict[str, Any]:
    """A registered user; the sign-up's verification email is cleared away."""
    body = register(email=EMAIL, full_name="Tomasz Nowak")
    fake_email.sent.clear()
    return body


@pytest.fixture
def delivery_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "email_delivery", "disabled")


# ---------------------------------------------------------------- asking for a link


def test_a_known_address_gets_one_reset_link(
    client: TestClient, account: dict[str, Any], fake_email: FakeEmailSender, db: Session
) -> None:
    ask_for_link(client)

    [email] = fake_email.sent
    assert email.kind == EmailKind.PASSWORD_RESET
    assert email.to == EMAIL
    assert email.subject == "Reset your JobTrack password"
    assert email.text.startswith("Hi Tomasz,")
    assert "expires in 30 minutes" in email.text
    [token] = reset_tokens(fake_email)
    row = db.scalars(
        select(EmailToken).where(EmailToken.purpose == EmailTokenPurpose.PASSWORD_RESET)
    ).one()
    assert token not in row.token_hash
    assert row.expires_at - row.created_at == pytest.approx(
        timedelta(minutes=30), abs=timedelta(seconds=5)
    )


def test_the_address_is_matched_case_insensitively(
    client: TestClient, account: dict[str, Any], fake_email: FakeEmailSender
) -> None:
    ask_for_link(client, EMAIL.upper())

    [email] = fake_email.sent
    assert email.to == EMAIL


def test_an_unknown_address_gets_the_same_answer_and_no_email(
    client: TestClient, account: dict[str, Any], fake_email: FakeEmailSender, db: Session
) -> None:
    known = client.post(REQUEST, json={"email": EMAIL})
    unknown = client.post(REQUEST, json={"email": "nobody.here@mailbox-ok.com"})

    assert (unknown.status_code, unknown.content) == (known.status_code, known.content)
    assert unknown.headers.keys() == known.headers.keys()
    assert [e.to for e in fake_email.sent] == [EMAIL]
    reset_rows = db.scalars(
        select(EmailToken).where(EmailToken.purpose == EmailTokenPurpose.PASSWORD_RESET)
    ).all()
    assert len(reset_rows) == 1  # the known address's only


def test_a_new_link_retires_the_previous_one(
    client: TestClient, account: dict[str, Any], fake_email: FakeEmailSender
) -> None:
    ask_for_link(client)
    ask_for_link(client)
    first, second = reset_tokens(fake_email)

    assert client.post(CONFIRM, json={"token": first, "password": NEW_PASSWORD}).status_code == 400
    assert client.post(CONFIRM, json={"token": second, "password": NEW_PASSWORD}).status_code == 204


def test_asking_changes_nothing_until_the_link_is_used(
    client: TestClient, account: dict[str, Any]
) -> None:
    """Anyone can ask for a reset for any address: the old password must keep working."""
    ask_for_link(client)

    assert log_in(client, DEFAULT_PASSWORD) == 200


def test_requests_are_limited_per_address_known_or_not(
    client: TestClient, account: dict[str, Any], fake_email: FakeEmailSender
) -> None:
    limit = get_settings().rate_limit_reset_per_email
    for address in (EMAIL, "nobody.here@mailbox-ok.com"):
        for _ in range(limit):
            ask_for_link(client, address)

        response = client.post(REQUEST, json={"email": address})

        assert response.status_code == 429
        assert int(response.headers["Retry-After"]) > 0
    assert len(fake_email.sent) == limit


def test_requests_are_limited_per_ip(client: TestClient) -> None:
    limit = get_settings().rate_limit_auth_per_ip
    for n in range(limit):
        ask_for_link(client, f"someone.{n}@mailbox-ok.com")

    response = client.post(REQUEST, json={"email": "one.more@mailbox-ok.com"})

    assert response.status_code == 429


def test_a_failed_send_still_answers_the_same(
    client: TestClient, account: dict[str, Any], fake_email: FakeEmailSender
) -> None:
    fake_email.fail = True

    ask_for_link(client)  # asserts 202 itself

    assert fake_email.sent == []


def test_asking_validates_the_address(client: TestClient) -> None:
    assert client.post(REQUEST, json={}).status_code == 422
    assert client.post(REQUEST, json={"email": "not-an-address"}).status_code == 422


def test_asking_is_unavailable_when_delivery_is_disabled(
    delivery_disabled: None, client: TestClient, account: dict[str, Any], db: Session
) -> None:
    response = client.post(REQUEST, json={"email": EMAIL})

    assert response.status_code == 503
    assert response.json() == {"detail": "Email isn’t available on this server"}
    assert db.scalars(select(EmailToken)).all() == []


# ---------------------------------------------------------------- setting a new password


def test_the_link_sets_a_new_password_once(
    client: TestClient, account: dict[str, Any], fake_email: FakeEmailSender
) -> None:
    ask_for_link(client)
    [token] = reset_tokens(fake_email)

    response = client.post(CONFIRM, json={"token": token, "password": NEW_PASSWORD})
    assert response.status_code == 204

    assert log_in(client, DEFAULT_PASSWORD) == 401
    assert log_in(client, NEW_PASSWORD) == 200
    again = client.post(CONFIRM, json={"token": token, "password": "another-new-password"})
    assert again.status_code == 400
    assert again.json() == {"detail": INVALID_LINK}
    assert log_in(client, NEW_PASSWORD) == 200


def test_a_reset_signs_out_every_session(
    client: TestClient,
    account: dict[str, Any],
    fake_email: FakeEmailSender,
    refresh_cookie_name: str,
    db: Session,
) -> None:
    # A second device: its own login, so its own token family.
    assert log_in(client, DEFAULT_PASSWORD) == 200
    second_device = client.cookies[refresh_cookie_name]
    client.cookies.clear()
    ask_for_link(client)
    [token] = reset_tokens(fake_email)

    response = client.post(CONFIRM, json={"token": token, "password": NEW_PASSWORD})

    assert response.status_code == 204
    open_tokens = db.scalars(select(RefreshToken).where(RefreshToken.revoked_at.is_(None))).all()
    assert open_tokens == []
    client.cookies.set(refresh_cookie_name, second_device)
    assert client.post(REFRESH).status_code == 401


def test_a_reset_clears_this_browsers_refresh_cookie(
    client: TestClient,
    account: dict[str, Any],
    fake_email: FakeEmailSender,
    refresh_cookie_name: str,
) -> None:
    ask_for_link(client)
    [token] = reset_tokens(fake_email)
    assert refresh_cookie_name in client.cookies  # signed in since registering

    client.post(CONFIRM, json={"token": token, "password": NEW_PASSWORD})

    assert refresh_cookie_name not in client.cookies


def test_a_reset_confirms_the_address(
    client: TestClient, account: dict[str, Any], fake_email: FakeEmailSender
) -> None:
    """The link reached the inbox: that proves the address as well as a verification link."""
    ask_for_link(client)
    [token] = reset_tokens(fake_email)
    client.post(CONFIRM, json={"token": token, "password": NEW_PASSWORD})

    login = client.post(LOGIN, json={"email": EMAIL, "password": NEW_PASSWORD}).json()
    assert login["user"]["email_verified_at"] is not None


def test_an_expired_link_changes_nothing(
    client: TestClient, account: dict[str, Any], fake_email: FakeEmailSender, db: Session
) -> None:
    ask_for_link(client)
    [token] = reset_tokens(fake_email)
    row = db.scalars(
        select(EmailToken).where(EmailToken.purpose == EmailTokenPurpose.PASSWORD_RESET)
    ).one()
    row.expires_at = datetime.now(UTC) - timedelta(seconds=1)
    db.commit()

    response = client.post(CONFIRM, json={"token": token, "password": NEW_PASSWORD})

    assert response.status_code == 400
    assert log_in(client, DEFAULT_PASSWORD) == 200


def test_a_verification_token_cant_reset_the_password(
    client: TestClient, account: dict[str, Any], db: Session
) -> None:
    user = db.scalars(select(User).where(User.email == EMAIL)).one()
    verify_token = email_tokens.issue(db, user, EmailTokenPurpose.VERIFY_EMAIL, timedelta(hours=1))

    response = client.post(CONFIRM, json={"token": verify_token, "password": NEW_PASSWORD})

    assert response.status_code == 400
    assert log_in(client, DEFAULT_PASSWORD) == 200


def test_a_weak_password_keeps_the_link_usable(
    client: TestClient, account: dict[str, Any], fake_email: FakeEmailSender
) -> None:
    ask_for_link(client)
    [token] = reset_tokens(fake_email)

    too_short = client.post(CONFIRM, json={"token": token, "password": "short"})
    assert too_short.status_code == 422
    assert too_short.json()["detail"][0]["loc"] == ["body", "password"]

    assert client.post(CONFIRM, json={"token": token, "password": NEW_PASSWORD}).status_code == 204


def test_confirming_validates_the_body(client: TestClient) -> None:
    assert client.post(CONFIRM, json={"password": NEW_PASSWORD}).status_code == 422
    assert (
        client.post(CONFIRM, json={"token": "a" * 201, "password": NEW_PASSWORD}).status_code == 422
    )
    too_long = "p" * 129
    assert client.post(CONFIRM, json={"token": "abc", "password": too_long}).status_code == 422


def test_confirming_is_rate_limited_per_ip(client: TestClient) -> None:
    limit = get_settings().rate_limit_auth_per_ip
    for _ in range(limit):
        client.post(CONFIRM, json={"token": "guess", "password": NEW_PASSWORD})

    response = client.post(CONFIRM, json={"token": "guess", "password": NEW_PASSWORD})

    assert response.status_code == 429


def test_opening_the_link_page_spends_nothing(
    client: TestClient, account: dict[str, Any], fake_email: FakeEmailSender
) -> None:
    """Scanners and prefetchers GET links: there's no GET that takes a token."""
    ask_for_link(client)
    [token] = reset_tokens(fake_email)

    assert client.get(CONFIRM, params={"token": token}).status_code == 405
    assert client.post(CONFIRM, json={"token": token, "password": NEW_PASSWORD}).status_code == 204


def test_confirming_needs_no_session(
    client: TestClient, account: dict[str, Any], fake_email: FakeEmailSender
) -> None:
    """The point of a reset: the user can't sign in."""
    ask_for_link(client)
    [token] = reset_tokens(fake_email)
    client.cookies.clear()

    response = client.post(
        CONFIRM,
        json={"token": token, "password": NEW_PASSWORD},
        headers=auth_header("not-a-token"),  # a stale header is ignored, not a 401
    )

    assert response.status_code == 204
