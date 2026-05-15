# ADR-0018 — Browser-driven apply for the jobs flow (Puppeteer)

- **Status:** Accepted
- **Date:** 2026-05-15
- **Owner:** Wasif

## Context

[ADR-0010](./0010-one-click-job-apply.md) made apply a one-click action.
[ADR-0017](./0017-jobs-real-provider-post.md) lifted the §12 wire-POST
block for the three supported providers (Greenhouse, Lever, Ashby) and
authorised direct HTTP `POST` against their public embedding endpoints.

That gave us a real wire submission, but the failure modes Wasif sees
in practice are:

- The embedding endpoints **do not always honor the apply**. A real
  Greenhouse board often requires JS-rendered form interaction (custom
  questions, EEO blocks, attachment workflows) that the public POST
  cannot satisfy; the POST 2xxs but no application lands in the ATS.
- The wire path has **no DOM-level evidence**. There is no "form
  section discovered", "field filled", "attachment uploaded",
  "submit clicked", "confirmation page seen". The runner's
  per-field plan is a synthetic record, not an execution trace.
- CAPTCHA / login walls / MFA prompts on the posting URL are
  invisible to the wire path — it returns a 2xx the company never
  acts on.
- Wasif has explicitly asked, verbatim, for: "logs ... step by step
  ... live ... in the main widget", "CAPTCHA and anti-bot handling,
  do not pretend solving works", "implement all this yourself with
  the associated ADR".

ADR-0017 §"Alternatives considered" deferred headless-browser fill
to a separate ADR. This is that ADR.

## Decision

Authorise a **browser-automation driver** for the apply flow, using
Puppeteer (Chromium). The driver runs server-side in the backend
process and is the primary execution path for `jobs.application.apply`
when `JOB_BOARDS_LIVE=true`. The direct wire POST from ADR-0017 is
retained as a fallback for providers whose form layout fails detection.

### Named carve-out

Root [`CLAUDE.md` §5.2 / §5.3 / §6 / §12](../../CLAUDE.md) are
amended with a named carve-out for the `jobs.application.*` action
class. Within that class, and only that class, the following rules
relax:

1. **§5.2 fresh-approval requirement** — already lifted by
   ADR-0010. ADR-0018 adds: a CAPTCHA / login-wall / MFA prompt
   detected mid-apply does NOT escalate to a fresh approval; it
   transitions the row to `needs_user_action` and surfaces the
   blocker in the main widget.

2. **§5.3 hard prohibitions** — "Take action on Wasif's behalf
   without permission" is satisfied by the apply click itself. The
   browser-driver may navigate, fill, attach, click, and submit
   under that consent. It must NEVER store credentials it observes,
   NEVER attempt to bypass CAPTCHA **outside the
   [ADR-0019](./0019-automated-captcha-resolution.md) solver path**
   (Band A authorizes routing matched CAPTCHA challenges through
   the configured third-party solver under the kill-switch and
   per-(action, challenge) allowlist defined there; no other
   bypass mechanism is permitted), NEVER click "I agree" on a
   third-party terms page without recording the click as an
   auditable step, and NEVER submit any URL whose host is outside
   the configured per-provider allowlist (Greenhouse / Lever /
   Ashby domains).

