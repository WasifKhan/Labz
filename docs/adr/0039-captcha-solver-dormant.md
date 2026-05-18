# ADR-0039 — CAPTCHA solver path made dormant; pause-and-handoff is the only live CAPTCHA path

- **Status:** Accepted
- **Date:** 2026-05-17
- **Owner:** Wasif
- **Supersedes-in-part:** [ADR-0019 Band A](./0019-automated-captcha-resolution.md)
  — the third-party solver authorisation is **suspended**, not
  deleted. Code and per-solve audit schema remain in tree.

## Context

[ADR-0019 Band A](./0019-automated-captcha-resolution.md)
authorised invoking a third-party CAPTCHA solver (2Captcha) inside
the `jobs.application.*` apply flow, gated by `CAPTCHA_SOLVER_LIVE`
and a per-(action, challenge) allowlist. A subsequent Wasif
instruction supersedes that authorisation:

> Do not bypass CAPTCHAs. Do not solve CAPTCHAs with an LLM. Do not
> fake human verification. If a job site blocks automation or
> requires human verification, Waz should pause, explain the
> blocker clearly, and ask Wasif to complete that step manually.

2Captcha is a human-solver service rather than an LLM or bypass, so
the original Band A authorisation does not literally violate the
new instruction — but the **spirit** of the new instruction is
clear: when a site puts a CAPTCHA in front of a flow, the right
response is "pause and let Wasif click", not "route around it".

## Decision

Make the third-party CAPTCHA solver path **dormant by code**,
regardless of env:

1. `apps/backend/src/config/captcha.ts:loadCaptcha()` forces
   `live = false` unconditionally. The `CAPTCHA_SOLVER_LIVE`
   environment variable is read for telemetry only — its value can
   no longer enable the solver. A re-authorisation requires a
   successor ADR and a code change here.
2. The pipeline's existing `isLive()` gate continues to short-
   circuit `attemptCaptchaSolve` when `live=false`. That branch
   becomes the only branch in production.
3. The CAPTCHA-detection logic in
   `apps/backend/src/services/jobs/_browser-captcha.ts` and the
   `needs_user_action` short-circuit in the apply pipeline remain
   the live behaviour: on positive detection, the apply flow
   transitions to `needs_user_action`, persists the exact reason
   into `progressSteps[]`, and surfaces the blocker in the Focus
   Panel for Wasif to resolve manually.
4. The audit schema, rate-limit floor, allowlist parsing, and
   no-token-stored invariants from ADR-0019 §"Audit schema" are
   **kept** so re-enabling later does not require rewriting the
   audit shape. They simply never fire while `live=false`.

The `CaptchaSolverService` class, the `CAPTCHA_SOLVER_*` env
surface, and the per-solve test fixtures stay in tree. We are
suspending the authorisation, not deleting the implementation.

## Consequences

- Root [`CLAUDE.md` §5.2 / §5.3 / §12](../../CLAUDE.md) is amended:
  the "Affirmative authorization" entry for the ADR-0019 solver path
  is annotated as **dormant under ADR-0039**. The Band A solver
  invocation is no longer a live path; the only authorised CAPTCHA
  behaviour for `jobs.application.*` is pause-and-handoff.
- `docs/risk-model/action-risk-classification.md` reflects the
  pause-and-handoff posture as the live one and notes that the
  solver path is suspended.
- The session-instruction guarantees ("never bypass CAPTCHAs",
  "never fake human verification", "always pause and explain")
  hold by code, not just by policy.
- Re-enabling the solver requires a successor ADR (call it ADR-0040
  if needed) **and** flipping `live = false` back to the env-driven
  branch in `loadCaptcha`. A simple env change is no longer
  sufficient.

## Alternatives considered

- **Delete ADR-0019 outright.** Rejected. The session instruction
  said "do not delete safety/security rules wholesale" — and the
  audit schema, allowlist plumbing, and no-token invariants are
  reusable safety artifacts that should not be thrown away even
  while the authorisation is suspended.
- **Leave ADR-0019 untouched and rely on `CAPTCHA_SOLVER_LIVE`
  defaulting to false.** Rejected. An env-only switch leaves the
  authorisation live in the constitution; flipping a single env in
  prod could silently re-enable a path Wasif has explicitly
  rescinded. The dormancy must be code-enforced.
- **Tighten the per-(action, challenge) allowlist instead.**
  Rejected for the same reason. An allowlist still expresses
  affirmative authorisation; the new posture is the opposite.

## Open follow-ups

- Update [`docs/integrations/job-boards.md`](../integrations/job-boards.md)
  and any apply-flow doc to say "CAPTCHA / login / MFA blockers
  always pause to `needs_user_action`; no solver path is active."
- Update auto-memory pointer if/when a successor ADR re-enables a
  scoped solver path.
