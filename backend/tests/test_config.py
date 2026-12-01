import pytest
from pydantic import SecretStr, ValidationError

from app.core.config import Settings

STRONG_SECRET = SecretStr("k3Q9vX2mZp7LwR4tYb8NcJ6hFd1sGa5e")


def test_production_refuses_the_dev_jwt_secret() -> None:
    with pytest.raises(ValidationError, match="JWT_SECRET_KEY"):
        Settings(environment="production", refresh_cookie_secure=True)


def test_production_refuses_insecure_refresh_cookie() -> None:
    with pytest.raises(ValidationError, match="REFRESH_COOKIE_SECURE"):
        Settings(environment="production", jwt_secret_key=STRONG_SECRET)


def test_production_accepts_safe_settings() -> None:
    settings = Settings(
        environment="production",
        jwt_secret_key=STRONG_SECRET,
        refresh_cookie_secure=True,
        email_delivery="disabled",
    )

    assert settings.environment == "production"


def test_production_refuses_smtp_to_the_dev_mail_catcher() -> None:
    """The localhost default is Mailpit: in production it would quietly send nothing."""
    with pytest.raises(ValidationError, match="SMTP_HOST"):
        Settings(environment="production", jwt_secret_key=STRONG_SECRET, refresh_cookie_secure=True)


def test_production_accepts_smtp_to_a_real_host() -> None:
    settings = Settings(
        environment="production",
        jwt_secret_key=STRONG_SECRET,
        refresh_cookie_secure=True,
        smtp_host="smtp.mail-relay.net",
        public_app_url="https://jobtrack-demo.vercel.app/",
    )

    assert settings.email_delivery == "smtp"
    assert settings.public_app_url == "https://jobtrack-demo.vercel.app"  # no trailing slash


def test_production_links_must_use_https() -> None:
    """Emailed links carry single-use tokens."""
    with pytest.raises(ValidationError, match="PUBLIC_APP_URL"):
        Settings(
            environment="production",
            jwt_secret_key=STRONG_SECRET,
            refresh_cookie_secure=True,
            smtp_host="smtp.mail-relay.net",
            public_app_url="http://jobtrack-demo.vercel.app",
        )


def test_email_delivery_defaults_to_smtp_for_the_local_mail_catcher(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for name in ("EMAIL_DELIVERY", "SMTP_HOST", "SMTP_PORT"):
        monkeypatch.delenv(name, raising=False)

    settings = Settings(_env_file=None)

    assert (settings.email_delivery, settings.smtp_host, settings.smtp_port) == (
        "smtp",
        "localhost",
        1025,
    )


def test_email_delivery_rejects_unknown_modes() -> None:
    with pytest.raises(ValidationError, match="email_delivery"):
        Settings(email_delivery="console")  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "url", ["postgres://u:p@db.neon.tech/app", "postgresql://u:p@db.neon.tech/app"]
)
def test_hosted_database_urls_get_the_psycopg_driver(url: str) -> None:
    settings = Settings(database_url=url)  # type: ignore[arg-type]  # str is coerced

    assert str(settings.database_url) == "postgresql+psycopg://u:p@db.neon.tech/app"


def test_match_embeddings_default_to_the_browser(monkeypatch: pytest.MonkeyPatch) -> None:
    """A fresh clone matches without setup: the browser embeds, the server only tokenizes."""
    monkeypatch.delenv("MATCH_EMBEDDINGS", raising=False)

    assert Settings(_env_file=None).match_embeddings == "client"


def test_match_embeddings_reject_unknown_modes() -> None:
    with pytest.raises(ValidationError, match="match_embeddings"):
        Settings(match_embeddings="hosted")  # type: ignore[arg-type]
