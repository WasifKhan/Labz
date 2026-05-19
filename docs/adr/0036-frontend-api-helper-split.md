# ADR-0036 — Split `lib/api.ts` into per-domain fetch helpers under `lib/api/`

- **Status:** Accepted
- **Date:** 2026-05-16
- **Owner:** product-architect
- **Relates to:** Slot 0c frontend audit (in-session, 2026-05-16);
  [ADR-0022](./0022-public-hosting-private-access.md) §"Decision"
  (the `lib/api.ts` `request()` helper is the §3 server-side enforced
  cookie / 401 listener boundary — preserved unchanged);
  `apps/frontend/CLAUDE.md` §12 and `apps/frontend/src/lib/CLAUDE.md`
  "Contract" (the "single fetch boundary" invariant — preserved in
  spirit, restated for the directory shape).

## Context

`apps/frontend/src/lib/api.ts` is the only file in the frontend that
issues `fetch()` against the backend — a hard rule fixed by
`apps/frontend/CLAUDE.md` §12 and re-stated by
`apps/frontend/src/lib/CLAUDE.md` ("the single fetch boundary"). The
file has grown to **492 lines**, of which:

- ~100 lines are a single `import type { … } from "@labz/contracts"`
  block carrying roughly **95 contract symbols**.
- ~285 lines are the `api` object — roughly **80 endpoint wrappers**
  grouped under 17 nested objects (`api.google.*`, `api.jobs.*`,
  `api.banking.*`, `api.approvals.*`, `api.phone.*`, `api.healthMetrics.*`,
  `api.social.*`, `api.memory.*`, `api.conversations.*`, `api.context.*`,
  `api.preferences.*`, `api.people.*`, `api.voice.*`, `api.auth.*`,
  `api.chat`, `api.health`, `api.status`, `api.weather`, `api.integrations`).
- The remainder is shared infrastructure: `BACKEND_BASE`, `buildUrl`,
  `request<T>`, the `Loadable<T>` envelope, `ApiError`, the
  `onUnauthorized` 401-listener registry, and `errorMessage`.

Slot 0c's frontend audit examined a parallel proposal — mirroring the
`@labz/contracts` package as a per-domain frontend re-export layer
(`lib/contracts/google.ts`, `lib/contracts/jobs.ts`, …) so the FE never
imports from `@labz/contracts` directly. The audit covered **47 files**
under `apps/frontend/src/` that import from `@labz/contracts` and **119
FE-declared types** that compose contract types. It found:

- **Zero drift.** Every consumer uses `import type` from the bare
  `@labz/contracts` barrel. The package ships **no runtime** — only
  type declarations — so a re-export wall would not gate anything at
  runtime, only at the `import` source-path axis.
- **No naming collisions** between contract types and FE-local types
  that would justify a renaming layer.
- **No tree-shaking benefit** — `import type` is erased at compile
  time and contributes zero bytes to the bundle.

The audit's conclusion: the contract-mirror proposal is **premature
abstraction**. It would add ~17 files and a maintenance burden (every
new contract symbol needs a re-export edit) without protecting any
invariant the type system does not already protect.

A separate, real problem remains: `lib/api.ts` is now too big to read
or review in one sitting. The bottleneck is not the contract imports —
it's the 80-wrapper `api` object. Splitting the **fetch helpers** by
backend domain is the change that actually pays for itself; mirroring
the **contracts** is not.

This ADR records that distinction.

## Decision

`apps/frontend/src/lib/api.ts` is replaced by a directory
`apps/frontend/src/lib/api/` containing one file per backend domain
that has frontend fetch consumers today, plus a barrel `index.ts` that
preserves the existing import surface.

### 1. File layout

