# ADR 0002: Authentication with short-lived JWTs and rotating refresh cookies

- **Status:** Accepted (revised after the Phase 2 review: per-family reuse detection with a grace window; client implementation added in Phase 5; email verification and password reset added in Phase 12)
- **Date:** 2026-11-16

## Context

The SPA and API are same-origin (Vite proxy in dev, Vercel rewrite in prod). We want
sessions that survive a page reload, without putting long-lived credentials where
JavaScript (and therefore an XSS bug) can read them.

## Decision

| Piece | Choice | Why |
|---|---|---|
| Access token | JWT (HS256, PyJWT), 15 min, kept **in memory** by the SPA | Stateless check on every request; short life limits damage if leaked |
| Refresh token | **Opaque** random 256-bit string, 30 days, `httpOnly; SameSite=Strict; Path=/api/v1/auth` cookie | JS can't read it; it's only sent to auth endpoints |
| Storage | Only `sha256(token)` in `refresh_tokens.token_hash`, never the raw value | A database leak can't be replayed |
| Families | Each login starts a new `family_id`; rotation keeps it | Lets us revoke one session (device) without touching others |
| Rotation | Every `/auth/refresh` revokes the presented token and issues a new one in the same family | Stolen tokens have a short useful life |
| Reuse detection | Presenting a token revoked **more than 10 s ago** (`REFRESH_REUSE_GRACE_SECONDS`) revokes **that family only** | Likely theft: attacker and victim of that session both re-authenticate |
| Grace window | Presenting a token revoked **within** the window → `401`, nothing revoked, **cookie left untouched** | See below |
| Passwords | Argon2id via `pwdlib` (`PasswordHash.recommended()`), rehash-on-login when params change | Current OWASP recommendation; passlib is unmaintained |
| Login errors | Same message and similar timing for unknown email vs wrong password | Prevents account enumeration |

The refresh token is deliberately **not** a JWT: the database row is the source of truth
for expiry and revocation, so a signature would add complexity without adding security.

### Why "401 without revoking" inside the grace window

A token re-presented seconds after rotation is almost always a race: two tabs refreshing
at once, or a retry after the response was lost. Rejecting it is enough, because the cookie
jar is shared between tabs, so the winner's new cookie is already what the browser sends
next. Handing out another token instead would also hand one to an attacker who acts
within the window, and revoking would log out a legitimate user.
The race `401` deliberately sends **no** `Set-Cookie`: clearing the cookie would delete the
newer token the winning request just stored in the shared cookie jar. The cost: a client that
truly lost the rotation response has to log in again, which is rare and safe.

## Client implementation (Phase 5)

Code: `frontend/src/lib/api/session.ts` (session manager), `frontend/src/lib/api/client.ts`
(fetch wrapper), `frontend/src/features/auth/` (session query, guards, forms, sign-out handler).

### Token lifecycle

- The access token lives **only in memory** (a module per tab). It is never written to
  localStorage, sessionStorage or a readable cookie. The only auth-adjacent values in
  localStorage are the theme and accent cache read by `index.html` before React mounts.
- On page load the SPA restores the session with **one** `POST /auth/refresh`: the response
  carries `{access_token, expires_in, user}`, so no `GET /users/me` follows.
- **Proactive refresh** is scheduled from when the response *arrived*, using `expires_in` and a
  monotonic clock (`performance.now()`): 60 s before expiry, or a quarter of the lifetime for
  very short tokens. The client never parses the JWT or compares `exp` with the device clock,
  so a wrong or changing system clock can't break it.
- Requests also check before sending: a token within the margin is refreshed first. A `401` on
  a normal API call refreshes once and retries once; a second `401` ends the session.
- `/auth/login`, `/auth/register`, `/auth/refresh` and `/auth/logout` **never** get the bearer
  token or the refresh-and-retry logic: their `401`s mean "wrong password" or "no session".

### Cross-tab coordination (resolves the open item below)

Tabs share one cookie jar, and every refresh rotates the cookie. Two tabs refreshing at once
would present the same cookie; the backend lets one win and answers the other with the
grace-window `401` (see above).

1. **Web Locks:** each refresh runs inside `navigator.locks.request('jobtrack:auth-refresh', …)`.
   Locks are scoped to the origin and shared by all its tabs and workers, so refreshes are
   serialised: a tab that waited sends the cookie the previous holder just stored, and its
   rotation succeeds. Inside one tab, concurrent callers share a single in-flight request.
   *Verified on MDN (2026-11):* Baseline "widely available" since March 2022; `request()`
   resolves with the callback's result; exclusive mode by default.
