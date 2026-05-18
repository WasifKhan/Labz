# ADR-0019 — Automated CAPTCHA resolution across high-risk action surfaces

- **Status:** Accepted — **superseded-in-part by
  [ADR-0039](./0039-captcha-solver-dormant.md) (2026-05-17).** The
  third-party solver authorisation is **suspended**: the solver code
  and audit schema remain in tree, but `apps/backend/src/config/captcha.ts`
  forces `live = false` regardless of env, and the apply pipeline's
  pause-and-handoff `needs_user_action` short-circuit is the only
  live CAPTCHA behaviour. Re-enabling requires a successor ADR.
- **Date:** 2026-05-15
- **Owner:** Wasif
- **Scope band selected at acceptance:** **A** — `jobs.application.*`
  only. Bands B and C remain unaccepted; widening requires a successor
  ADR.
- **Provider selected at acceptance:** **2Captcha**. Anti-Captcha and
  CapSolver remain on the table for a future provider swap; swapping
  in either is a config change against the provider-adapter seam, not
  a contract change.
- **`security-privacy-engineer` review:** Deferred to `/review`
  (post-implementation), per Wasif's in-session direction. The
  reviewer must still sign off before the diff is merged; this ADR
  authorizes the implementation, not the merge.
- **Overrides-in-part:**
  - [ADR-0018 §"Named carve-out" point 2](./0018-jobs-browser-apply.md)
    — the clause "NEVER attempt to bypass CAPTCHA" (lines 60–65).
  - [ADR-0018 §"Safety invariants encoded in code" — CAPTCHA / login
    / MFA detection](./0018-jobs-browser-apply.md) (lines 114–121) —
    today a positive detection short-circuits to `needs_user_action`;
    this ADR would, within the accepted scope band, route the matched
    challenge to a configured solver before short-circuiting.
  - [ADR-0018 §"Consequences" — "CAPTCHA / auth walls are surfaced,
    never bypassed. No CAPTCHA-solver provider is integrated; the
    spec explicitly forbids it."](./0018-jobs-browser-apply.md)
    (lines 184–188).
  - [ADR-0018 §"Alternatives considered" — "Adding a CAPTCHA-solver
    integration seam. Explicitly out of scope per the spec. The
    honest answer is `needs_user_action`."](./0018-jobs-browser-apply.md)
    (lines 213–214).
  - Root [`CLAUDE.md` §5.2](../../CLAUDE.md) — CAPTCHA short-circuit
    to `needs_user_action` is currently one of the five substantive
    safety guarantees that replace the approval gate for
    `jobs.application.*`. Acceptance of this ADR replaces that
    guarantee with the solver invocation contract defined below.
  - Root [`CLAUDE.md` §5.3](../../CLAUDE.md) — the hard prohibition
    against impersonating Wasif externally without authorization and
    audit logs is preserved in letter; this ADR is the authorization
    record for the (scope-banded) solver path, and §"Audit schema"
    below is how the audit-log half of that prohibition is satisfied.
  - Root [`CLAUDE.md` §12](../../CLAUDE.md) — adds an "Affirmative
    authorizations" entry for the accepted scope band, identical in
    shape to the existing entries lifted by ADR-0017 and ADR-0018.

This ADR is `Accepted` under Band A with 2Captcha as the configured
provider. The corresponding doc / code amendments are tracked under
`/implement`; `security-privacy-engineer` review runs during
`/review`, before merge.

## Context

Today, when the [ADR-0018](./0018-jobs-browser-apply.md) Puppeteer
driver hits a CAPTCHA / login wall / MFA prompt mid-apply, it
short-circuits to `needs_user_action`, persists the matched selector
in the step note, and surfaces the blocker in the main widget. No
solver is invoked; no submit click fires. The same posture is
implicit on every other high-risk surface that could in principle
touch a CAPTCHA — Gmail send ([ADR-0006](./0006-gmail-send-authorized.md)),
Calendar / Drive mutations
([ADR-0009](./0009-google-comprehensive-mutation.md)), Drive content
preview ([ADR-0012](./0012-drive-content-preview.md)), banking
([ADR-0008](./0008-banking-foundation.md)), the wire-POST apply path
([ADR-0017](./0017-jobs-real-provider-post.md)).

In-session, Wasif asked verbatim for Waz to take automated
responsibility for CAPTCHAs **"for ALL tasks"** — explicitly
overriding the current prohibition in ADR-0018. The session refused
to implement that directly and offered to draft this ADR in
`Proposed` status. This document is that draft.

What changes today, in concrete terms, when a CAPTCHA appears
mid-apply (the only surface that has actually been wired through to
a CAPTCHA-detecting code path):

1. The Puppeteer driver scans the DOM for known anti-bot widgets
   (reCAPTCHA v2/v3 iframes, hCaptcha, Cloudflare Turnstile,
   password fields, MFA / OTP markers).
2. A positive match short-circuits the apply.
3. The row transitions to `needs_user_action`.
4. The main widget tells Wasif which selector matched and waits for
   manual resolution.

What the user is asking to change: replace step 2/3 with "invoke a
configured third-party solver, supply the returned token to the
challenge, and continue the action" — and to do that not only for
the apply flow but for every high-risk surface that hits the same
class of challenge.

The "human present" inference each affected ADR relies on is the
load-bearing piece this ADR has to address. The historical
assumption was: *if a CAPTCHA appears, a human must be present to
solve it; therefore the CAPTCHA itself is part of the consent
signal.* Automating the solve removes that inference.

## Decision

If accepted, Waz gains a single, internally consistent CAPTCHA-solve
contract that **other ADRs may opt into by name**. The scope of the
opt-in is fixed at acceptance time (§"Scope band selection" below);
the contract itself is uniform across surfaces.

### Scope band selection (deferred to acceptance)

Wasif marks **exactly one** of the following at acceptance. The
unmarked bands remain blocked.

- [x] **Band A — `jobs.application.*` only.** Narrowest. Lifts the
      ADR-0018 short-circuit only inside the browser-apply driver.
      Every other high-risk surface keeps its current posture: a
      CAPTCHA still escalates to manual resolution. **SELECTED.**
- [ ] **Band B — `jobs.application.*` + non-mutation read surfaces
      that hit CAPTCHA.** Adds: any read-only fetch the integration
      layer performs (e.g., a posting-detail scrape, a confirmation-
      page poll) may invoke the solver. No new mutation surface is
      authorized. This band's bet is that "reading a page Wasif has
      already chosen to look at" is a safer place to deploy the
      solver than "writing on Wasif's behalf."
- [ ] **Band C — All high-risk action surfaces.** What the user
      asked for verbatim. Lifts the short-circuit everywhere a
      configured surface could encounter a CAPTCHA: jobs.apply,
      Gmail send, Calendar mutations, Drive mutations, banking,
      and any future high-risk surface added by a later ADR. Each
      surface must declare its **consent-signal replacement** below
      before the solver fires on that surface's behalf.

Band A is selected; Bands B and C remain unaccepted. Widening
requires a successor ADR.

### Provider candidates (deferred to acceptance)

Three realistic third-party options. Pick one at acceptance; no
provider is bundled by drafting this ADR.

| Provider     | Challenge coverage                                         | Rough latency (reCAPTCHA v2) | Rough cost / solve |
|--------------|------------------------------------------------------------|------------------------------|--------------------|
| 2Captcha     | reCAPTCHA v2/v3, hCaptcha, Turnstile, image-text, audio    | 15–45 s                      | $1–3 per 1000      |
| Anti-Captcha | reCAPTCHA v2/v3, hCaptcha, Turnstile, image-text, FunCaptcha | 12–40 s                      | $1.5–2.5 per 1000  |
| CapSolver    | reCAPTCHA v2/v3, hCaptcha, Turnstile, AWS WAF, DataDome    | 8–30 s                       | $0.8–2.5 per 1000  |

In-house solving (audio extraction against reCAPTCHA, vision models
against hCaptcha image grids, etc.) is **explicitly out of scope**.
Both Google's reCAPTCHA ToS and hCaptcha's ToS forbid programmatic
solving outside their official channels; in-house solving is
indistinguishable from bot abuse from their detector's point of
view and would directly violate root §5.3's "impersonate Wasif
externally without authorization" prohibition without any third-
party providing the authorization shape that an explicit integration
contract gives us.

### Consent-signal replacement per high-risk surface

The "human present" inference baked into each affected ADR is
restated here, with the explicit replacement signal each surface
gets under this ADR. **Acceptance under Band C requires every row
to be filled in.** Acceptance under Band A only requires the
`jobs.application.*` row.

| Surface (action class)                       | Today's consent signal                                | Replacement signal under this ADR                                                                                                  | Strength |
|----------------------------------------------|-------------------------------------------------------|------------------------------------------------------------------------------------------------------------------------------------|----------|
| `jobs.application.apply` / `submit`          | Apply click + ADR-0010/0018 carve-out                 | Same apply click. CAPTCHA solve is treated as a sub-step of the same authorized action.                                            | Strong   |
| Read-only ATS scrape (jobs.discovery.fetch)  | None required (read-only, no external mutation)        | The active discovery / refresh action initiated by Wasif. CAPTCHA solve is bounded to the surface that initiated the fetch.        | Strong   |
| `gmail.message.send` (ADR-0006)              | Per-send fresh approval ("approve & send")            | **TBD — weak.** Wasif's approval was given for a send Google may, at delivery time, ask a human to confirm. Auto-solving completes a send Google itself wanted gated. See §"Open follow-ups". | Weak     |
| `calendar.event.mutate` (ADR-0009)           | Per-mutation fresh approval                           | TBD — Calendar mutations rarely trip CAPTCHA in practice; if they do, treat as equivalent to the Gmail-send case above.            | Weak     |
| `drive.file.mutate` / `drive.file.delete`    | Per-mutation fresh approval                           | TBD — same posture as Calendar. Deletion is irreversible; any solver-mediated delete is the riskiest case in the matrix.           | Weakest  |
| `drive.content.read` (ADR-0012)              | Standing read-scope grant                             | Standing grant. Solver invocation is bounded to the file Wasif actively requested.                                                  | Moderate |
| `banking.*` (ADR-0008)                       | Per-action fresh approval; read-only today            | TBD — banking CAPTCHAs are explicitly designed as the last line of defense against impersonation; auto-solving here is the surface most likely to be flagged as abuse by the provider. | Weakest  |

For any row marked Weak / Weakest, acceptance under Band C **must**
either (a) name a tighter replacement signal in writing or (b)
exclude that surface from the opt-in by listing it under
§"Per-provider per-surface allowlist" with no enabled pair.

### Audit schema

Every solver invocation — successful, timed out, refused, or errored
— emits an audit-log entry. The entry shape extends the existing
schema in [`docs/security/audit-logging.md`](../security/audit-logging.md).

Fields recorded:

- `actionClass` — `"waz.captcha.solve"`.
- `parentActionClass` — the class of the action that invoked the
  solver (e.g. `"jobs.application.apply"`, `"gmail.message.send"`).
- `parentActionId` — the id of the parent action attempt, so a
  reviewer can correlate every solve to the action it was a sub-step
  of.
- `provider` — the configured provider name.
- `challengeType` — one of `recaptcha-v2` | `recaptcha-v3` |
  `hcaptcha` | `turnstile` | `image-text` | `audio` | `other`.
- `surfaceHost` — the URL host that presented the challenge.
- `responseTokenLength` — integer length only. The token itself is
  **never** stored.
- `latencyMs` — end-to-end solve latency.
- `outcome` — `"solved"` | `"timeout"` | `"refused"` | `"error"`.
- `errorClass` — when `outcome !== "solved"`, a coarse error class
  (`provider-down`, `rate-limited`, `quota-exhausted`,
  `unsupported-challenge`, `network`, `unknown`).

Fields **never** recorded:

- The challenge image, audio, sitekey, page DOM, response token,
  cookies, or anything that would let a reader replay the challenge.
- Any credential observed on the page (already forbidden by
  ADR-0018 §"No credential capture"; restated here for emphasis).

The audit log is the only durable trace of solver activity. The
memory layers ([`docs/memory/memory-architecture.md`](../memory/memory-architecture.md))
do not gain a solver record.

### Kill switch

New env var: `CAPTCHA_SOLVER_LIVE`. Default `false`. When `false`,
behavior is identical to the pre-ADR-0019 short-circuit on every
surface — the solver code path is unreachable. When `true`, the
solver fires only on the (provider, surface) pairs explicitly
listed in the per-provider per-surface allowlist below.

This mirrors the `JOB_BOARDS_LIVE` pattern from
[ADR-0017](./0017-jobs-real-provider-post.md): one operator-set
boolean flips the surface from "internally testable" to "wire-
reachable", and flipping it back is the rollback.

### Per-provider per-surface allowlist

Even within the accepted scope band, only the (provider, surface)
pairs explicitly enabled by the operator are eligible for solver
invocation. The default for every pair is `disabled`. There is no
implicit widening; adding a pair requires either editing the ADR
(if a new surface) or editing the allowlist (if an existing surface
moves from `disabled` to `enabled`).

Shape (illustrative — not added in this ADR):

```
CAPTCHA_SOLVER_ALLOWLIST="
  jobs.application.apply:recaptcha-v2,hcaptcha
  jobs.discovery.fetch:turnstile
"
```

A challenge whose `(parentActionClass, challengeType)` pair is not
listed falls through to the existing `needs_user_action` short-
circuit (or each surface's equivalent terminal state). This is the
single most important containment lever in the ADR.

### Rate limit

Local floor enforced by the solver service, independent of the
provider's own throttling:

- **Per rolling 60 s:** at most 3 solve attempts across all surfaces.
- **Per rolling 24 h:** at most 50 solve attempts across all surfaces.

Both floors are configurable downward but not upward. A surface that
hits either floor falls back to the existing terminal state for that
surface (the apply flow falls back to `needs_user_action`; other
surfaces fall back to whatever their pre-ADR-0019 terminal was). The
rate-limit refusal is itself an audit-log entry with `outcome:
"refused"` and `errorClass: "rate-limited"`.

Two reasons this floor exists:

1. A misbehaving driver in a retry loop could burn the solver
   budget in minutes.
2. Sustained automated solving from a single candidate identity is
   exactly the behavior CAPTCHA providers train their bot
   classifiers on. The floor caps how visible Waz is to the
   provider's anomaly detector.

### Idempotency

Each (action attempt id, challenge instance id) is allowed exactly
one solve attempt. A `challenge instance id` is a stable hash of
`(surfaceHost, challengeType, sitekey-or-equivalent, parentActionId)`.

If the parent action is retried, the retry produces a fresh
`parentActionId` and the solver may run again — but only inside the
new action attempt's audit chain. A solver re-invocation against the
same `(parentActionId, challenge instance id)` is refused at the
solver service layer with `outcome: "refused"`, `errorClass:
"already-attempted"`.

### Code surface (illustrative — NOT created in this ADR)

If accepted, the implementation under
[`/implement`](../agentic-workflow/) would touch:

- `apps/backend/src/services/captcha/solver.ts` — new module.
  `class CaptchaSolverService` with one public method,
  `solve({ challenge, parentAction }): Promise<SolveOutcome>`.
- `apps/backend/src/services/captcha/providers/twocaptcha.ts`,
  `anticaptcha.ts`, `capsolver.ts` — provider adapters. Exactly one
  is selected by env at boot.
- Descriptor additions to
  `apps/backend/src/services/permissions.ts` for the new action
  class `waz.captcha.solve`, with risk class **medium** and the
  audit / approval expectations defined above (the solver itself
  does not require a fresh approval because the parent action's
  consent record covers it; this is the same construction ADR-0018
  uses for browser-driver sub-steps).
- Env additions to `.env.example` for `CAPTCHA_SOLVER_LIVE`,
  `CAPTCHA_SOLVER_PROVIDER`, `CAPTCHA_SOLVER_API_KEY`, and
  `CAPTCHA_SOLVER_ALLOWLIST`. **Not added in this ADR** — the
  illustrative shape lives only here until the ADR is accepted.
- New integration spec at `docs/integrations/captcha-solver.md`,
  using the standard integration template. **Not created in this
  ADR**; an `Authorized` status on that spec is contingent on this
  ADR moving to `Accepted` and on Wasif's separate authorization of
  the integration record itself, per the integration-template flow.
- ADR-0018 amendments to soften the "never attempt to bypass
  CAPTCHA" clauses into "never attempt to bypass CAPTCHA outside
  the ADR-0019 solver path".
- Root `CLAUDE.md` §5.2 / §5.3 / §12 amendments to add the
  affirmative-authorization line for the accepted scope band.

None of these files are touched by drafting this ADR.

## Consequences

### What this unblocks at each scope band

- **Band A.** The Puppeteer driver can complete applies that
  currently dead-end at a Greenhouse / Lever / Ashby CAPTCHA. Every
  other surface in Waz behaves exactly as it does today.
- **Band B.** Adds: posting-detail fetches and confirmation-page
  polls that today fail to complete because the host is fronted by
  Cloudflare Turnstile / similar. Still no new mutation surface.
- **Band C.** Lifts the short-circuit on every high-risk surface
  where a CAPTCHA could appear. Notably allows Gmail send,
  Calendar mutation, Drive mutation, Drive content read, and
  banking actions to proceed through a provider-presented CAPTCHA
  without escalating to manual resolution.

### What this does NOT unblock

- Any surface outside the accepted scope band.
- In-house (no third-party provider) CAPTCHA solving. Forbidden.
- Bypassing a CAPTCHA by any means other than invoking the
  configured provider with the configured challenge (e.g. cookie
  replay, sitekey spoofing, headless fingerprint spoofing beyond
  what Puppeteer's defaults provide). Forbidden.
- Storing the challenge image, sitekey, response token, or any
  replayable artifact. Forbidden.
- Implicit widening of the per-provider per-surface allowlist.
  Forbidden.
- The standing approval / per-action approval gates that each high-
  risk ADR keeps for the *action itself*. Approval semantics are
  unchanged; only the in-band CAPTCHA short-circuit is replaced.
- Auto-running background workers that take external actions. The
  root §12 prohibition on those is unchanged. The solver only fires
  in response to an action a user-initiated parent action has
  already started.

### Downsides accepted

- **Third-party ToS exposure.** Greenhouse, Lever, and Ashby's
  terms forbid automated submissions; Google reCAPTCHA and
  hCaptcha's terms forbid automated solving. Detection consequences
  land on the candidate identity used (i.e., Wasif's), not on Waz
  as a vendor. The host-allowlist + rate-limit combination is
  containment, not immunity.
- **The "human present" inference is gone.** Every affected ADR was
  built on the assumption that a CAPTCHA = a human in the loop. The
  consent-signal replacement table above is how each surface re-
  establishes consent without that inference, and several rows are
  Weak / Weakest. Gmail send under ADR-0006 is the worst case: the
  per-send approval is given against a send that Google may itself
  decide to gate with a CAPTCHA at delivery time. Auto-solving that
  CAPTCHA completes a send Google wanted a human to confirm.
- **Cost is real.** $1–3 per 1000 solves is small at jobs-apply
  scale (low tens of solves per week), but unbounded against a
  retrying driver — hence the rate-limit floor.
- **Audit-log volume.** The new `waz.captcha.solve` action class
  adds entries to the durable audit log at roughly the rate of
  attempted solves. Retention follows
  [`docs/security/retention.md`](../security/retention.md); no
  carve-out.
- **A new provider dependency.** The chosen solver becomes a
  single point of failure for any surface that depends on it. When
  the provider is degraded, the affected surface degrades back to
  its pre-ADR-0019 terminal state — which is the right failure
  mode, but is a new operational dependency to monitor.

### Docs that would update if accepted

The following are listed so the maintainer can update them in a
single `/update-memory` pass after acceptance. **None are touched
by drafting this ADR.**

- Root [`CLAUDE.md`](../../CLAUDE.md) §5.2 — replace the CAPTCHA
  short-circuit guarantee with a pointer to ADR-0019 plus the
  accepted scope band.
- Root [`CLAUDE.md`](../../CLAUDE.md) §5.3 — add a sub-clause under
  the "Carve-out — `jobs.application.*`" paragraph (or a sibling
  carve-out, scoped to the accepted band) authorizing solver
  invocation.
- Root [`CLAUDE.md`](../../CLAUDE.md) §12 — add an "Affirmative
  authorizations" bullet for CAPTCHA-solver invocation under the
  accepted scope band, in the same style as the existing
  ADR-0017 / ADR-0018 bullets.
- [ADR-0018](./0018-jobs-browser-apply.md) — soften the "NEVER
  attempt to bypass CAPTCHA" clause and the "No CAPTCHA-solver
  provider is integrated; the spec explicitly forbids it" clause
  to point at ADR-0019.
- New: `docs/integrations/captcha-solver.md`. Status starts at
  `Design only`; Wasif must separately mark it `Authorized`.
- [`docs/risk-model/action-risk-classification.md`](../risk-model/action-risk-classification.md)
  — add `waz.captcha.solve` as a medium-risk sub-action class with
  the parent-action consent-inheritance pattern documented above.
- [`docs/security/audit-logging.md`](../security/audit-logging.md)
  — add the audit-entry shape from §"Audit schema" above.
- [`docs/context/open-questions.md`](../context/open-questions.md)
  — close the implicit "do we ever automate CAPTCHA solving?"
  question; replace with the explicit follow-ups in §"Open follow-
  ups" below.

## Open follow-ups

- **`security-privacy-engineer` review pending.** Per root §15, any
  change touching auth, secrets, audit, retention, data classes,
  risk, approval, or prompt-injection-prone paths must additionally
  go through `security-privacy-engineer`. This ADR touches every
  one of those. **No code change implementing this ADR may land
  until that review has been completed and recorded.**
- **Provider selection deferred to acceptance.** 2Captcha,
  Anti-Captcha, and CapSolver are the realistic options.
  Selection has cost / latency / coverage tradeoffs that aren't
  load-bearing on the ADR's *shape* and so are pushed to acceptance.
- **Scope band selection deferred to acceptance.** Bands A, B, and
  C are mutually exclusive; the band marked at acceptance fixes the
  blast radius for the lifetime of the ADR. Widening the band later
  requires a successor ADR.
- **Weak / Weakest consent-signal rows.** Gmail send, Calendar
  mutation, Drive mutation, and banking each need a tighter
  replacement signal before Band C may include them. Acceptable
  resolutions: name a per-send "this approval covers any provider-
  side challenge" preamble in the approval prompt, or exclude the
  surface from the allowlist.
- **UX when a solve fails.** Three plausible terminal states:
  `solver-failed` (new terminal), fall back to the pre-ADR-0019
  state for that surface (`needs_user_action` for apply, manual
  resolution for everything else), or treat as a fresh approval
  request. The fallback option is the conservative default and is
  the working assumption above; pick deliberately at acceptance.
- **Per-surface "consent prompt update".** If accepted under Band
  C, each affected ADR's approval-prompt copy should explicitly
  call out that the approval covers any provider-side challenge
  the configured solver may transparently complete. This is a
  copy change inside each owning ADR's UX surface; it is not the
  job of ADR-0019 to write that copy.
- **Detection drift.** Anti-bot widgets evolve. The detection
  selector list in ADR-0018 § "Safety invariants encoded in code"
  is best-effort, not exhaustive. A miss means the solver is never
  invoked (safe degradation) but a *false positive* would invoke
  the solver against something that isn't a CAPTCHA. The provider
  adapters should refuse to submit a non-CAPTCHA payload.

## Alternatives considered

- **Keep ADR-0018 as is.** The honest baseline. A CAPTCHA mid-action
  short-circuits to manual resolution everywhere. This costs Waz the
  ability to complete applies / sends / mutations that the
  third-party gates behind a challenge, but it preserves the
  "human present" inference each affected ADR was built around and
  carries no ToS exposure. It is the path of least change and the
  status quo until this ADR is accepted.
- **In-house CAPTCHA solving** (audio extraction, vision models
  against image grids, fingerprint spoofing). **Rejected.**
  Google reCAPTCHA and hCaptcha ToS forbid it; from the detector's
  point of view it is indistinguishable from bot abuse; and Waz has
  no authorization shape for it because no third party is providing
  the "we will solve this on your behalf" contract that the listed
  providers do.
- **Per-surface narrow ADRs instead of one cross-surface ADR.** Open
  question, kept on the table. Arguments for one cross-surface ADR
  (this one): the solver contract is uniform across surfaces, and
  splitting it into N ADRs would replicate audit / kill-switch /
  rate-limit / allowlist contracts N times with no real variance.
  Arguments for per-surface narrow ADRs: each high-risk surface has
  its own consent semantics (especially Gmail send), and the Weak /
  Weakest rows in §"Consent-signal replacement per high-risk
  surface" deserve their own ADR rather than a row in a table. The
  scope-band selection in this ADR effectively splits the difference
  — Band A is the per-surface narrow case in disguise — but if
  Wasif marks Band C and any of the Weak rows survive in the
  allowlist, the right resolution may still be to split those rows
  out into their own ADRs and reject Band C as a single decision.
- **Mark CAPTCHAs themselves as a strong consent signal and never
  automate.** This is the spirit of the pre-ADR-0019 posture.
  Equivalent to "Keep ADR-0018 as is" at the contract level; listed
  separately so the rejection is on the record.

## Related decisions

- [ADR-0006](./0006-gmail-send-authorized.md),
  [ADR-0008](./0008-banking-foundation.md),
  [ADR-0009](./0009-google-comprehensive-mutation.md),
  [ADR-0012](./0012-drive-content-preview.md) — the high-risk
  surfaces whose consent-signal contract this ADR (under Band C)
  proposes to amend.
- [ADR-0010](./0010-one-click-job-apply.md),
  [ADR-0017](./0017-jobs-real-provider-post.md),
  [ADR-0018](./0018-jobs-browser-apply.md) — the apply stack whose
  CAPTCHA short-circuit this ADR directly replaces.
- [ADR-0007](./0007-wasif-first-identity.md) — the single-user
  identity model under which "consent record" makes sense at all.

## Audit-log invariants preserved

- Every solver invocation produces an audit entry, regardless of
  outcome. There is no silent path.
- The parent action's existing audit entry is unchanged in shape;
  solver entries reference it via `parentActionId` rather than
  mutating it.
- No DOM body, no challenge image, no response token, no observed
  credential ever lands in the audit log. The
  `responseTokenLength` integer is the only token-shaped data
  retained.
- Solver rate-limit refusals and idempotency refusals are audit-
  logged with `outcome: "refused"` and an `errorClass` — the
  absence of a solve is itself a recorded event.