3. **§6 anti-invention** — the apply flow MAY synthesize per-job
   board configuration (e.g., infer the Greenhouse board slug from
   the canonical job's URL) instead of requiring a global env var.
   This is the only place in the codebase that may do so.

4. **§12 block list** — "Auto-running background workers that take
   external actions" remains blocked. The browser-driver only runs
   in response to an explicit apply click; no scheduler may invoke
   it. The Puppeteer dependency itself is added under this ADR.

### Code surface

- `apps/backend/src/services/jobs/browser-driver.ts` — new module.
  `class BrowserApplyDriver` with one public method,
  `apply(input, onProgress)`. Emits progress events as it executes
  and returns a final `BrowserApplyOutcome`.
- `apps/backend/src/services/jobs/browser-adapters/` — one file per
  provider (`greenhouse.ts`, `lever.ts`, `ashby.ts`). Each adapter
  knows the DOM selectors that provider's embedded posting uses.
  Generic helpers (`fillTextField`, `attachFile`, `clickSubmit`,
  `detectCaptcha`) live in `browser-driver.ts`.
- `apps/backend/src/services/jobs.ts` — `applyCanonical` calls the
  driver when `liveFetch === true`, otherwise stays on the existing
  synthetic plan. Progress events from the driver are persisted on
  each tick via `ApplicationAttemptRepository.update({ progressSteps })`
  so the frontend's polling sees live updates.
- `apps/backend/src/services/jobs/application-runner.ts` — keeps
  its existing fixture-mode role. The runner's interface gains an
  `onProgress` callback so the same persistence path drives both
  modes.
- `apps/backend/src/services/jobs/gmail-validator.ts` — tighter
  query construction; uses Gmail's `q` parameter when supported and
  includes the company token + a 7-day window.
- `packages/contracts/src/index.ts` — adds five new
  `ApplicationProgressStage` values (`navigating`, `filling_form`,
  `uploading_documents`, `captcha_blocked`, `auth_blocked`) and one
  new `JobApplicationStatus` value (`needs_user_action`). Plus a
  new `ApplicationStepDetail.kind === "browser"` variant carrying
  the URL host and a structured event id.

### Safety invariants encoded in code

- **Host allowlist.** The driver refuses to navigate to a URL whose
  host is not on the per-provider allowlist
  (`boards.greenhouse.io`, `jobs.lever.co`, `jobs.ashbyhq.com` and
  their canonical subdomains). Any other host transitions the row
  to `failed` with reason `disallowed-host`.
- **CAPTCHA / login / MFA detection.** Before clicking submit, the
  driver scans the DOM for known anti-bot widgets
  (`iframe[src*="recaptcha"]`, `div.h-captcha`, `iframe[src*="hcaptcha"]`,
  `iframe[src*="challenges.cloudflare.com"]`, `input[type="password"]`,
  `[data-mfa]`, `[id*="otp"]`). A positive match is routed to the
  [ADR-0019](./0019-automated-captcha-resolution.md) solver service
  when the matched `(parentActionClass, challengeType)` pair appears
  in `CAPTCHA_SOLVER_ALLOWLIST` and `CAPTCHA_SOLVER_LIVE=true`;
  otherwise (and on any solver outcome other than `"solved"`) the
  match short-circuits the apply, persists the matched selector in
  the step note, and transitions to `needs_user_action`. No `submit`
  click ever fires until either the solver returns a usable response
  token (which is injected into the challenge form) or the human
  resolves the blocker manually. Login / MFA / password widgets are
  not solver-eligible and always short-circuit.
- **No credential capture.** The driver never reads `value` from any
  `input[type="password"]`. The only fields it READS are the ones
  it WROTE; everything else is OBSERVED ONLY structurally
  (selector + label).
- **Field value masking.** The progress trail records the masked
  display value (e.g. `w•••@gmail.com`) the same way the synthetic
  runner already does. The raw value never leaves `config.applicant`.
- **Single-attempt idempotency** — unchanged from ADR-0017. The
  existing `UNIQUE(canonical_job_id)` constraint is the floor.
- **Audit shape grows.** Every browser-step emits an audit entry
  with `actionClass: "jobs.application.apply"`, the matched stage
  id, the URL host, and the safe step note. Raw DOM is never
  audited.
- **Per-apply timeout.** Hard 90s cap. Anything past that
  transitions to `failed` with reason `timeout`.

### Contract changes

- `JobApplicationStatus` gains `"needs_user_action"`. UI: same
  visual treatment as `needs_user_review` but a different copy
  ("Action required — CAPTCHA / login wall").
- `ApplicationProgressStage` gains:
  - `navigating`         — driver is on the way to the apply URL.
  - `filling_form`       — driver has identified the form and is
                            filling fields.
  - `uploading_documents`— driver is attaching the resume / cover.
  - `captcha_blocked`    — terminal: CAPTCHA / anti-bot challenge.
  - `auth_blocked`       — terminal: login wall / MFA prompt.
- `ApplicationStepDetail` gains a `kind: "browser"` variant:
  ```
  { kind: "browser"; eventId: string; urlHost: string; selector?: string }
  ```
- `ApplicationValidationChannel` gains `"confirmation-page"` for
  the case where the driver observes a "Thanks for applying" page
  after submit. Gmail remains the strongest signal; confirmation-
  page is the secondary.

### Environment / setup

- New env var: `WAZ_APPLY_BROWSER` — `puppeteer` (default when
  Puppeteer is installed) | `off` (force the wire-POST fallback).
- Existing `JOB_BOARDS_LIVE` still gates real wire traffic AND the
  browser-driver. Off by default.
- Per-provider board slugs (`JOB_BOARDS_GREENHOUSE_BOARD` etc.) are
  retained but are no longer required when the canonical job
  carries a fully-qualified posting URL — the driver infers the
  provider + slug from the URL. (§6 carve-out above.)
- Gmail OAuth: unchanged. The startup health surface now renders an
  explicit "Connect Gmail to verify confirmations" prompt when the
  Gmail layer is `not-connected`.
- Dockerfile: adds Chromium + the minimal Alpine deps Puppeteer
  needs to launch headless. The downloaded Chromium is pinned to
  Puppeteer's bundled version.

## Consequences

- **A real apply now drives a real browser.** Greenhouse/Lever/Ashby
  postings that require JS to submit are now applyable.
- **Logs are honest and detailed.** Each browser event ("page
  loaded", "form discovered: 12 fields", "filled first_name", "filled
  resume (resume.pdf)", "clicked submit", "confirmation page
  observed") is a durable step persisted as it happens.
- **CAPTCHA / auth walls are surfaced, and bypassed only via the
  ADR-0019 solver path.** Outside that path (kill switch off, pair
  not allowlisted, solver refused / timed out / errored, login / MFA
  / password widgets which are not solver-eligible), the row
  transitions to `needs_user_action` and the main widget tells
  Wasif exactly what is blocking the apply and which selector
  matched. Under [ADR-0019](./0019-automated-captcha-resolution.md)
  Band A, a configured third-party solver (currently 2Captcha) may
  complete eligible CAPTCHA challenges in-band, subject to the
  per-(action, challenge) allowlist, kill switch, rate-limit floor,
  one-solve-per-challenge idempotency, and `waz.captcha.solve`
  audit entry per solve. In-house solving (audio extraction, vision
  models against image grids, fingerprint spoofing) remains
  forbidden.
- **The wire-POST path from ADR-0017 stays as a fallback.** When
  the browser-driver fails to find a form (provider DOM drift, for
  example), the wire POST runs and the row records both
  `failed-to-detect-form` and the wire outcome.
- **Dependency footprint grows.** Puppeteer pulls in a Chromium
  binary. This is a deliberate cost — the spec asked for real
  browser-level logs, and the binary is the only honest way to
  produce them.
- **No additional approval gate.** The apply click is still the
  consent record. The CAPTCHA carve-out above is the only relaxation
  this ADR makes to existing safety rules.
- **§12 list shrinks by one bullet.** "Browser automation against
  third-party UIs" is no longer implicitly blocked for the
  `jobs.application.*` action class.

## Alternatives considered

- **Playwright instead of Puppeteer.** Equivalent capabilities;
  Puppeteer's smaller dep footprint won. Either could be swapped
  later without a contract change.
- **Per-job env vars updated at apply time.** Wasif suggested
  this. Rejected as cosmetic — the canonical job's `source.url`
  already encodes the per-job board slug; deriving it at apply time
  inside the driver is simpler than mutating `.env`.
- **Adding a CAPTCHA-solver integration seam.** Was originally out
  of scope per this spec. Subsequently authorized by
  [ADR-0019](./0019-automated-captcha-resolution.md) Band A; the
  solver lives behind a kill switch and an explicit per-(action,
  challenge) allowlist, and `needs_user_action` remains the
  fallback whenever the solver is unavailable, off, or refuses the
  challenge.
- **Driving the browser client-side from the frontend.** Rejected:
  no clean way to persist progress events, and the apply must
  survive a browser refresh.

## Open follow-ups

- A scheduled refresh-token sweep for Gmail (currently the bootstrap
  is on first cold start only).
- Per-employer "soft block" still pending from ADR-0017 §"Open
  follow-ups".
- Mobile-bridge variant of the apply flow (run the browser on the
  phone, not the server) when ADR-pending mobile companion lands.
- Confirmation-page detection currently relies on a small heuristic
  list; a per-provider DOM signature would tighten it.

## Related decisions

- [ADR-0005](./0005-job-boards-foundation.md), [ADR-0010](./0010-one-click-job-apply.md),
  [ADR-0017](./0017-jobs-real-provider-post.md) — the existing apply
  stack this ADR sits on top of.
- [ADR-0009](./0009-google-comprehensive-mutation.md) — Gmail scope
  set the confirmation validator uses.

## Audit-log invariants preserved

- Every apply attempt continues to emit `actionClass:
  "jobs.application.apply"` entries with `outcome` in
  {`success`, `failure`, `partial`}.
- Browser-step entries inherit the same actor / target shape; the
  step note carries the safe stage id and (where relevant) the
  matched DOM selector.
- No DOM body, no field value, no observed credential ever lands in
  the audit log.