```
apps/frontend/src/lib/api/
  _client.ts          # request<T>, ApiError, Loadable<T>, BACKEND_BASE,
                      # buildUrl, onUnauthorized, errorMessage. Internal —
                      # underscore prefix marks it as not part of the
                      # public `api.*` surface.
  index.ts            # composes the per-domain modules into the existing
                      # `api` object and re-exports ApiError, Loadable,
                      # onUnauthorized, errorMessage. This is the file
                      # callers import from `@/lib/api`.

  auth.ts             # api.auth.{session, loginUrl, logout}
  approvals.ts        # api.approvals.{list, pending, decide}
  banking.ts          # api.banking.{health, accounts, summary, recentTransactions}
  chat.ts             # api.chat
  context.ts          # api.context.{startup}
  conversations.ts    # api.conversations.{list, detail}
  google.ts           # api.google.{status, authUrl, disconnect, gmail*, calendar*,
                      #             drive*, suggestDraft, prepareSend, send,
                      #             uploadAttachment, prepareDraftCreate,
                      #             executeDraftCreate}
  health-metrics.ts   # api.healthMetrics.* — note the dashed filename to
                      # match the camel-case `healthMetrics` namespace
                      # without colliding with `health-status.ts`.
  health-status.ts    # api.health() + api.status() + api.integrations() +
                      # api.weather(location). Top-level liveness +
                      # readiness probes that don't fit any domain.
  jobs.ts             # api.jobs.{status, listings, detail, candidatePackage,
                      #            prepareApplication, submitApplication,
                      #            available, applyCanonical, applicationRecords,
                      #            dismiss, restore, dismissed, standingRules,
                      #            createStandingRule, deleteStandingRule}
  memory.ts           # api.memory.{list, upsert, delete, syncDrive}
  people.ts           # api.people.{list}
  phone.ts            # api.phone.{summary, status, messages, location, apps,
                      #             deviceStatus, send}
  preferences.ts      # api.preferences.{list, set, delete}
  social.ts           # api.social.{summary, statuses, accounts, feed, messages,
                      #              drafts, createDraft, publish}
  voice.ts            # api.voice.{verify}
```

The list above is **exhaustive for the current `api.ts`** — every
nested object in today's `api` maps to exactly one of the seventeen
files. No domain is invented; no domain is dropped.

### 2. What this is NOT

This split is **not** a `@labz/contracts` mirror. Contract types
continue to be imported directly from `@labz/contracts` by every
consumer (the 47 audit-counted files, and any future ones). Specifically:

- `lib/api/_client.ts` imports `ErrorEnvelope` from `@labz/contracts`.
- Each `lib/api/<domain>.ts` file imports its request / response
  types from `@labz/contracts`.
- Components, renderers, hooks, and tests outside `lib/api/` continue
  to import contract types from `@labz/contracts`.

There is no `lib/contracts/` directory and no re-export wall. The
audit found zero drift across 47 files / 119 FE-declared types, and
`@labz/contracts` ships no runtime — a mirror would protect nothing
and would add ~17 files of maintenance toil per new contract symbol.
This ADR explicitly rejects that proposal.

### 3. Single fetch boundary, restated for the directory shape

`apps/frontend/CLAUDE.md` §12 currently says:

> `src/lib/api.ts` is the only file that issues `fetch()` calls

This is updated to:

> Every file under `src/lib/api/` may issue `fetch()` calls; nothing
> else in the frontend may. The `lib/voice/adapters/serverTts.ts`
> streaming-audio exception documented in
> `apps/frontend/src/lib/CLAUDE.md` "Known callouts" is unchanged.

The substantive guarantee — a small, audited, contract-typed surface
that owns every backend call — is preserved verbatim. The change is
purely about whether that surface is one file or one directory.

The shared `request<T>` helper lives in `lib/api/_client.ts` and is
imported by every per-domain module. There is no per-domain
re-implementation of `fetch`, no per-domain re-implementation of the
401 listener registry, no per-domain re-implementation of the
`buildUrl(...)` `VITE_BACKEND_URL` resolver (ADR-0022 §"Decision").
Adding a second `fetch()` site inside `lib/api/` outside `_client.ts`
is a code-review reject.

### 4. Hook + state-machine layer unchanged

The existing hooks / state machines under `lib/` —
`lib/jobs/applyToJob.ts`, `lib/auth.ts`, `lib/useStartupContext.ts`,
`lib/useWakeupGreeting.ts`, `lib/voice/check.ts`,
`lib/voice/adapters/*` — keep their existing pattern. They consume
the `api.*` surface (or, in the case of `serverTts.ts`, the
documented streaming exception) and are not moved into `lib/api/`.

