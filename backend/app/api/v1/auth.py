import logging
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Request, Response, status
from fastapi.responses import JSONResponse

from app.api.cookies import clear_refresh_cookie, set_refresh_cookie
from app.api.deps import CurrentUser, DbSession, EmailSenderDep
from app.core.config import get_settings
from app.core.email import deliver, email_delivery_enabled
from app.core.errors import ServiceUnavailableError, UnauthorizedError
from app.core.rate_limit import Limit, limiter
from app.core.security import create_access_token
from app.models import User
from app.schemas.auth import (
    AuthConfig,
    AuthResponse,
    DemoRequest,
    LoginRequest,
    PasswordResetConfirm,
    PasswordResetRequest,
    RegisterRequest,
    VerifyEmailRequest,
)
from app.schemas.user import UserRead
from app.services import auth as auth_service
from app.services import password_reset, verification
from app.services.demo import accounts as demo_accounts

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth", tags=["auth"])


def _auth_response(user: User) -> AuthResponse:
    return AuthResponse(
        access_token=create_access_token(user.id),
        expires_in=get_settings().access_token_expire_minutes * 60,
        user=UserRead.model_validate(user),
    )


def _start_session(db: DbSession, response: Response, user: User) -> AuthResponse:
    set_refresh_cookie(response, auth_service.issue_refresh_token(db, user))
    return _auth_response(user)


def _client_ip(request: Request) -> str:
    """The visitor's address, for rate limits. In production only Vercel can reach this API
    (OriginSecretMiddleware), but it passes on a forged X-Forwarded-For about half the time, so
    its own header is used instead: docs/deployment.md "The visitor's address"."""
    settings = get_settings()
    if settings.origin_secret is not None:
        address = request.headers.get(settings.client_ip_header)
        if address:
            return address
        logger.warning("No %s header: per-IP limits can be dodged", settings.client_ip_header)
    return request.client.host if request.client else "unknown"


def _limit_per_ip(request: Request, action: str) -> None:
    settings = get_settings()
    if settings.rate_limit_enabled:
        limiter.hit(
            f"{action}:ip:{_client_ip(request)}",
            Limit(settings.rate_limit_auth_per_ip, settings.rate_limit_auth_ip_window_seconds),
        )


_RATE_LIMITED: dict[int | str, dict[str, Any]] = {
    429: {"description": "Too many attempts; see the Retry-After header"}
}


@router.post("/register", status_code=status.HTTP_201_CREATED, responses=_RATE_LIMITED)
def register(
    data: RegisterRequest,
    request: Request,
    db: DbSession,
    response: Response,
    background: BackgroundTasks,
    sender: EmailSenderDep,
) -> AuthResponse:
    """Create an account and log straight in. A verification email follows (sent after the
    response) when the server sends email; the account works before it's confirmed."""
    _limit_per_ip(request, "register")
    user = auth_service.register_user(db, data)
    if email_delivery_enabled():
        background.add_task(deliver, sender, verification.verification_email(db, user))
    return _start_session(db, response, user)


@router.post("/login", responses=_RATE_LIMITED)
def login(data: LoginRequest, request: Request, db: DbSession, response: Response) -> AuthResponse:
    _limit_per_ip(request, "login")
    settings = get_settings()
    if settings.rate_limit_enabled:
        limiter.hit(
            f"login:email:{data.email}",
            Limit(
                settings.rate_limit_login_per_email, settings.rate_limit_login_email_window_seconds
            ),
        )
    user = auth_service.authenticate(db, data.email, data.password)
    return _start_session(db, response, user)


@router.post(
    "/demo",
    status_code=status.HTTP_201_CREATED,
    responses={
        **_RATE_LIMITED,
        503: {"description": "Every demo place is taken (see Retry-After), or demos are off"},
    },
)
def start_demo(
    _data: DemoRequest, request: Request, db: DbSession, response: Response
) -> AuthResponse:
    """Create a temporary account with ~3 months of example history and sign straight in.
    It's the visitor's alone and is deleted after 24 hours (`user.expires_at`)."""
    settings = get_settings()
    # Not counted while demos are off: that answer costs nothing.
    if settings.rate_limit_enabled and demo_accounts.demo_accounts_enabled():
        limiter.hit(
            f"demo:ip:{_client_ip(request)}",
            Limit(settings.rate_limit_demo_per_ip, settings.rate_limit_demo_window_seconds),
        )
    return _start_session(db, response, demo_accounts.create_demo_account(db))


