"""HTTP middleware for running behind the public proxy (docs/deployment.md)."""

import secrets

from starlette.datastructures import Headers, MutableHeaders
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.config import get_settings

ORIGIN_SECRET_HEADER = "X-Origin-Secret"  # noqa: S105  # a header name


class OriginSecretMiddleware:
    """Refuse requests that didn't come through our proxy.

    The API's own URL is public too. A caller using it directly could send any
    X-Forwarded-For, which uvicorn trusts, and so dodge every per-IP limit. Vercel adds a
    secret header to what it forwards (frontend/vercel.json); without it, the answer is 403.
    Off when ORIGIN_SECRET isn't set (local dev, tests); production requires it.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and not _is_allowed(scope):
            response = JSONResponse(
                {"detail": "This API only answers requests made through the app"}, status_code=403
            )
            await response(scope, receive, send)
            return
        await self.app(scope, receive, send)


def _is_allowed(scope: Scope) -> bool:
    settings = get_settings()
    if settings.origin_secret is None:
        return True
    # The host's health check calls the API directly. Liveness only: it reveals nothing and
    # doesn't touch the database.
    if scope["path"] == f"{settings.api_v1_prefix}/health":
        return True
    sent = Headers(scope=scope).get(ORIGIN_SECRET_HEADER, "")
    expected = settings.origin_secret.get_secret_value()
    return secrets.compare_digest(sent.encode(), expected.encode())


class NoStoreMiddleware:
    """`Cache-Control: no-store` on every response that doesn't set its own.

    Answers are one user's private data, and Vercel's CDN may cache what it proxies.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        async def send_no_store(message: Message) -> None:
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message).setdefault("Cache-Control", "no-store")
            await send(message)

        await self.app(scope, receive, send_no_store if scope["type"] == "http" else send)