Verification: a `grep` of `fetch(` under
`apps/frontend/src/lib/` today returns exactly two hits —
`lib/api.ts` and `lib/voice/adapters/serverTts.ts`. The hooks
listed above all route through the `api` object. This ADR does not
change that.

### 5. Backwards-compat at the import-source axis

`lib/api/index.ts` re-composes the per-domain modules into the same
`api` object shape callers import today. Specifically, after the
split, both of the following continue to work unchanged:

```ts
import { api, ApiError, type Loadable } from "@/lib/api";
api.google.gmail(20);
api.jobs.applyCanonical(id, {});
```

Vite / TypeScript resolve `@/lib/api` to `@/lib/api/index.ts` once the
old `lib/api.ts` file is removed. No component, no hook, and no test
needs an import-path edit for the change to compile.

### 6. Migration approach

**Two-pass migration, in this order:**

1. **Pass 1 — make `lib/api.ts` into `lib/api/index.ts` with all
   wrappers still inline.** Move the file under a new directory,
   keep the contents byte-identical (modulo the file header). This
   is a pure rename + directory-creation; the diff is small and
   easy to review. Validation: type-check, lint, every existing
   test that imports `@/lib/api` continues to pass.

2. **Pass 2 — extract per-domain modules.** For each of the
   seventeen domains listed in §1, move its wrappers and its
   contract-type imports into the per-domain file; thin
   `index.ts` until it is only a `_client.ts` re-export plus the
   composed `api` object built from the per-domain partials.
   Extraction is one PR per domain (or grouped by audit-friendly
   size — e.g. all of `health-status`, `chat`, `context`,
   `people`, `voice` in one PR; `google` and `jobs` each in their
   own).

This is **safer for diff review** than a single-pass split because
Pass 1 lands a zero-risk rename and Pass 2 can be reviewed one
domain at a time. The alternative — split everything in one PR and
delete `lib/api.ts` immediately — produces a cleaner end-state in
one shot but a ~500-line, 17-file diff that is harder to verify
exhaustively. The diff-review safety wins.

If Pass 2 stalls partway, the intermediate state (some domains
extracted, some still inline in `index.ts`) is **fine**. The
single-fetch-boundary invariant holds at every intermediate step
because the directory boundary, not the file count, is what the
updated §12 rule references.

### 7. Naming for `health-metrics` vs `health-status`

The current `api` object has both `api.health()` (the liveness probe
at `GET /health`, polled by the root `App`) and `api.healthMetrics.*`
(the wearable-health summary, sleep, heart-rate, etc., explicitly
named `healthMetrics` to avoid colliding with `api.health()`). The
split preserves that distinction with two filenames:

- `lib/api/health-status.ts` carries the liveness / readiness probes
  (`health`, `status`, `integrations`, `weather`) — the surfaces the
  root `App` and the integration-health-banner consume to render the
  ADR-0022-aligned readiness state.
- `lib/api/health-metrics.ts` carries `api.healthMetrics.*` — the
  wearable / wellbeing-data surface.

The runtime namespace stays `api.healthMetrics` (not
`api.health-metrics`) — only the filename uses the dash.

## Consequences

- **File count grows by ~17 files plus `_client.ts` and `index.ts`.**
  The directory replaces a single 492-line file. The longest of the
  per-domain files (`google.ts`) will be ~120 lines; most will be
  under 40.
- **No functional change.** The wire calls, request / response
  shapes, error handling, 401-listener registry, and `buildUrl`
  resolution are byte-identical to today's behavior.
- **No wire-contract change.** Backend routes and `@labz/contracts`
  types are not touched.
- **No FE-component change required for compile.** Everything that
  imports from `@/lib/api` today continues to compile against the
  composed `index.ts` barrel.
- **`apps/frontend/CLAUDE.md` §12 is updated** to reflect the
  directory shape. This update is made *before* the code split
  lands, per root `CLAUDE.md` §11 step 4.
- **`apps/frontend/src/lib/CLAUDE.md` "Contract" and "Forbidden
  imports" sections are updated** to point at the directory rather
  than the file. The "single fetch boundary" wording stays.
- **No new outbound surface.** This ADR authorises zero new wire
  calls, zero new scopes, zero new integrations. It is a refactor of
  the FE's existing call surface only.