@router.post("/refresh", response_model=AuthResponse)
def refresh(request: Request, db: DbSession, response: Response) -> AuthResponse | JSONResponse:
    """Swap the refresh cookie for a new access token (and a rotated refresh cookie).
    The SPA calls this on page load to restore a session, and when an access token expires."""
    raw = request.cookies.get(get_settings().refresh_cookie_name)
    if not raw:
        raise UnauthorizedError("Not authenticated")
    try:
        user, new_raw = auth_service.rotate_refresh_token(db, raw)
    except auth_service.RefreshRaceError:
        # Lost a race with a concurrent refresh: plain 401, cookie untouched (clearing it
        # would delete the newer token the winning request just set in the shared jar).
        raise
    except UnauthorizedError as exc:
        # Dead token: return (not raise) so the cookie is cleared too. Headers set on
        # `response` are discarded when an exception propagates.
        error = JSONResponse(
            status_code=exc.status_code, content={"detail": exc.detail}, headers=exc.headers
        )
        clear_refresh_cookie(error)
        return error
    set_refresh_cookie(response, new_raw)
    return _auth_response(user)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(request: Request, db: DbSession, response: Response) -> None:
    """Revoke the current refresh token. Idempotent: succeeds even without a session."""
    raw = request.cookies.get(get_settings().refresh_cookie_name)
    if raw:
        auth_service.revoke_refresh_token(db, raw)
    clear_refresh_cookie(response)


EMAIL_UNAVAILABLE = "Email isn’t available on this server"


@router.get("/config")
def get_config() -> AuthConfig:
    """Public: the sign-in pages need it before anyone is signed in."""
    return AuthConfig(
        email_delivery=email_delivery_enabled(),
        demo_accounts=demo_accounts.demo_accounts_enabled(),
    )


@router.post("/verify-email", status_code=status.HTTP_204_NO_CONTENT, responses=_RATE_LIMITED)
def verify_email(data: VerifyEmailRequest, request: Request, db: DbSession) -> None:
    """Confirm the address with the token from the emailed link. POST only: opening the
    link (a GET of the SPA page) never spends the token. No session needed, since the link
    may open in another browser. 400 for any unusable token."""
    _limit_per_ip(request, "verify-email")
    verification.verify_email(db, data.token)


@router.post(
    "/verify-email/resend",
    status_code=status.HTTP_202_ACCEPTED,
    responses={
        **_RATE_LIMITED,
        403: {"description": "Demo accounts don't use email"},
        409: {"description": "Already confirmed"},
        503: {"description": "This server sends no email"},
    },
)
def resend_verification_email(
    user: CurrentUser, db: DbSession, background: BackgroundTasks, sender: EmailSenderDep
) -> None:
    """Send a new verification link; earlier links stop working."""
    if not email_delivery_enabled():
        raise ServiceUnavailableError(EMAIL_UNAVAILABLE)
    settings = get_settings()
    if settings.rate_limit_enabled:
        limiter.hit(
            f"verify-resend:user:{user.id}",
            Limit(
                settings.rate_limit_verify_resend_per_user,
                settings.rate_limit_verify_resend_window_seconds,
            ),
        )
    background.add_task(deliver, sender, verification.resend_verification(db, user))


@router.post(
    "/password-reset",
    status_code=status.HTTP_202_ACCEPTED,
    responses={**_RATE_LIMITED, 503: {"description": "This server sends no email"}},
)
def request_password_reset(
    data: PasswordResetRequest,
    request: Request,
    db: DbSession,
    background: BackgroundTasks,
    sender: EmailSenderDep,
) -> None:
    """Email a reset link if an account uses this address. The answer is the same either
    way, so it never reveals whether an account exists. Earlier links stop working."""
    if not email_delivery_enabled():
        raise ServiceUnavailableError(EMAIL_UNAVAILABLE)
    _limit_per_ip(request, "password-reset")
    settings = get_settings()
    if settings.rate_limit_enabled:
        # Counted for unknown addresses too, so a 429 reveals nothing either.
        limiter.hit(
            f"password-reset:email:{data.email}",
            Limit(
                settings.rate_limit_reset_per_email,
                settings.rate_limit_reset_email_window_seconds,
            ),
        )
    email = password_reset.reset_email_for(db, data.email)
    if email is not None:
        background.add_task(deliver, sender, email)


@router.post(
    "/password-reset/confirm", status_code=status.HTTP_204_NO_CONTENT, responses=_RATE_LIMITED
)
def confirm_password_reset(
    data: PasswordResetConfirm, request: Request, db: DbSession, response: Response
) -> None:
    """Set a new password with the token from the emailed link. Every session is signed
    out, this browser's included: the user then signs in with the new password. 400 for
    any unusable token (the password is then unchanged)."""
    _limit_per_ip(request, "password-reset-confirm")
    password_reset.reset_password(db, data.token, data.password)
    clear_refresh_cookie(response)
