"""Application settings, loaded from environment variables (and `.env` in local dev)."""

from functools import lru_cache
from pathlib import Path
from typing import Literal, Self

from pydantic import Field, PostgresDsn, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Only for local dev/tests. Production refuses to start with it (see validator below).
_DEV_JWT_SECRET = "dev-only-insecure-jwt-secret-change-me"  # noqa: S105


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        # A failed check stops the server and lands in the host's log: without this, the
        # message quotes the raw settings, secrets and database password included.
        hide_input_in_errors=True,
    )

    app_name: str = "JobTrack API"
    environment: Literal["local", "test", "production"] = "local"
    api_v1_prefix: str = "/api/v1"

    # Format: postgresql+psycopg://user:password@host:5432/dbname
    # Inside docker-compose the host is the `db` service; outside it is `localhost`.
    database_url: PostgresDsn = PostgresDsn(
        "postgresql+psycopg://jobtrack:jobtrack@localhost:5432/jobtrack"
    )
    # Optional separate URL for Alembic; falls back to database_url. Only needed if the app
    # goes through a transaction pooler, which migrations can't use (docs/deployment.md).
    migration_database_url: PostgresDsn | None = None
    # Seconds to wait for a TCP connection (covers a Neon compute waking from suspend).
    db_connect_timeout_seconds: int = Field(default=10, gt=0)
    # Server-side cap on any single SQL statement; 0 disables it.
    db_statement_timeout_ms: int = Field(default=20_000, ge=0)

    # Only needed when the frontend is served from a different origin
    # (in production Vercel proxies /api/* so the app is same-origin).
    cors_origins: list[str] = ["http://localhost:5173"]

    # Shared with the proxy in front of the API, which sends it as X-Origin-Secret; requests
    # without it are refused (app/core/middleware.py). Unset = every request is accepted.
    origin_secret: SecretStr | None = None
    # Where that proxy puts the visitor's address. Only believed when ORIGIN_SECRET is set, i.e.
    # when the request provably came through it. It must be a header visitors can't forge.
    client_ip_header: str = "X-Vercel-Proxied-For"

    # ---- Auth
    jwt_secret_key: SecretStr = SecretStr(_DEV_JWT_SECRET)
    jwt_algorithm: Literal["HS256"] = "HS256"
    access_token_expire_minutes: int = Field(default=15, gt=0)
    refresh_token_expire_days: int = Field(default=30, gt=0)
    refresh_cookie_name: str = "jobtrack_refresh"
    # Browsers treat http://localhost as a secure context, but test clients don't;
    # production must set this to true (enforced below).
    refresh_cookie_secure: bool = False
    # A token rotated less than this many seconds ago is treated as a benign race
    # (two tabs, retried request), not theft. See docs/adr/0002-authentication.md.
    refresh_reuse_grace_seconds: int = Field(default=10, ge=0)

    # ---- Rate limiting (login/register). Counts every attempt, not just failures.
    rate_limit_enabled: bool = True
    # Per client IP, separately for login and for register.
    rate_limit_auth_per_ip: int = Field(default=10, gt=0)
    rate_limit_auth_ip_window_seconds: int = Field(default=60, gt=0)
    # Per target email on login: slows down guessing one account's password from many IPs.
    rate_limit_login_per_email: int = Field(default=5, gt=0)
    rate_limit_login_email_window_seconds: int = Field(default=300, gt=0)

    # ---- Sign-up email check: reject domains that DNS confirms can't receive mail.
    # Register only; fails open on DNS errors/timeouts (app/core/email_domain.py).
    email_domain_check_enabled: bool = True
    email_dns_timeout_seconds: int = Field(default=3, gt=0)

    # ---- Outgoing email: verification and password-reset links (app/core/email.py).
    #   smtp:     plain SMTP to SMTP_HOST:SMTP_PORT. The defaults reach Mailpit, the local
    #             mail catcher (`docker compose up -d mailpit`, inbox at localhost:8025).
    #   disabled: nothing is sent and the UI hides what needs email (the deployed demo).
    email_delivery: Literal["smtp", "disabled"] = "smtp"
    smtp_host: str = "localhost"
    smtp_port: int = Field(default=1025, gt=0, le=65535)
    smtp_timeout_seconds: float = Field(default=10, gt=0)
    email_from: str = "JobTrack <no-reply@jobtrack.local>"
    # Where emailed links point: the SPA's origin (no trailing slash).
    public_app_url: str = "http://localhost:5173"
    email_verify_token_hours: int = Field(default=24, gt=0)
    # Per user, for "resend the verification email".
    rate_limit_verify_resend_per_user: int = Field(default=3, gt=0)
    rate_limit_verify_resend_window_seconds: int = Field(default=3600, gt=0)
    # Reset links are short-lived: one grants the account.
    email_reset_token_minutes: int = Field(default=30, gt=0)
    # Per target email (known or not), for "send me a reset link": nobody can flood an inbox.
    rate_limit_reset_per_email: int = Field(default=3, gt=0)
    rate_limit_reset_email_window_seconds: int = Field(default=3600, gt=0)

    # ---- "Try the demo": a temporary, filled account per visitor (app/services/demo).
    # How many may exist at once; 0 switches the demo off.
    demo_max_accounts: int = Field(default=50, ge=0)
    demo_account_hours: int = Field(default=24, gt=0)
    # Per client IP, over a demo's lifetime: one address can't take all the places.
    rate_limit_demo_per_ip: int = Field(default=5, gt=0)
    rate_limit_demo_window_seconds: int = Field(default=24 * 3600, gt=0)

    # ---- AI match (docs/adr/0004). Where the embeddings are computed:
    #   client: in the user's browser (Transformers.js); the server only tokenizes. Production.
    #   server: on this server with fastembed (dev, self-hosting, reference numbers).
    #   off:    matching disabled; the match page explains why.
    # "client" needs no setup on the server, so a fresh clone works as is.
    match_embeddings: Literal["client", "server", "off"] = "client"
    # MATCH_EMBEDDINGS=server only. The model downloads here on first use, unless the image
    # was built with BAKE_MATCH_MODEL=true, which bakes it in and sets offline mode (a
    # missing model then fails loudly instead of downloading after every spin-down).
    match_model_dir: Path = Path(".model_cache")
    match_model_offline: bool = False
    # Per user, for /match/prepare and /match separately (each counted on its own key).
    # A match is a deliberate action; 30 an hour leaves room for trying several resumes.
    rate_limit_match_per_user: int = Field(default=30, gt=0)
    rate_limit_match_window_seconds: int = Field(default=3600, gt=0)

    @field_validator("database_url", "migration_database_url", mode="before")
    @classmethod
    def _use_psycopg_driver(cls, value: object) -> object:
        """Hosts like Neon/Render hand out `postgres://` or `postgresql://` URLs;
        SQLAlchemy needs the driver spelled out to pick psycopg v3."""
        if isinstance(value, str):
            for prefix in ("postgres://", "postgresql://"):
                if value.startswith(prefix):
                    return "postgresql+psycopg://" + value.removeprefix(prefix)
        return value

    @field_validator("origin_secret", mode="before")
    @classmethod
    def _blank_is_unset(cls, value: object) -> object:
        return None if value == "" else value

    @field_validator("public_app_url")
    @classmethod
    def _no_trailing_slash(cls, value: str) -> str:
        return value.rstrip("/")

    @model_validator(mode="after")
    def _check_production_safety(self) -> Self:
        if self.environment == "production":
            secret = self.jwt_secret_key.get_secret_value()
            if secret == _DEV_JWT_SECRET or len(secret) < 32:
                raise ValueError("JWT_SECRET_KEY must be set to a random value of 32+ characters")
            if not self.refresh_cookie_secure:
                raise ValueError("REFRESH_COOKIE_SECURE must be true in production")
            if self.origin_secret is None or len(self.origin_secret.get_secret_value()) < 32:
                # Without it anyone can call the API directly with a made-up client IP.
                raise ValueError("ORIGIN_SECRET must be set to a random value of 32+ characters")
            if self.email_delivery == "smtp" and self.smtp_host in {"localhost", "127.0.0.1"}:
                # The localhost default is the dev mail catcher: in production it would
                # silently send nothing. Choose a real host or EMAIL_DELIVERY=disabled.
                raise ValueError("EMAIL_DELIVERY=smtp in production needs a real SMTP_HOST")
            if self.email_delivery != "disabled" and not self.public_app_url.startswith("https://"):
                # Emailed links carry single-use tokens: never over plain HTTP.
                raise ValueError("PUBLIC_APP_URL must be an https:// URL in production")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