- **No §5 / §12 / §16 weakening.** The risk-classification,
  approval-gate, audit, retention, and Labeeb-first-transparency
  invariants are unaffected — this ADR does not touch any of those
  axes. The §12 "no new outbound mutation without explicit
  authorization" list is untouched. The §16 "Labeeb's own data is
  not private from Labeeb" principle is untouched.
- **The Slot 0c contract-mirror proposal is explicitly rejected**
  and should not resurface without new evidence of drift or a new
  axis the type system fails to gate. Future Claude sessions
  considering a `lib/contracts/` re-export wall must cite this ADR
  and explain what changed.

Docs that must be updated as part of accepting this ADR:

- [ ] `apps/frontend/CLAUDE.md` §12 — replace
      "`src/lib/api.ts` is the only file that issues `fetch()` calls"
      with the directory-shape wording in §3 above.
- [ ] `apps/frontend/src/lib/CLAUDE.md` "Contract", "Allowed imports",
      "Forbidden imports", and "Known callouts" — restate the
      single-fetch-boundary rule in terms of the `lib/api/` directory
      and the `_client.ts` internal helper. The
      `lib/voice/adapters/serverTts.ts` streaming exception stays
      called out verbatim.

Both updates land *before* Pass 1 of the code migration, so the
operating-context is in sync with the code at every intermediate
state.

## Alternatives considered

1. **Mirror `@labz/contracts` as a frontend re-export wall
   (`lib/contracts/<domain>.ts`).** Rejected by the Slot 0c audit:
   zero drift across 47 consumer files and 119 FE-declared types,
   no runtime to gate (the package ships type declarations only),
   no tree-shaking benefit (`import type` is erased), no naming
   collisions. The wall would add a maintenance burden per new
   contract symbol without protecting any invariant. This ADR
   keeps the `@labz/contracts` direct-import pattern.

2. **Single-pass split that deletes `lib/api.ts` immediately.**
   Rejected for diff-review ergonomics. The two-pass approach in §6
   lands a zero-risk rename first and isolates per-domain extraction
   into reviewable chunks. The end state is identical.

3. **Leave `lib/api.ts` as one file.** Rejected — the audit
   surfaced that the file is now too big to review in one sitting,
   and the 80-wrapper `api` object reads as a wall when a reviewer
   needs to find or audit a single endpoint. Domain-grouping is
   the cheap, reversible win.

4. **Split by HTTP verb (`get.ts`, `post.ts`, `delete.ts`).**
   Rejected — verbs don't correspond to anything a reader cares
   about. A reviewer auditing the Gmail send flow needs every
   verb under `/api/google/gmail/*` in one place, not scattered
   across three files.

5. **Co-locate the fetch helper for a domain inside that domain's
   feature folder (e.g. `components/google/api.ts`).** Rejected.
   `apps/frontend/src/lib/CLAUDE.md` "Forbidden imports" explicitly
   bans `src/lib/` → `src/components/` edges, and the single-fetch-
   boundary rule lives in `lib/`. Moving fetch out of `lib/` would
   require relocating the rule itself; the value is not worth the
   constitutional disruption.

## Open follow-ups

- After Pass 2 lands, audit whether any per-domain file has grown
  large enough to deserve a further per-resource split (e.g. is
  `google.ts` distinct enough between `gmail`, `calendar`, `drive`
  to justify three files?). This is **a follow-up audit, not a
  pre-commitment** — the domain boundary is the canonical level of
  organisation; finer splits should be evidence-driven.
- Slot 0c left `@labz/contracts` itself untouched. If a future
  diff-drift study finds real divergence between BE-emitted and
  FE-consumed contract shapes, the answer is to ship runtime
  schemas in `@labz/contracts` (e.g. zod schemas), not to mirror
  type-only re-exports in `lib/contracts/`. That is a separate
  ADR if and when the evidence appears.
- Investigate whether `lib/voice/adapters/serverTts.ts` can move
  inside `lib/api/voice.ts` once `request<T>` grows a streaming
  variant. This is *not* a requirement of this ADR — the
  `serverTts.ts` exception is documented and bounded — but it
  would shrink the FE's `fetch()`-issuing surface from "directory
  + one file" back to "directory" if pursued.
