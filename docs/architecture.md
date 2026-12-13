# Architecture

_Filled in as the system takes shape; a diagram arrives in Phase 13._

## Request flow

### Production

```
Browser
  │  https://<app>.vercel.app/...           (one origin for the SPA and the API)
  ▼
Vercel edge ── static files (`/` is prerendered; client routes fall back to app.html)
  │  /api/*  (vercel.json rewrite to an external origin; the browser never sees Render)
  │  sets X-Forwarded-For = <browser IP>                       ⚠ expected: verify (1)
  ▼
Render load balancer
  │  appends the IP it received the request from (a Vercel egress IP)  ⚠ verify (1)
  │  X-Forwarded-For: <browser IP>, <vercel IP>
  ▼
uvicorn (--proxy-headers --forwarded-allow-ips='*') ──► FastAPI
  │  request.client.host := LEFTMOST X-Forwarded-For entry    ✔ checked in uvicorn's source
  ▼
Neon PostgreSQL: pooled endpoint for the app, direct endpoint for Alembic migrations
```

Same-origin means the refresh cookie is first-party (`SameSite=Strict` works) and the API
needs no CORS in production.

**Who sets `X-Forwarded-For`, and why it matters.** The rate limiter keys on
`request.client.host`. With `--forwarded-allow-ips='*'`, uvicorn trusts every hop and
returns the **leftmost** entry, which is exactly the one a client can forge. That's only
safe if Vercel **overwrites** any client-supplied `X-Forwarded-For` with the real browser IP.

