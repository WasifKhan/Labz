# CAPTCHA solver integration — 2Captcha (Band A) — **DORMANT**

Originally authorized by
[ADR-0019](../adr/0019-automated-captcha-resolution.md) under
**Band A** (`jobs.application.*` only), then **suspended by
[ADR-0039](../adr/0039-captcha-solver-dormant.md) (2026-05-17).**
The solver code, audit schema, allowlist parsing, and rate-limit
floor remain in tree, but `apps/backend/src/config/captcha.ts`
forces `live = false` unconditionally. The only live CAPTCHA path
for `jobs.application.*` is the pause-and-handoff
`needs_user_action` short-circuit. Re-enabling the solver requires
a successor ADR **and** flipping the `live = false` line back to
the env-driven branch; an env-only change is no longer sufficient.

This spec extends the [integration template](./integration-template.md).

---

## 1. Purpose

Let the browser-driven apply flow ([ADR-0018](../adr/0018-jobs-browser-apply.md))
continue past CAPTCHA challenges that today dead-end at
`needs_user_action`. The solver service receives the matched
challenge from the Puppeteer driver, asks the configured third-party
provider (currently 2Captcha) for a response token, and hands the
token back to the driver to inject into the challenge form. The
apply then proceeds under the same authorization that the original
apply click already produced.

The integration is consumed only by the Task Execution agent inside
the `jobs.application.*` action class. Under Band A, no other agent
or surface may invoke it.

## 2. Authorization status

`Authorized` — by ADR-0019, **Band A only**.

Bands B (read-only surfaces hitting CAPTCHA) and C (all high-risk
surfaces) are **not** authorized. Widening to either requires a
successor ADR. In code, surfaces outside `jobs.application.*` MUST
not import the solver service; the service's public method rejects
parent-action classes outside the allowlist.

## 3. Declared scopes / provider capabilities

2Captcha's API uses an API key, not OAuth scopes. The capabilities
Waz enables on its 2Captcha account:

- **reCAPTCHA v2 solve.** Why: Greenhouse and Lever embedded
  postings present reCAPTCHA v2 on the apply form. If widened, no
  new surface is unlocked — solving is per-challenge.
- **hCaptcha solve.** Why: Ashby and some Lever postings present
  hCaptcha. If widened, no new surface is unlocked.
- **No "data center proxy" / "residential proxy" features
  enabled.** These let the solver pretend the request came from a
  particular geography. Waz does not need them and they would
  widen the impersonation footprint beyond the ADR.
- **No "audio recognition" / "image recognition" / API-V2 token
  recognition features enabled** — these are in-house solving
  surfaces that the ADR explicitly forbids; the integration
  consumes only the standard "human worker solves the challenge,
  returns a token" workflow.

Per-(action, challenge) eligibility is governed locally by
`CAPTCHA_SOLVER_ALLOWLIST`; even if the provider account supports a
challenge type, the local allowlist must enable the pair before a
solve can fire.

## 4. Data classes produced

Per [`../security/data-retention-and-privacy.md`](../security/data-retention-and-privacy.md).

- **Audit-log entries (Derived).** One per solve attempt. Fields
  per ADR-0019 §"Audit schema":
  - `actionClass` (`"waz.captcha.solve"`)
  - `parentActionClass`
  - `parentActionId`
  - `provider`
  - `challengeType`
  - `surfaceHost`
  - `responseTokenLength` (integer)
  - `latencyMs`
  - `outcome`
  - `errorClass` (when outcome ≠ "solved")

  Retention: follows the existing audit-log policy in
  [`../security/audit-logging.md`](../security/audit-logging.md);
  no carve-out.

- **In-process idempotency cache (Operational).** Keyed by
  `(parentActionId, challengeInstanceId)`. Holds a small marker
  ("solved" / "refused") for the lifetime of the parent action
  attempt. Never persisted to disk. Never crosses requests.

Not produced — explicitly excluded:

- Challenge image bytes, audio bytes, sitekey, page DOM, page URL
  parameters, observed cookies, observed form values, response
  token, page screenshots. None of these touch durable storage.
  The provider receives the sitekey + page URL it needs to solve
  the challenge and nothing else.

## 5. Actions supported

The integration exposes exactly one action class:

- **`waz.captcha.solve`** — request a third-party solve of a
  detected CAPTCHA challenge.
  - Risk class: **medium**. Per ADR-0019 §"Code surface",
    the solver itself does not require a fresh approval because
    the parent action's consent record covers it. This mirrors the
    ADR-0018 browser-driver sub-step construction.
  - Reversibility: **irreversible**. The solve is a third-party
    state change (a token has been issued against Wasif's solver
    account); the apply step that consumes the token may itself be
    irreversible.
  - Approval policy: consent inherited from parent action. The
    parent action class must be on the per-(action, challenge)
    allowlist; the solver service rejects any parent class outside
    the allowlist with `outcome: "refused"`, `errorClass:
    "not-allowlisted"`.
  - Required scopes: a non-empty `CAPTCHA_SOLVER_API_KEY` in the
    environment and `CAPTCHA_SOLVER_LIVE=true`. With either
    missing, the action is unreachable.

