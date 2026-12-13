"""Only the proxy may call the API in production, and no response may be cached."""

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.core.config import get_settings
from app.core.middleware import ORIGIN_SECRET_HEADER

SECRET = "Zt4qLw9sXe2RkVb7Nc5JmYh8Ug3PdFa6"


@pytest.fixture
def origin_secret(monkeypatch: pytest.MonkeyPatch) -> str:
    monkeypatch.setattr(get_settings(), "origin_secret", SecretStr(SECRET))
    return SECRET


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {ORIGIN_SECRET_HEADER: ""},
        {ORIGIN_SECRET_HEADER: "wrong"},
        # What Vercel sends when the variable isn't set in the project.
        {ORIGIN_SECRET_HEADER: "$ORIGIN_SECRET"},
        {"X-Forwarded-For": "203.0.113.9"},
    ],
)
@pytest.mark.usefixtures("origin_secret")
def test_direct_requests_are_refused(client: TestClient, headers: dict[str, str]) -> None:
    response = client.get("/api/v1/auth/config", headers=headers)

    assert response.status_code == 403
    assert response.json() == {"detail": "This API only answers requests made through the app"}


@pytest.mark.usefixtures("origin_secret")
def test_a_refused_request_never_reaches_the_endpoint(client: TestClient) -> None:
    response = client.post("/api/v1/auth/demo", json={})

    assert response.status_code == 403
    assert "set-cookie" not in response.headers


def test_a_non_ascii_secret_is_refused_not_an_error(client: TestClient, origin_secret: str) -> None:
    headers = [(ORIGIN_SECRET_HEADER.encode(), "é".encode("latin-1") + origin_secret.encode())]

    assert client.get("/api/v1/auth/config", headers=headers).status_code == 403


def test_requests_through_the_proxy_are_answered(client: TestClient, origin_secret: str) -> None:
    response = client.get("/api/v1/auth/config", headers={ORIGIN_SECRET_HEADER: origin_secret})

    assert response.status_code == 200


@pytest.mark.usefixtures("origin_secret")
def test_the_hosts_health_check_needs_no_secret(client: TestClient) -> None:
    assert client.get("/api/v1/health").status_code == 200
    # Readiness queries the database: not for anonymous callers.
    assert client.get("/api/v1/health/ready").status_code == 403


def test_without_a_secret_every_request_is_answered(client: TestClient) -> None:
    assert get_settings().origin_secret is None
    assert client.get("/api/v1/auth/config").status_code == 200


@pytest.mark.parametrize(
    ("path", "status"),
    [("/auth/config", 200), ("/users/me", 401), ("/no-such-page", 404)],
)
def test_responses_are_never_cached(client: TestClient, path: str, status: int) -> None:
    response = client.get(f"/api/v1{path}")

    assert response.status_code == status
    assert response.headers["cache-control"] == "no-store"