(1) Not yet verified: Vercel's and Render's exact header behaviour. Test after the first
deploy (Phase 13): send `X-Forwarded-For: 1.2.3.4` to the deployed login endpoint
repeatedly. If the limit doesn't trigger, the header is spoofable; fix it by restricting
`--forwarded-allow-ips` or by keying on a platform header that clients can't set.
Details: [deployment.md](./deployment.md#client-ip-for-rate-limiting).

### Local development

```
Browser ──► Vite dev server :5173 ── /api/* proxy ──► FastAPI :8000 ──► Postgres (Docker)
```

The Vite proxy plays Vercel's role, so the app is same-origin in dev too. No
`X-Forwarded-For` is involved: every request reaches FastAPI from the Vite process.

## The prerendered landing page

`pnpm build` ends with `scripts/prerender.mjs`, which renders `/` to HTML with the app's own
routes and providers (`src/app/prerender.tsx`). `main.tsx` hydrates it. The headline then
paints with the CSS instead of after the main bundle.

**Two HTML files.** `dist/index.html` holds the landing page and is served for `/` only.
`dist/app.html` is the empty shell for every other route: with one file, `/dashboard` would
flash the landing page first. The fallback is set in three places (`vercel.json`, the nginx
image, `vite preview`); `src/app/prerender.test.tsx`, the e2e flow and the Docker smoke test
check it. The dev server doesn't prerender.

**What is left out of the HTML**, through `useHydrated()`:

- *The sign-in form.* Submitted before its JavaScript runs, the browser would send it as a
  GET with the password in the URL. A skeleton holds its place.
- *Today's date*, which the build can't know.
- *The saved theme's menu icon.* Hydration starts from the defaults and then re-renders. The
  colours are already right: the pre-paint script sets them before the first paint.

## Cold starts

Render's free plan stops the API after 15 minutes without traffic, and the next request starts
it again, which takes [about a minute](https://render.com/docs/free). The landing page doesn't
wait for the API, and the two requests it sends anyway (session check, `/auth/config`) begin
waking it while the visitor reads. No service pings the API to keep it up: that would spend the
monthly free hours to hide the problem.

**Requests** (`src/lib/api/wake.ts`, wrapped around `fetch` for the API client and the session).
Render doesn't document what a request gets during a start, so each case is handled:

| What comes back | What happens |
|---|---|
| Nothing yet (the request is held) | Wait for it. |
| The host's loading page (HTML), or a bare 503 | The API never saw the request: resend any request, every 3 s. |
| A bare 502 or 504 | The API may have run it (Vercel stops waiting after [120 s](https://vercel.com/docs/limits)): resend only GETs and sign-in, refresh and sign-out, which are harmless twice. |
| JSON, a file or an empty answer | That's the API, including its own 503s: never resent. |

Resending stops after 90 s with a 504 that TanStack Query doesn't retry.

**The wait is explained where someone is waiting** (`ServerWakingNotice`): the demo page, a
submitted sign-in or sign-up form, a bookmarked page loading, and the app after a long break.
Never to someone just reading the landing page. It shows after 4 s without an answer, or as soon
as the host answers instead. A server that answered in the last 15 minutes can't be asleep, so
a request that is merely slow (filling a demo) doesn't show it.

**The sign-in pages don't wait for the session check** longer than 1 s (`guards.ts`). Otherwise
"Try the demo" would seem to do nothing for a minute. Two rules keep that safe:

- Signing in, signing up and starting a demo wait for the check themselves, so its late answer
  can't overwrite the new user and nobody's session is replaced by a demo.
- If the check then finds a signed-in visitor, `SignedInRedirect` forwards them. On a slow
  connection they may see the form for a moment first.

## Domain enums

Python `StrEnum`s in `backend/app/models/enums.py` are the single source of truth. They're
stored as `VARCHAR(20)` + `CHECK` constraints; changing them needs a hand-written migration.

| Enum | Column(s) | Values |
|---|---|---|
| `ApplicationStatus` | `applications.status`, `application_events.from_status` / `to_status` | `wishlist`, `applied`, `screening`, `interview`, `offer`, `rejected`, `withdrawn` |
| `WorkMode` | `applications.work_mode` (nullable) | `remote`, `hybrid`, `onsite` |
| `EventType` | `application_events.type` | `status_change`, `note` |
| `CalendarEventKind` | `calendar_events.kind` | `interview`, `assessment`, `deadline`, `other` |
| `ThemePreference` | `users.theme` | `light`, `dark`, `system` (default) |

Not enums (validated free text):
- `applications.source`: 1–50 chars, e.g. "LinkedIn"; list filters match it case-insensitively.
- `users.accent`, `tags.color`: palette colour **names** matching `^[a-z][a-z-]{0,19}$`
  (defaults `vermilion` / `ink`). The allowed names get pinned to the design tokens in Phase 4.

## Backend layering

`router → service → model`: routers handle HTTP concerns, services hold business logic
and own the SQLAlchemy session work, models are SQLAlchemy 2.0 mapped classes.
There's no repository layer: SQLAlchemy already abstracts the database.

## Authentication

Short-lived JWT access token (memory) + rotating opaque refresh token (httpOnly cookie scoped to
`/api/v1/auth`). Full rationale: [ADR 0002](./adr/0002-authentication.md).

```
login/register ──► { access_token, user }  +  Set-Cookie: jobtrack_refresh (httpOnly)
API call       ──► Authorization: Bearer <access_token>
401 / reload   ──► POST /auth/refresh (cookie) ──► new access token + rotated cookie (same family)
```

Re-presenting a rotated token after a 10 s grace window revokes that login's token family only.

**Email verification and password reset** (Phase 12; decisions in ADR 0002) use single-use
tokens sent in a link's `#fragment` and spent only by POST:

```
sign-up ──► verification email ──► /verify-email#token=… ──► POST /auth/verify-email (on load)
"Forgot your password?" ──► POST /auth/password-reset {email} ──► 202 for any address
   └─► reset email (known address only) ──► /reset-password#token=…
       ──► POST /auth/password-reset/confirm {token, password}  (only on submit)
       ──► every refresh token revoked; every tab signed out; sign in with the new password
```

Verification never blocks the app (a banner asks until it's done). `EMAIL_DELIVERY=disabled`
(the deployed demo) sends nothing, and `GET /auth/config` tells the UI to hide what needs email.

## Applications page (frontend)

- **Server state**: TanStack Query, keys in `features/applications/api.ts`. The board
  (`GET /applications/board`) and the paged table (`GET /applications?…`) are separate
  queries; every mutation invalidates the views that could show the change.
- **Board moves** are optimistic with midpoint positions; see
  [ADR 0003](./adr/0003-kanban-drag-and-drop.md).
- **URL as state**: `/applications?view=table&q=…&status=…&sort=…&page=…` is parsed per
  param with Zod, so a hand-edited or stale URL degrades to defaults instead of erroring.
- **Detail page** (`/applications/:id`): application, timeline (`/events`) and contacts are
  three queries, so each section loads and fails independently.

## Resume versions, reminders and the calendar

**Resume versions** record what was sent. A version is *in use* once an application links
to it or a match result was made with it. In use: the text is frozen (edit the label, or
duplicate it as a new version) and it can't be deleted, only archived. Archived versions
are hidden from the application form's picker and can't be the default, but applications
that used one keep showing it, marked "(archived)". One default per user. The
`match_results` foreign key is `NO ACTION`, so the database refuses to delete a resume that
has match history (`RESTRICT` would also block deleting an account, since it's checked
mid-cascade).

**Importing a resume file** (`frontend/src/features/resumes/import/`). "Add a resume
version" can fill its text from a PDF or a Word (.docx) file. The file is read in the
browser and never uploaded: the text fills the form, the user reviews it, and only what
they save is stored, exactly as if they had pasted it. The file name only suggests the
version's name.

- *Parsers:* pdf.js (Apache-2.0, Mozilla) for PDF and mammoth (BSD-2-Clause) for .docx,
  each loaded only when such a file is picked (pdf.js 444 kB plus its 1.27 MB worker;
  mammoth 308 kB; the main bundle is unchanged). The pdf.js worker is one of our own
  assets, so it loads same-origin under cross-origin isolation.
- *Type:* from the file's first bytes (`%PDF-`, or `PK` for the .docx zip), checked
  against the extension. Contents that contradict the name are refused with their own
  message.
- *Refused, each with its own message:* over 5 MB (before reading); not PDF or Word;
  contents that don't match the name; an old .doc or a password-protected .docx (both are
  OLE containers, so they look the same); a password-protected PDF; a PDF with no text (a
  scan: no OCR); more than 50,000 characters (pdf.js stops at the first page past it;
  mammoth can't stop early, so its text is checked after); a damaged file.
- *PDF lines* are rebuilt from pdf.js's positioned text runs (`pdf-lines.ts`): a run that
  ends a line (`hasEOL`) or sits on another baseline starts a new line, a horizontal gap
  becomes a space, a large vertical gap a blank line, and pages are separated by one.
  Joining the runs would give one line per page, which the match's chunker and evidence
  pairs can't use.
- *Clean-up* (`clean-text.ts`), then the same normalisation as pasted text: bullet glyphs
  at the start of a line (including the private-use bullets Word exports to PDF) become
  "- ", words hyphenated at a line end are rejoined when the next line carries on in lower
  case, runs of spaces collapse, and invisible characters go.
- *Security:* CVE-2024-4367 (script through a crafted PDF font) came from pdf.js compiling
  glyphs with `eval`. The fix (4.2.67) removed that code, and pdf.js v6 has no `eval` or
  `new Function`, so its `isEvalSupported` switch is gone; `no-eval.test.ts` fails if an
  upgrade brings dynamic code back. Mammoth's browser build refuses linked files outright,
  so CVE-2025-11849 (local files read through a linked image) can't apply.
- *Limits:* text in columns or tables may come out in the wrong order (the form says so,
  and the text is reviewed before saving). Formatting isn't kept, as with pasted text.
- *Checked* in the production build (`vite preview`, cross-origin isolated): a PDF and a
  .docx imported through the real panel, the worker loaded from our origin, no blocked
  request or console error; filled in 228 ms (PDF, including the first download of pdf.js
  and its worker over localhost) and 123 ms (.docx).

**Reminders** are in-app only (no email or push). Each is either *all-day* (`due_on`, a
date) or *timed* (`due_at`, an instant), never both. An all-day reminder is due on its date
in whatever zone the user is in, and overdue from the next local day; a timed one is
overdue once its moment has passed. Deleting an application deletes its reminders and
calendar events (the confirmation says how many).

**Calendar** (`GET /calendar?from&to`): one list of typed items.

- `event`: interviews, assessments, deadlines (offer replies, documents: not apply-by)
  and other events. Always timed. Included when they *overlap* the half-open range
  `[from, to)`: they start before `to` and either end after `from` or start at or after it.
  So overnight and multi-day events show on each day they touch, and one ending at exactly
  00:00 doesn't spill into the next day.
- `apply_by`: `deadline_on` of wishlist applications (the same rule as "Coming up").
- `reminder`: open reminders (`include_done=true` adds done ones). All-day ones carry
  `date`, timed ones `starts_at`.

`from` and `to` carry the client's UTC offsets (a Chicago month in March 2027 is
`2027-03-01T00:00:00-06:00` to `2027-04-01T00:00:00-05:00`). Date-only items are matched to
the calendar days those offsets name, so they never go through UTC. The range can be at
most 366 days. The month grid starts weeks on Monday, like the dashboard's ISO weeks.

## Dashboard metrics

Endpoints: `GET /api/v1/analytics/summary|funnel|sources|timeseries?from&to` and
`GET /api/v1/analytics/moves?limit`
(`app/services/analytics.py`). The dashboard reads them plus the board.

**Cohort.** Every range-scoped figure is computed over one cohort: the user's applications
whose `applied_on` falls in `[from, to]` (inclusive; either end may be open). With no range,
every application that has an `applied_on`. The range picker (30 days, 90 days, all time)
computes `from`/`to` from the **browser's** calendar day, so it never depends on the
server's UTC date.

**Stages reached.** Applied < Screening < Interview < Offer. An application's furthest
stage comes from its timeline (`status_change` events) plus its current status, not the
current status alone, so a role rejected after an interview still counts as interviewed.
Reaching a stage counts every stage before it (a move from Applied straight to Interview
counts as Screening too). Rejected and Withdrawn are outcomes, not stages.

- A role moved from the wishlist straight to Withdrawn gets an `applied_on` (leaving the
  wishlist fills it in) but never reached Applied, so it is left out of every count.
- **Trade-off:** a mistaken move to a later stage that is moved back still counts as
  reached. The history can't tell a mistake from a real step.

**Stat strip** (`summary`):

| Figure | Definition |
| --- | --- |
| Applied | Cohort applications that reached Applied or later |
| Active | Cohort applications now in Applied, Screening, Interview or Offer |
| Interview rate | Reached Interview or later ÷ Applied, shown with its counts ("6 of 35") |
| Offers | Reached Offer; offer rate = Offers ÷ Applied |
| Wishlist | Applications on the wishlist now. **Ignores the range** (they have no `applied_on`) |

**Status breakdown** (`summary.by_status`): the cohort applications that reached Applied,
counted by their **current** status. Every status is present (zeros included), and the counts
sum to Applied. The dashboard shows the Rejected and Withdrawn totals from it. It says where
applications are now, not after which stage they left: exits by stage are on the README's
later list.

**Rates** are fractions in [0, 1], or `null` when the denominator is 0; the UI shows "—"
(read out as "Not enough data"), never 0%.

**Funnel** (`funnel`): for each stage, how many cohort applications reached it or a later
one, and `rate_from_previous` (count ÷ the previous stage's count; `null` for Applied or when
the previous stage is 0). The first bar is the same cohort as the Applied figure.

**Latest moves** (`moves`): the user's most recent status changes across all applications,
newest first (`limit`, 5 by default, 1 to 20). Only real moves: the event logged when an
application is created has no `from_status` and is left out. Not range-scoped (it's "what
happened lately", not a cohort figure). Deleting an application deletes its events, so its
moves leave the list too.

**Sources** (`sources`): cohort applications that reached Applied, grouped by source
case-insensitively (`source` is free text, not an enum) and labelled with the most common
spelling; no source is `null` ("Not set"). Each row: applied, interviewed, interview rate.
Rates from fewer than 5 applications are shown italic with an asterisk and a footnote.

**Over time** (`timeseries`): cohort applications that reached Applied, counted by
`applied_on` into ISO weeks (Monday start), or calendar months when the range spans more
than 26 weeks (182 days). Buckets are zero-filled across the whole range; an open end is
taken from the data. The bucket holding today is drawn lighter and labelled "so far".

**Coming up** (computed in the browser, `features/dashboard/coming-up.ts`, from the board,
the open reminders and the calendar feed; not an analytics endpoint). All against the
browser's calendar day and clock ("today", "now"), never the server's UTC date.

- *Window:* today through today + 13 days ("Next 14 days").
- *Apply-by dates:* `deadline_on` of roles **on the wishlist only**. Once applied, the
  date needs no action. Missed when the date is before today.
- *Follow-up reminders* (open only): an all-day one is due on its date and overdue from
  the next local day; a timed one is overdue once its time has passed (so earlier today
  counts). Done reminders never show.
- *Events:* kinds `interview`, `assessment` and `deadline` (not `other`) that overlap the
  window and haven't ended (`ends_at`, or `starts_at` if there's no end). One that has
  started but not ended (a take-home window) is listed today. Events are never overdue.
- *Overdue:* missed apply-by dates and overdue reminders, oldest first. Those from the last
  30 days are listed; older ones are summarised as "+N older".
- *Order within a day:* all-day items first, then by time, then by title. Each group shows
  five, then "And N more".

**Motion and accessibility.** Counters (NumberFlow) animate on first load and range
changes only, never on background refetches, and not at all under reduced motion. Every
chart has a caption summary and a visually hidden data table.

## Match scoring

How a resume is scored against a job description (JD). The decision and its trade-offs are
in [ADR 0004](./adr/0004-resume-matching-local-embeddings.md). Code: `app/services/match/`.

**Formula** (`scoring.py`):

    score = 100 × (0.6 × skill coverage + 0.4 × semantic)    if the JD names taxonomy skills
    score = 100 × semantic                                    if it names none

The score is rounded to a whole number. It estimates overlap. It doesn't predict how an
employer or an ATS would rank the resume.

- *Skill coverage* (`skills.py`): requirements met / requirements found, with preferred
  ones counting half. Skills come from the curated taxonomy (`skills.json`). A list of
  alternatives on one line ("FastAPI, Django or Flask", "Power BI or Tableau", "React/Vue",
  "Express, NestJS or similar") is one requirement that any option meets. Lists joined
  only by commas or "and" are separate requirements. Required, preferred and ignored parts
  of the JD come from its headings and markers (`sections.py`).
- *Raw similarity* (`semantic.py`): both texts are chunked under the model's token limit.
  Each JD chunk takes its most similar resume chunk (cosine, "max-sim"). The raw value is
  the weighted mean of those maxima, with preferred lines at half weight.
- *Semantic*: the raw similarity, calibrated per model (below), from 0 to 1.

**Calibration.** On bge models, raw cosines bunch in a narrow band: 0.59 to 0.75 on our
pairs, whether the texts are unrelated or a perfect fit. So they're mapped linearly onto
0 to 1 and clipped. The two anchors are the raw values where a least-squares line of
*grade / 3* on raw similarity crosses 0 and 1.

- *Labelled set* (`backend/scripts/calibration_data/`): 6 invented resumes × 6 invented JDs
  (backend, frontend, full-stack, data analyst, content marketing, ward nurse), 36 pairs.
  Each pair was graded from the texts alone, before anything was measured:
  0 = a different profession, 1 = a related field but a different role, 2 = an
  overlapping role, 3 = the role. There are 20, 7, 3 and 6 pairs at each grade. The
  nursing pair names no taxonomy skills, so it exercises the semantic-only path.
- *Measured with* `uv run python -m scripts.calibrate_match`. For the browser model it runs
  the exact q8 file the browser downloads, under native ONNX Runtime, with the same
  tokenizer and [CLS] pooling. It also measures fastembed's build (`MATCH_EMBEDDINGS=server`).
  The results are committed (`raw_similarities.json`). `tests/test_match_scoring.py`
  checks that the constants in `scoring.py` are the fit of that file, and `model`-marked
  tests check that the file is still current.
- *Constants* (calibration version 1):

  | Model | Raw → 0 | Raw → 1 |
  |---|---|---|
  | `Xenova/bge-small-en-v1.5@ea104dac…` (browser, q8) | 0.6119 | 0.7480 |
  | `BAAI/bge-small-en-v1.5` (fastembed) | 0.6118 | 0.7505 |

  The two builds differ by at most 0.0061 in raw similarity on these pairs (a test keeps
  it under 0.01).

**Validation** on the labelled pairs (browser model, calibration 1, taxonomy 2):

| Grade | Pairs | Mean score | Range |
|---|---|---|---|
| 3: the role | 6 | 90 | 78–99 |
| 2: overlapping role | 3 | 49 | 43–53 |
| 1: related field | 7 | 24 | 11–42 |
| 0: different profession | 20 | 4 | 0–13 |

*Concordance* is 0.996 (0.984 with taxonomy 1): of all pairs of pairs with different grades, the share where the
higher grade scores higher. The tests keep these as regression guards: mean score rises
with every grade, concordance ≥ 0.95, every grade-3 pair ≥ 60 and every grade-0 pair ≤ 20.

*Bands in the UI* (`frontend/src/features/match/score-band.ts`): **Strong overlap** from
65 (every grade-3 pair scored at least 78), **Partial overlap** from 35 (grade 2 scored
43–53), **Little overlap** below 35. One grade-1 pair (junior full-stack resume, backend
JD) scores 42, so a related-field match can make "Partial". Change the bands with the
labelled results, not by feel.

*Limits:* 36 pairs written by one person is a sanity check, not a statistically validated
scale. The thresholds were set after the first measurement, so they catch regressions;
they don't prove accuracy.

*Taxonomy 2* added implications from tools to the practice they belong to: Celery,
RabbitMQ, Kafka and SQS imply "Message queues"; pytest, Jest, Vitest, Mocha, JUnit,
Cypress, Playwright and Selenium imply "Test automation"; Celery and pytest imply Python.
Rules are only added when they are true in general and point from specific to general
(a test keeps implications one-directional), never to lift one labelled pair. Against
taxonomy 1, ten pairs' scores moved (by −1 to +11; the backend grade-3 pair went from
67 to 78) and none changed band, on either model.

**Versions.** Every result stores `model_name`, `scoring_version` (the formula, weights,
skill-requirement rules, chunking and section weights), `calibration_version` (per model)
and `taxonomy_version`. Two results are comparable only when all four match. Older
results aren't re-scored: the API marks them `is_current: false`, and the UI offers a
re-run.

### Match API

Code: `app/services/match/service.py`. `MATCH_EMBEDDINGS` picks where the vectors are
computed. `GET /match/config` tells the page which mode is active.

**Client mode** (production). The page is cross-origin isolated, so the embedding worker
runs ONNX Runtime on up to 4 threads (ADR 0004, Revision 2).

1. `POST /match/prepare {resume_id, jd_text}` checks the request: the resume must be the
   user's own and not archived, the JD at most 20,000 characters, and the rate limit not
   reached. It chunks both texts with the browser model's tokenizer and returns the
   chunks, the model spec and a **digest**: the sha256 of the model name, the chunking
   version and the chunks.
2. The browser looks the chunks up in its vector cache (per user, model and revision;
   cleared on sign-out; ADR 0004 Revision 2) and embeds only the rest, in a Web Worker.
3. `POST /match {resume_id, jd_text, application_id?, embeddings: {digest, jd, resume}}`:
   - *Vectors* are base64 of little-endian float32 values, row-major, one row per chunk.
     That's about 4× smaller than JSON numbers; the largest allowed request carries
     about 1.8 MB of vectors.
   - *Digest:* the server re-chunks the texts. A different digest means the texts or the
     model changed since step 1, and the answer is 409 ("prepare again").
   - *Vector checks:* the count, 384 dimensions, finite values and unit length (±0.001).
     A failed check is a 422 on `embeddings`.
   - *Cache:* client vectors never enter the shared resume-embedding cache.

**Server mode** (dev, self-hosting): `POST /match` without `embeddings`. The server
embeds with fastembed, one match per process at a time. A request that can't start
within 10 s gets a 503 with `Retry-After: 15`. **Off:** `prepare` and `POST /match`
answer 503.

**Limits:** at most 300 JD chunks and 600 resume chunks. Chunks are lines; the worst case
we measured, a 50,000-character resume against a 20,000-character JD, has 134 JD chunks and
336 resume chunks. `prepare` and `POST /match` each allow 30 requests per user per hour
(`RATE_LIMIT_MATCH_*`).

**Freezing the resume text.** A resume's text is frozen once a match uses it. Saving a
match re-reads the text `FOR SHARE`; if it no longer equals the scored text, the answer
is 409. A text edit takes `FOR UPDATE` on the resume before checking for uses. Either
order of the two transactions ends with one of them refused, never a match pointing at
text it didn't score.

**Stored result:** the score and its parts, the requirements (`{skills, label, required}`),
the suggested keywords, the top 5 evidence pairs (JD line, best resume line, raw
cosine), `sections_detected` and the versions. `GET /match` lists results newest first
without the JD text, showing an excerpt (the JD's first line, at most 120 characters)
instead.

## Data export

`GET /api/v1/export?format=json|csv` (Settings → Your data) downloads everything the user
has entered. `format` is required; anything else is a 422. Code:
`app/services/export.py`, shapes in `app/schemas/export.py`.

**What's in it:** the profile (email, name, theme, accent), applications with their tag
names, contacts and timeline (status changes and notes), tags, resume versions with their
full text, reminders and calendar events. Every query filters by the user, contacts and
the timeline through their application. **Not in it:** match results (derived from a
resume and an advert; deleted from Settings), refresh tokens and the password hash, and the
kanban `position` (an ordering detail).

**JSON** is one document: `format_version` (1; bumped when a field is renamed or removed,
not when one is added), `exported_at`, `user`, then one list per table, with contacts and
the timeline nested under each application. Instants are UTC with a `Z`; date-only values
(`applied_on`, `due_on`, ...) stay `YYYY-MM-DD`.

**CSV** is a zip with one file per table (`applications`, `contacts`, `timeline`, `tags`,
`resume_versions`, `reminders`, `calendar_events`), linked by ids; an application's tags
are one cell joined with `; `. Each file is UTF-8 with a BOM so Excel reads accents and
typographic quotes, and has a header row even when empty. Text cells starting with
`= + - @`, a tab or a carriage return get a leading `'` so a spreadsheet won't run them as a
formula (OWASP's CSV injection advice); the JSON keeps the text exactly as stored.

Responses are `Content-Disposition: attachment` (`jobtrack-export-YYYY-MM-DD.json|zip`) and
`Cache-Control: no-store`. The browser fetches them with `api.download` (the bearer token
can't ride on a plain link) and saves the Blob with `saveFile` (`src/lib/save-file.ts`).

## Health checks

- `GET /api/v1/health`: liveness, process only (used by Docker healthchecks).
- `GET /api/v1/health/ready`: readiness, runs `SELECT 1` (503 if the DB is unreachable).

## Testing

Each layer tests what the one below it can't. Most behaviour is pinned by the fast layers;
the slow ones exist for what only a real browser or a real container shows.

| Layer | Runs | Proves | Can't prove |
|---|---|---|---|
| Backend (pytest, `backend/tests/`) | real Postgres (`jobtrack_test`), one rolled-back transaction per test; migrations up, down and up once per run | services, API contracts, ownership (404 not 403), races on real connections, scoring and calibration constants | anything in the browser |
| Frontend (Vitest + RTL, jsdom) | the real routes, guards and query client; MSW stands in for the API with fakes that follow its rules (`src/test/fake-applications.ts`) | components, pages, forms, the data layer, keyboard paths, token contrast | layout (no geometry: drags, collisions), Web Workers, real headers |
| End to end (Playwright, `frontend/e2e/`) | Chromium against `vite build` + `vite preview` (COOP/COEP) and the real API on a fresh `jobtrack_e2e`, sending real email to Mailpit | real pointer and keyboard drags; a session restored from the httpOnly cookie; the match in a cross-origin isolated page: model from our origin, worker, saved score; verification and reset links opened from real emails; the landing page readable without JavaScript and hydrated without a mismatch | touch, other browsers, phone performance, delivery by a real provider |
| Images (`.github/scripts/docker-smoke.sh`) | the built backend and nginx images | the backend migrates and connects; nginx sends COOP/COEP, serves the prerendered page on `/` only, falls back to `app.html`, serves the model and 404s missing model files | the hosted platforms (Vercel, Render, Neon) |

**End-to-end set-up.** `playwright.config.ts` starts two servers. The API is
`backend/scripts/e2e_server.py`: it drops and recreates `jobtrack_e2e` (it refuses any
database not named `*_e2e`, and `ENVIRONMENT=production`), runs `alembic upgrade head`, and
serves on 8001 with the auth rate limit and the sign-up DNS check off (retries would trip
the one; the tests mustn't depend on real DNS; both have backend tests), and email sent
over SMTP to Mailpit (`docker compose up -d mailpit`; a service container in CI) with links
to the preview server. It is never reused,
so every run starts from an empty database. The app is the production build on 4173,
proxying `/api` to it. Test data goes through the API in the browser context
(`e2e/support/api.ts`), so the refresh cookie lands in the browser as it would for a user.
Every test fails on an uncaught page error (`e2e/support/fixtures.ts`).

**What the flows assert, and why that way.**

- Pipeline: the pointer drag uses several `mouse.move` steps past the 5 px activation
  distance and checks the card's slot is in the target column *before* the drop; the
  request body names the new status; the board and the timeline are checked after a reload.
- Match: a labelled "the role" pair from `backend/scripts/calibration_data/` (scored 78-99
  in validation), so the assertion is the band and a 65-100 range, never an exact score.
  Every request the context makes, the worker's included, must be same-origin, and the
  console must stay free of errors (COEP blocks are logged there).
- Email: one combined flow reads real messages through Mailpit's API
  (`e2e/support/mailpit.ts`, by exact recipient and subject; the inbox is cleared first):
  verify, then reset; the old password fails, each link works once (reopened in a fresh tab,
  as from an email client: a fragment-only change doesn't reload the page), sessions from
  before the reset end, and an unknown address gets the same response and no email.

**Timeouts.** Vitest allows 30 s per test: the first test in a file that mounts the app
compiles the lazy route chunks (up to ~6 s, ~40% more with coverage). Playwright allows 60
s per test (the match flow 180 s: a CI runner downloads and runs the model); expectations
keep their 5 s default, so a broken step still fails fast.

**Coverage floors** sit just under the measured figures (frontend thresholds in
`vite.config.ts`; backend `--cov-fail-under` in CI only, so partial local runs pass).
Raise them when coverage grows; never lower them to land a change without saying why.

See [`adr/`](./adr) for recorded decisions.