2. **Secure contexts only:** `navigator.locks` exists only on HTTPS and `localhost`. Testing
   from another device over a LAN IP (`http://192.168.x.x:5173`) is an insecure context, so the
   app runs **without** locks there, using the fallback below. That is expected, not a bug.
3. **Fallback, and why "retry once" exists:** without locks, the losing tab gets a `401` whose
   body (`"Session expired, please log in again"`) is identical to a dead session's, and the
   only difference (the dead-session response clears the cookie) is a `Set-Cookie` header that
   JavaScript cannot read. So any refresh `401` *except* "no cookie at all" is retried once
   after 400 ms, by which time the winner's cookie is in the jar. A second `401` means signed
   out. If the response was truly lost (rare), the user signs in again, as the backend design
   intends.
4. **"No cookie" is not retried:** the backend answers a refresh without a cookie with
   `"detail": "Not authenticated"`, and a race is impossible without a cookie, so it maps
   straight to *anonymous* (first-time visitors don't wait 400 ms).
   **Coupling:** the client matches these two `detail` strings (named constants in
   `session.ts`). If either changes, the client falls back to the safe path (retry once);
   only the 400 ms optimisation is lost. A machine-readable error code would remove the
   coupling; it's a backend change, deferred.
5. **Sign-out broadcast:** signing out (button, failed refresh, or account deletion later)
   posts `{type: 'signed-out'}` on a `BroadcastChannel`. Every tab that was signed in clears
   its token **and its TanStack Query cache** (which may hold the previous user's data) and
   navigates to `/login`. Tabs that were anonymous ignore it.

### Why Lighthouse reports a console error for anonymous visitors

Every first visit without a session makes one `POST /api/v1/auth/refresh`, which returns
`401 {"detail": "Not authenticated"}`. Browsers log any 4xx response as a console error, so
Lighthouse's *Best practices* check ("no browser errors logged") marks it, capping that score
at 96. This is **by design**: the refresh cookie is httpOnly, so JavaScript cannot tell whether
a session exists without asking the server. The landing page no longer waits for this call
(it renders immediately and swaps its calls to action when the session resolves), so it costs
no rendering time. Decision (2026-11-17): keep it, no backend change.

*Possible later improvement (not planned):* the backend could also set a non-httpOnly
`has_session=1` hint cookie (no secret in it) alongside the refresh cookie, and clear it on
logout or refresh failure. The SPA would skip the refresh call when the hint is absent. The
cost is a second cookie to keep consistent with the real one; if the two disagree, the result
is only an extra or a skipped (then retried) call, never a security issue.

### Routing and forms

- Route loaders gate pages before render: protected pages redirect to `/login?next=…`;
  `/`, `/login` and `/register` forward signed-in users. A `401` from refresh on first load
  means *anonymous*; network or server errors are not sign-outs (protected pages show an
  error, auth pages still render the form).
- `?next=` is validated by `safeNextPath`: only same-origin relative paths starting with a
  single `/`. Protocol-relative `//`, backslashes, absolute and `javascript:`/`data:` URLs and
  control characters fall back to `/dashboard` (no open redirect after sign-in).
- Login shows **one** message for unknown email and wrong password, matching the backend's
  anti-enumeration rule. `429` shows the wait from `Retry-After` and disables the submit button
  until it ends.
- The email pages (`/verify-email`, `/forgot-password`, `/reset-password`) have no guard:
  emailed links open signed in or not, in any browser. See the Phase 12 section below.

## Consequences

- Concurrent refreshes are serialised with `SELECT … FOR UPDATE`, so only one can win.
- Logging out of one device doesn't invalidate access tokens already issued elsewhere;
  they expire within 15 minutes.
- Revoked/expired `refresh_tokens` rows accumulate; a periodic cleanup can be added later.
  So do spent and expired `email_tokens` rows (Phase 12).
- A password reset revokes every refresh token, but access tokens already issued stay valid
  until they expire (15 minutes at most), as after a logout.
- Enums (e.g. `theme`) are VARCHAR + CHECK constraints generated from the Python `StrEnum`
  (the single source of truth). **Alembic autogenerate does not detect CHECK-constraint
  changes**, so adding an enum value needs a hand-written migration (drop + recreate the
  `ck_<table>_<name>` constraint). `alembic check` and `tests/test_migrations.py` will not catch it.

## Roadmap for open items

| Item | Status | When |
|---|---|---|
| Login/register rate limiting | Done (verify client IP before the public deploy) | Backend limiter in Phase 3 (in-process; fine for one Render instance). UI handling of `429` (Retry-After countdown) in Phase 5 |
| Cross-tab refresh coordination | Done (Phase 5) | Web Locks + in-tab sharing, retry-once fallback; see *Client implementation* |
| Email verification + password reset | Done (Phase 12) | See *Email verification and password reset (Phase 12)* below. The deployed demo sends no email (option C) |
| Email domain check at sign-up (MX) | Done | `app/core/email_domain.py`: register only, rejects only DNS-confirmed undeliverable domains (NXDOMAIN, no MX/A/AAAA, null MX, SPF `-all`), fails open on timeouts and resolver errors, 3 s cached resolver, faked DNS in tests |
| Machine-readable auth error codes | Optional | Would remove the client's match on two `detail` strings (see *Coupling*) |

## Email verification and password reset (Phase 12)

The scope was fixed before the phase (tokens hashed and single-use, rate-limited endpoints,
no account enumeration, a reset signs out every device, non-blocking verification, no email
for demo accounts). These are the decisions made while building it.

### Tokens and links

| Piece | Choice | Why |
|---|---|---|
| Table | `email_tokens(user_id, purpose, token_hash UNIQUE, expires_at, used_at)`, `purpose` = `verify_email` or `password_reset` | One mechanism for both; a token never works for the other purpose |
| Token | Random 256-bit, only `sha256` stored (as for refresh tokens) | A database leak can't be replayed |
| Lifetime | Verify 24 h (`EMAIL_VERIFY_TOKEN_HOURS`), reset 30 min (`EMAIL_RESET_TOKEN_MINUTES`) | A reset link grants the account, so it's short-lived |
| Latest link wins | Issuing a token spends the user's unused ones of the same purpose | Only the newest email works; an old one in a forwarded thread is dead |
| Spending | `SELECT … FOR UPDATE`, then `used_at` set in the **same commit** as what it allows | Two submits can't both win; if the password update fails, the link still works |
| Link | `{PUBLIC_APP_URL}/verify-email#token=…` (and `/reset-password`); `PUBLIC_APP_URL` must be `https://` in production | The **fragment** never reaches a server (no access logs, no `Referer`) |

**Spent only by POST.** Opening a link is a GET of the SPA page, which spends nothing; the
page reads the token, removes it from the address bar (React Router's `replace`, which calls
`history.replaceState`) and sets `<meta name="referrer" content="no-referrer">`. Mail scanners
and link prefetchers GET links, so they can't use a token up:

- The **reset** page sends the token only together with the new password, so even a scanner
  that runs JavaScript spends nothing.
- The **verify** page POSTs on load. Scanners rarely run JavaScript, and the worst case is a
  scanner of the recipient's own mailbox confirming the address, which is the truth. A
  "Confirm" button would cost every user a click for that. Accepted.

### Endpoints

| Endpoint | Answer | Notes |
|---|---|---|
| `GET /auth/config` | `{email_delivery}` | Public; the sign-in pages need it before anyone signs in |
| `POST /auth/verify-email {token}` | `204`; `400` for any unusable token (one message) | No session needed: the link may open in another browser. Rate-limited per IP |
| `POST /auth/verify-email/resend` | `202`; `409` already confirmed; `503` no email | Needs a session (the client's one `/auth/*` call that sends the bearer token). 3 per user per hour |
| `POST /auth/password-reset {email}` | `202` for **any** address; `503` no email | Per IP, and 3 per target address per hour, counted for unknown addresses too (a `429` reveals nothing either) |
| `POST /auth/password-reset/confirm {token, password}` | `204`; `400` unusable token | Per IP. Clears this browser's refresh cookie |

**No account enumeration on reset requests.** Same status and body for every address; only
a known one gets an email. The remaining difference is issuing one token row for a known
address, a few milliseconds: below network jitter, and the per-IP and per-address limits cap
how often anyone can sample it. Doing the work in a background task with its own session
would remove it, at the cost of test isolation (tests run in one rolled-back transaction).
Accepted; revisit if the reset endpoint ever sees abuse.

**A successful reset**, in one commit: spends the token, sets the new hash, revokes every
refresh-token family (every device), and marks the address confirmed (the link reached the
inbox). The client ends its session with reason `password-reset`, which signs out the other
tabs through the existing `BroadcastChannel` even when the link opened in a fresh tab, and the
login page says the password changed.

**Verification is non-blocking.** `users.email_verified_at` is null until confirmed; the app
works regardless. A banner under the masthead names the address, offers "Send a new link"
and "Not now" (until the next page load), and re-checks `GET /users/me` when the tab regains
focus, since the link usually opens in another tab.

### Sending

- `EMAIL_DELIVERY=smtp|disabled`. `smtp` is plain SMTP to a catcher (Mailpit locally and in
  e2e); production refuses it with the localhost default. There is deliberately **no
  console sender**: it would log working links.
- Emails are built in the request and sent after the response (`BackgroundTasks`), so a slow
  or failing mail server never delays or fails a sign-up or a reset request. Failures are
  logged by email kind only: never the recipient, the body or the link.
- `disabled`: nothing is sent, `GET /auth/config` says so, and the UI hides the banner,
  resend and "Forgot your password?" (the forgot page explains why). The endpoints answer
  `503` rather than pretending to send.
- Seed and demo accounts are created through the service, not the endpoint, so they get no
  email, and they're marked confirmed (no banner in the demo).

### Provider for the deployed demo: none (option C)

Render's free plan blocks outbound SMTP, and the zero-spend rule rules out paid email APIs and
any free tier that keeps message content. The demo therefore runs with
`EMAIL_DELIVERY=disabled`; both flows are proven locally with Mailpit and in CI by one
Playwright flow against a Mailpit service container (verify, then reset: the old password
fails, each link works once, other sessions end, an unknown address gets the same answer and
no email). If delivery is ever turned on, add a guard so demo accounts still get no email.

*Optional, timeboxed for Phase 13:* sending through the Gmail API over HTTPS. Open questions
before trying: the OAuth app must be "In production" (refresh tokens of apps in "Testing"
expire after 7 days), Gmail's sending limits, and what Google keeps of the messages.

*Hosting note from the same discussion:* hosting stays on Vercel. If it ever moves to
Cloudflare, first try loading the match model from the Hugging Face CDN (check it passes
COEP/CORS) before splitting files for a Worker: Cloudflare caps a file at 25 MiB and the model
is 32.4 MiB.

## Demo accounts (Phase 13)

Visitors should see a filled app in one click, without a sign-up. One shared demo login was
rejected: its password is public, so any visitor could change or delete what the next one
sees, and blocking that means a special case in every write.

**Decision: a temporary account per visitor** (`app/services/demo/`). `POST /auth/demo`
creates a user (`is_demo`, `expires_at` 24 hours later), fills it through the ordinary
services with ~3 months of history, and signs the browser in with an ordinary session. The
password is random and never shown.

- **Expiry.** The session's refresh token ends with the account instead of after 30 days,
  and `get_current_user` refuses an expired account even while its access token is valid.
  Rows are deleted (cascade) when the next demo starts: the free host sleeps, so a scheduled
  job couldn't be relied on. A CHECK constraint ties `is_demo` to `expires_at`, so a real
  account can never expire and a demo one always does.
- **Limits.** 5 demos per IP per 24 hours, and at most 50 at once (`DEMO_MAX_ACCOUNTS`; 0
  switches the feature off). The per-IP count lives in memory and is lost when the host
  sleeps; the cap is counted in the database, under an advisory lock so that simultaneous
  requests can't overshoot it.
- **At the cap, new demos are refused** (503 with `Retry-After`), and the oldest is *not*
  deleted: deleting it would let anyone end other visitors' demos by starting new ones. The
  trade-off is that someone with several addresses can fill the cap for a while.
- **JSON only.** The endpoint takes an empty JSON object, not an empty body. A plain HTML form
  on another site could otherwise post to it and swap a visitor's own session for a demo
  one; browsers send JSON across origins only after a CORS check.
- **No email.** Addresses are under `.invalid` (RFC 2606: never resolves). Resending a
  verification is a 403 and no reset token is ever issued. Changing the address isn't
  possible for any account yet. Deleting one's own demo account works as usual.
- **All or nothing.** The place is taken in one short transaction and the history written in a
  second one; if filling fails, the account is removed.

**In the app.** "Try the demo" is a link to `/demo`, which creates the account, shows that it's
working, and opens the dashboard. A page rather than a button's action: the link works in the
prerendered landing page before any JavaScript. Opening a URL therefore creates an account, so:

- signed-in visitors are redirected to their dashboard first (the sign-in pages' route guard),
  and a link can't replace anyone's session. The guard stops waiting for a slow session check
  after a second, so starting the demo waits for the check too (docs/architecture.md "Cold
  starts");
- leaving the page aborts the request, so a late answer can't replace a newer session;
- `robots.txt` disallows `/demo`, and the per-IP limit covers everything else.

A strip on every page says the changes are deleted after 24 hours, and when. The confirm-your-email
banner never shows, deleting the account needs no typed address, and when a demo ends (or the
visitor signs out, which is final: nobody knows the password) the sign-in page says so and offers
a new one.

**Cost.** Filling takes about 520 small statements. Measured in the production image against
a local database: 1.5 s with 1 CPU, 10-16 s with 0.1 CPU (Render free's share), which is why a
demo gets 26 applications rather than the dev seed's 40. The UI has to show progress. If the
deployed figure is worse, the alternative is copying a template account with a few
`INSERT ... SELECT` statements, at the price of a second way to create the data.
