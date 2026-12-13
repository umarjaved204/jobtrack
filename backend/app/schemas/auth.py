from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, EmailStr, Field

from app.schemas.user import FullName, UserRead

# Emails are compared case-insensitively everywhere: normalise once at the edge.
NormalizedEmail = Annotated[EmailStr, AfterValidator(lambda v: v.lower())]
# Argon2 has no 72-byte limit (unlike bcrypt); the max only guards against huge payloads.
NewPassword = Annotated[str, Field(min_length=8, max_length=128)]


class RegisterRequest(BaseModel):
    email: NormalizedEmail
    password: NewPassword
    full_name: FullName


class LoginRequest(BaseModel):
    email: NormalizedEmail
    password: Annotated[str, Field(min_length=1, max_length=128)]


class AuthResponse(BaseModel):
    """Returned by register, login and refresh. The refresh token is NOT in the body:
    it's set as an httpOnly cookie so JavaScript can never read it."""

    access_token: str
    token_type: Literal["bearer"] = "bearer"  # noqa: S105  (not a secret)
    expires_in: int = Field(description="Access token lifetime in seconds")
    user: UserRead


class VerifyEmailRequest(BaseModel):
    # Tokens are 43 characters; the cap only guards against huge payloads.
    token: Annotated[str, Field(min_length=1, max_length=200)]


class PasswordResetRequest(BaseModel):
    email: NormalizedEmail


class PasswordResetConfirm(BaseModel):
    token: Annotated[str, Field(min_length=1, max_length=200)]
    password: NewPassword


class DemoRequest(BaseModel):
    """An empty JSON object, on purpose. Requiring JSON means another site can't post here
    with a plain HTML form and swap a visitor's session for a demo one: browsers only send
    JSON across origins after a CORS check, which fails."""

    model_config = ConfigDict(extra="forbid")


class AuthConfig(BaseModel):
    """What the sign-in and account screens can offer on this server."""

    email_delivery: bool = Field(
        description="False when the server sends no email: hide resend and password reset"
    )
    demo_accounts: bool = Field(description="False when POST /auth/demo is switched off")
