# Deployment

JobTrack runs on three free plans: **Neon** (Postgres), **Render** (API) and **Vercel** (the app).
Set them up in that order, because each needs something from the one before. Allow about an hour.

**Don't add a payment method anywhere.** Neon's pricing page says its free plan needs no card, and
Render's first-deploy guide says no payment is required; Vercel's docs don't say. If a sign-up
insists on a card, stop: the project's rule is zero spend. Without a card, going over a limit
pauses the service instead of costing money.

## How a request gets there

```
browser ──> Vercel ── /            the built app (static files)
                  └── /api/*  ──>  Render (API)  ──>  Neon (Postgres)
                      + X-Origin-Secret
```

The browser only talks to Vercel, so the app and the API share one origin and the refresh cookie
needs no cross-site exceptions. Vercel adds a secret header to what it forwards, and the API
refuses anything without it ([why](#the-origin-secret)).

## Before you start

1. The code to deploy is on `main`, and CI is green.
2. Make two secrets, one for `JWT_SECRET_KEY` and one for `ORIGIN_SECRET`. This puts a new one on the
   clipboard without a trailing line break, which Vercel would reject. Run it once for each, and
   paste each into a password manager:

   ```powershell
   py -c "import secrets; print(secrets.token_urlsafe(48), end='')" | Set-Clipboard
   ```

   Never commit them or paste them in a chat.
3. Pick a region near your visitors. Neon and Render must be in the **same place**: filling a demo
   makes about 520 round trips to the database, half a second at 1 ms each and 40 seconds at 80 ms.
   Neither region can be changed later.

   | Neon | Render |
   |---|---|
   | AWS Europe (Frankfurt) | Frankfurt |
   | AWS US East (N. Virginia) | Virginia |
   | AWS US East (Ohio) | Ohio |
   | AWS US West (Oregon) | Oregon |
   | AWS Asia Pacific (Singapore) | Singapore |

Dashboards change: button names below may differ a little from what you see.

## 1. Neon: the database

1. Sign up at [neon.com](https://neon.com) and create a project: Postgres 18, your region.
2. Open **Connect** and switch **Connection pooling off**. The host must **not** contain
   `-pooler` ([why](#the-direct-connection-not-the-pooled-one)).
3. Copy the connection string. It is used as is; keep it with your secrets.

## 2. Render: the API

1. Sign up at [render.com](https://render.com) with GitHub, and give it access to this
   repository only.
2. Create a **Web Service** from the repository:

   | Setting | Value |
   |---|---|
   | Language / runtime | Docker |
   | Branch | `main` |
   | Region | the one matching Neon |
   | Root Directory | `backend` |
   | Instance type | **Free** (check this: a paid one may be preselected) |
   | Health Check Path (Advanced) | `/api/v1/health` |
   | Auto-Deploy (Advanced) | After CI checks pass |

3. Add the environment variables:

   | Variable | Value |
   |---|---|
   | `ENVIRONMENT` | `production` |
   | `DATABASE_URL` | the Neon connection string |
   | `JWT_SECRET_KEY` | your first secret |
   | `ORIGIN_SECRET` | your second secret |
   | `REFRESH_COOKIE_SECURE` | `true` |
   | `EMAIL_DELIVERY` | `disabled` |
   | `CORS_ORIGINS` | `[]` |

   The API refuses to start in production if one of the safety settings is missing or weak, and
   the log says which. Everything else has a sensible default (`backend/app/core/config.py`).
4. Create it and watch the log. It builds the image, applies the migrations, and ends with
   `Uvicorn running on http://0.0.0.0:10000`.
5. Note the service's address, like `https://something.onrender.com`, and check it:

   ```powershell
   curl.exe -i https://something.onrender.com/api/v1/health
   ```

   That answers `200`. `/api/v1/auth/config` answers `403`, which is right: you aren't Vercel.

## 3. Point the app at the API

In `frontend/vercel.json`, the `/api` route's `dest` holds the Render host. Replace it with yours
(keep `https://` and `/api/$1`), commit it and get it onto `main`. The address isn't a secret. It must
be **your** service: sign-ins and passwords are sent there, along with your `ORIGIN_SECRET`.

## 4. Vercel: the app

1. Sign up at [vercel.com](https://vercel.com) with GitHub on the free **Hobby** plan, and import
   the repository. Vercel also detects the backend and offers to host both: choose **Import single
   project** for `frontend`.
2. Set:

   | Setting | Value |
   |---|---|
   | Root Directory | `frontend` |
   | Framework Preset | Vite |
   | Install and build commands | leave them: `vercel.json` sets both |

3. Add the environment variable **before** the first deploy:

   | Variable | Environments | Value |
   |---|---|---|
   | `ORIGIN_SECRET` | Production only | the same second secret as on Render |

   Choose the secret type. A changed variable only applies to new
   deployments, so redeploy after editing one.
4. Deploy. The build also downloads the match model (~35 MB).

Preview deployments (one per pull request) have no `ORIGIN_SECRET`, so their API calls get a 403.
That's on purpose: a preview must not write to the live database.

## 5. Check the live site

Set your address once per PowerShell window:

```powershell
$app = "https://your-app.vercel.app"
```

**The API answers through Vercel and isn't cached.** Expect `200`, `cache-control: no-store`, and no
`x-vercel-cache: HIT` even when you repeat it:

```powershell
curl.exe -i "$app/api/v1/auth/config"
```

**The rate limit can't be dodged with a made-up address.** This sends 12 sign-ins, each claiming
another IP. Expect `401` ten times, then `429`. If all are `401`, a fake address was believed. Repeat
this now and then: the header it depends on isn't documented ([why](#the-visitors-address)).

```powershell
1..12 | ForEach-Object {
  $body = @{ email = "check$_@mailbox-ok.com"; password = "not-a-real-password" } | ConvertTo-Json
  $ip = "203.0.113.$_"
  $fake = @{ "X-Forwarded-For" = $ip; "X-Vercel-Forwarded-For" = $ip; "X-Vercel-Proxied-For" = $ip }
  try { (Invoke-WebRequest "$app/api/v1/auth/login" -Method Post -ContentType "application/json" -Body $body -Headers $fake -UseBasicParsing).StatusCode }
  catch { [int]$_.Exception.Response.StatusCode }
}
```

**Visitors are counted separately.** Straight after that, sign in or start a demo from a phone on
mobile data. If the phone gets "Too many attempts" too, the API sees one shared address instead of
each visitor's.

**By hand:**

- [ ] "Try the demo" opens a filled dashboard. Time it: up to 20 seconds is expected.
- [ ] Reloading keeps you signed in, and signing out works.
- [ ] Opening `/applications` directly works (no 404).
- [ ] "Forgot your password?" is hidden, since the site sends no email.
- [ ] A match runs, and `crossOriginIsolated` in the browser console is `true`.

**A cold start.** Leave the site alone for 20 minutes, then time the first request and note its
status and type. Render doesn't document what a request gets during a start; here it was held, then
answered `200` after 28 seconds:

```powershell
curl.exe -s -o NUL -w "%{http_code} %{content_type} %{time_total}s\n" "$app/api/v1/auth/config"
```

If a start takes over 90 seconds, raise `WAKE_BUDGET_MS` in `frontend/src/lib/api/wake.ts`.

## When something goes wrong

| What you see | Likely cause |
|---|---|
| Render log: `ORIGIN_SECRET must be set…`, or another setting named | That variable is missing or too short. |
| Render log: `unsupported startup parameter in options` | `DATABASE_URL` is Neon's pooled address. Use the direct one. |
| "This API only answers requests made through the app" on the live site | `ORIGIN_SECRET` differs between Render and Vercel, or Vercel hasn't been redeployed since it was added. |
| "Can't reach JobTrack", and `/api` answers 502 `TRANSFORM_INVALID_HEADER_VALUE` | `ORIGIN_SECRET` on Vercel contains a line break or another character not allowed in a header. Paste it again, then redeploy. |
| "Waking the server up" that never ends | `vercel.json` has the wrong address, or the API isn't running: check Render's log. |
| Vercel build: “broken lockfile” or `ERR_INVALID_THIS` | It used its own old pnpm. Check that the dashboard doesn't override `installCommand` ([why it's set](#vercels-install-command)). |
| Everything stopped | A free limit was reached (below). |

To undo a bad release, roll back to an earlier deployment in Vercel or Render. Migrations aren't
rolled back with it.

## Free limits that matter

Checked in December 2026.

| Service | Limit | What it means here |
|---|---|---|
| Render | Sleeps after 15 idle minutes | About a minute to wake (docs/architecture.md "Cold starts"). |
| Render | 750 instance hours a month | Enough for one service running all month. |
| Render | 5 GB outbound, 500 build minutes a month | Fine for JSON; each merge to `main` uses a build. |
| Render | One instance, 0.1 CPU, 512 MB | Rate limits can live in memory. |
| Neon | 100 compute hours a month, sleeps after 5 idle minutes | About 400 hours awake at the smallest size. |
| Neon | 1 GB storage, 5 GB outbound per project | Plenty: demo accounts are deleted after a day. |
| Vercel | 100 GB transfer a month | The model is ~35 MB for each new visitor who runs a match. |

## Why it's set up this way

### The origin secret

Login, sign-up and demo limits count per client IP, which the API learns from a header. Render's own
URL is public and can't be closed on the free plan, so anyone calling it directly could send any
header, claim a new address each time and never hit a limit.

So Vercel adds `X-Origin-Secret` ([its documented way](https://vercel.com/docs/routing/rewrites)
to restrict an origin), and `OriginSecretMiddleware` answers 403 without it. Only `/api/v1/health`
is exempt, for Render's health check. If the variable is missing in Vercel, the header holds the
text `$ORIGIN_SECRET` and is refused like any wrong value.

The limits live in the API's memory, so they reset when it sleeps and assume one instance. Move
them to Redis before running more.

### The visitor's address

Vercel's docs say `X-Forwarded-For` holds the visitor's address. On the live site (December 2026), a
forged one got through about half the time, and 22 sign-ins passed before the first block instead
of 10. We then looked at every header reaching the API that held an IP address:

| Header | Forged by a visitor |
|---|---|
| `X-Forwarded-For` (first value) | believed about half the time |
| `X-Vercel-Forwarded-For` | believed about half the time |
| `X-Vercel-Proxied-For` | never, in 198 tries (repeated, empty, listed, dropped through `Connection`) |
| `CF-Connecting-IP`, `True-Client-IP` | hold Vercel's address, so no use here |

So the limits use `X-Vercel-Proxied-For` (`CLIENT_IP_HEADER`), and only when `ORIGIN_SECRET` is set,
because then the request provably came through Vercel. **Vercel doesn't document that header**, so it
could change. If it disappears, the limits fall back to `X-Forwarded-For` and the API logs a
warning. Two limits don't depend on it: 5 sign-ins per email in 5 minutes, and 50 demo accounts at
once.

### Nothing is cached

Vercel caches proxied responses by default when their headers allow it (projects created since
April 2026). Every API answer is one user's data, so the API sends `Cache-Control: no-store`
(`NoStoreMiddleware`) and `vercel.json` switches that caching off for `/api`. Either is enough.

### The direct connection, not the pooled one

Neon also offers a pooled address (PgBouncer). The API doesn't use it:

- It would fail to start. `statement_timeout` is set through a startup option that
  [the pooler rejects](https://neon.com/docs/connect/connection-errors).
- The API is one long-running process with its own small pool (at most 15 connections, where the
  smallest Neon compute allows 105), and Neon advises against pooling twice.
- Migrations need a direct connection anyway, so one URL does for both.

With many instances or serverless functions this would change: point `DATABASE_URL` at the pooler,
set `DB_STATEMENT_TIMEOUT_MS=0` (and `ALTER ROLE … SET statement_timeout` instead), and
`MIGRATION_DATABASE_URL` to the direct address.

### Vercel's install command

Vercel picks a pnpm version by reading the lockfile. It can't read the one pnpm 12 writes (two YAML
documents in one file) and falls back to pnpm 6, which fails. Its Corepack setting doesn't help:
it looked for `packageManager` outside `frontend/`, where our `package.json` is. So `vercel.json`
installs with the exact version that `package.json` names, through `npx`.

### Connections to a database that sleeps

- **`pool_pre_ping=True`**: when Neon suspends, connections waiting in our pool go stale. Each is
  checked before use and replaced if dead, which also wakes Neon (well under a second). Without
  it, the first request after a quiet spell would fail.
- **`DB_CONNECT_TIMEOUT_SECONDS=10`** leaves room for that and still fails fast in an outage.
- **`DB_STATEMENT_TIMEOUT_MS=20000`** stops a runaway query. Migrations run without it, because
  building an index can be slow.

### The image and start-up

The container applies migrations, then serves. That's fine for one instance, and Render's free
plan has no separate release step. Python's standard library is compiled when the image is built:
the base image ships without bytecode, and compiling it on every start took the container from
34-36 s to 66-81 s at 0.1 CPU (measured locally, two runs each).

### Demo accounts

"Try the demo" creates them (ADR 0002 "Demo accounts"). Nothing is seeded by hand, and
`scripts/seed.py` isn't in the image and refuses to run in production. `DEMO_MAX_ACCOUNTS` (default
50) caps how many exist at once; `0` switches the demo off.