## 6. Audit obligations

On **read**: not applicable — the integration is not a read
surface.

On **write** (solve invocation): per ADR-0019 §"Audit schema". The
audit entry is written before the response token is returned to the
caller; a successful solve whose audit-write fails is treated as a
failed solve and the parent action falls back to `needs_user_action`.

The audit log is the only durable trace of solver activity. Memory
layers (`docs/memory/memory-architecture.md`) do not gain a solver
record. The 2Captcha provider's dashboard is the third-party trace
and lives outside Waz's audit boundary.

## 7. Revocation behavior

To revoke at the third-party side: rotate or delete the 2Captcha
API key on the 2captcha.com dashboard.

To revoke locally (immediate, no third-party round-trip):

1. Set `CAPTCHA_SOLVER_LIVE=false` in `.env`.
2. Restart the backend container.

With the kill switch off, the solver code path is unreachable —
detected CAPTCHAs short-circuit to `needs_user_action` exactly as
they did pre-ADR-0019.

Active workflows: an in-flight apply attempt that has already
received a response token completes that submit (the token has been
issued and there's no useful audit story for "we paid for a solve
and then refused to use it"). An attempt that has not yet invoked
the solver picks up the kill-switch-off behavior on its next
detection.

Memory derived from this source: none. The audit log retains its
existing entries; revocation does not redact them. (They contain
no sensitive challenge content.)

## 8. Failure modes

- **Provider API key invalid / expired.** Solve returns
  `errorClass: "provider-down"`. Parent action falls back.
- **Provider rate limit / quota exhausted on the 2Captcha
  account.** Solve returns `errorClass: "quota-exhausted"`. Parent
  action falls back. Wasif's 2Captcha dashboard surfaces the quota
  state.
- **Local rate-limit floor breached** (3 / 60s or 50 / 24h). Solve
  returns `errorClass: "rate-limited"` without contacting the
  provider. Parent action falls back.
- **Idempotency violation** — the same `(parentActionId,
  challengeInstanceId)` is asked to solve twice. Returns
  `errorClass: "already-attempted"` without contacting the
  provider.
- **Solver timeout** — provider doesn't return within
  `CAPTCHA_SOLVER_TIMEOUT_MS` (default 120 s). Returns
  `errorClass: "network"` (or `"unknown"` if the timeout is
  ambiguous about whether the provider received the request).
  Parent action falls back.
- **Unsupported challenge type** — the local allowlist references a
  challenge type the provider can't solve, or vice versa. Returns
  `errorClass: "unsupported-challenge"`. Parent action falls back.

In every failure mode the parent action's existing
`needs_user_action` surface remains the user-visible terminal
state. Wasif is never told "the solver failed" without also being
told "you can resolve this manually."

## 9. Configuration

Env vars (added to `.env.example` by this slice, **value blank by
default**; Wasif populates `.env` locally):

- `CAPTCHA_SOLVER_LIVE` — `"true"` enables the solver path; any
  other value (including absent) keeps it disabled. Default:
  `"false"`.
- `CAPTCHA_SOLVER_PROVIDER` — `"2captcha"`. The provider adapter
  is selected by this string; unknown values disable the solver.
- `CAPTCHA_SOLVER_API_KEY` — Wasif's 2Captcha API key. **Never
  committed.** Empty value disables the solver.
- `CAPTCHA_SOLVER_TIMEOUT_MS` — per-solve timeout in ms. Default
  `"120000"`.
- `CAPTCHA_SOLVER_ALLOWLIST` — comma- or newline-separated list of
  `<parentActionClass>:<challengeType>[,<challengeType>...]`
  pairs. Default empty (no pairs enabled). The Band-A illustrative
  configuration is
  `jobs.application.apply:recaptcha-v2,hcaptcha`.

## 10. Related ADRs and docs

- [ADR-0019](../adr/0019-automated-captcha-resolution.md) —
  authorizing decision.
- [ADR-0018](../adr/0018-jobs-browser-apply.md) — the browser
  driver that calls the solver.
- [ADR-0010](../adr/0010-one-click-job-apply.md) and
  [ADR-0017](../adr/0017-jobs-real-provider-post.md) — the jobs
  apply carve-out the solver lives inside.
- [`../risk-model/action-risk-classification.md`](../risk-model/action-risk-classification.md)
  — `waz.captcha.solve` risk-class entry.
- [`../security/audit-logging.md`](../security/audit-logging.md) —
  audit entry shape.
- Root [`CLAUDE.md` §5.2 / §5.3 / §12](../../CLAUDE.md) — the
  affirmative-authorization references.
