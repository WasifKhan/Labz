# ADR-0027 — Decompose `GoogleService` and `GoogleMutationsService` by Google surface

- **Status:** Accepted
- **Date:** 2026-05-15
- **Owner:** product-architect (proposed); backend-engineer (implementation owner)

## Context

Two service files in `apps/backend/src/services/` have grown into
unreadable single-class monoliths:

- `services/google.ts` — 2,219 LoC. One `GoogleService` class
  spans lines 76–2070. The class handles identity caching, OAuth
  flow (auth URL, callback, disconnect, status, env-bootstrap),
  read-only Gmail surface (recent / detail / attachment / mark-read
  / memory ingest), read-only Calendar surface (upcoming), and
  read-only Drive surface (recent / folder listing / text content /
  resume-candidate detection / confirmation lookup). Below the class
  sit ~150 LoC of file-local helpers plus `GoogleAccountMismatchError`.
- `services/google-mutations.ts` — 2,550 LoC. One
  `GoogleMutationsService` class plus ~360 LoC of bottom-of-file
  helpers (preview rendering, sanitization, permission diffs, contact
  diffs).

Concrete pain that prompted this ADR:

1. **Reviewability.** A 2k-LoC class diff is unreviewable in
   practice. Every change to the Drive read path requires opening a
   file that also defines Gmail send-mail and Calendar mutation
   logic.
2. **Pinning logic is duplicated by call site, not by surface.** The
   identity-pinning method `ensureAllowedIdentity` (per
   [ADR-0007](./0007-labeeb-first-identity.md), required by the
   "Google context boot requirement" memory) is invoked from 6
   different methods of `GoogleService` (lines 143, 404, 516, 632,
   1832, 1891). When the pinning contract changes, every read
   surface has to be re-audited.
3. **Test surface area scales with class size.** `test/google.test.ts`
   bundles unrelated concerns. A failure in one block has historically
   been mis-attributed to the others.
4. **Anti-invention rule (root §6).** The pre-existing audit bullet
   that proposed §3.1/§3.2 splits is not committed anywhere in the
   repo; without an ADR, any "split" carries invented architectural
   structure. This ADR records the structure explicitly so subsequent
   implementation isn't invention.

Two prior deferral memory entries claimed phantom blockers ("8
ensureAllowedIdentity tests failing", "Phase 1 `assertAllow` /
`auditAction` helpers must land first"). The pinning tests in fact
pass (512/512 in the backend suite, 2026-05-15), and the named
"Phase 1" helpers do not exist anywhere in the codebase. The real
blocker that justified deferral — a dirty working tree of ~96
files — has since cleared. Both deferral memories have been
deleted.

## Decision

Decompose `GoogleService` and `GoogleMutationsService` by **Google
surface**, with a **facade** preserving the existing public API.

### Target layout for `services/google/`

```
apps/backend/src/services/google/
├── index.ts          — `GoogleService` facade. Re-exports the public class
│                        already imported by `routes/google.ts`,
│                        `services/integrations.ts`, `services/memory/*`,
│                        etc. The facade composes the sub-services and
│                        owns the shared identity cache.
├── identity.ts       — `GoogleIdentityService` — `ensureAllowedIdentity`,
│                        cached identity, `GoogleAccountMismatchError`.
│                        Single source of truth for the §16 Labeeb-only
│                        pin.
├── oauth.ts          — `GoogleOAuthFlowService` — `createAuthorizationUrl`,
│                        `handleCallback`, `disconnect`, `status`,
│                        `ensureBootstrapped`. Holds the OAuthClient.
├── gmail-read.ts     — `GoogleGmailReadService` — `gmailRecent`,
│                        `gmailMessageDetail`, `gmailAttachment`,
│                        `markGmailMessageRead`, `listGmailMessagesForMemory`,
│                        `findRecentConfirmation`.
│                        (`markGmailMessageRead` is a write at the API
│                        level but stays here because it scopes to the
│                        Gmail read flows and the existing label-modify
│                        scope, not to outbound communication.)
├── calendar-read.ts  — `GoogleCalendarReadService` — `calendarUpcoming`.
├── drive-read.ts     — `GoogleDriveReadService` — `driveRecent`,
│                        `listFolderFilesForMemory`,
│                        `fetchDriveTextForMemory`, `findResumeCandidates`.
└── helpers.ts        — `actorSurface`, `pickPreviewKind`,
                         `toCalendarEventDetail`, `findMeetingLink`,
                         `errorSummary`, `humanReason`, the snippet
                         envelope type. Pure functions only.
```

### Target layout for `services/google-mutations/`

```
apps/backend/src/services/google-mutations/
├── index.ts                — `GoogleMutationsService` facade. Same
│                              public surface as today.
├── gmail-send.ts           — Gmail send prepare/execute path.
├── drive-permissions.ts    — Drive permission changes (`sanitizePermission`,
│                              `computeLinkShareTransition`, etc.).
├── calendar-mutations.ts   — Calendar create/modify
│                              (`classifyCalendarModifyAction`,
│                              `summarizeCalendarChange`,
│                              `renderCalendarPreview`).
├── docs-edits.ts           — Docs edit requests (`summarizeDocsRequests`).
├── contacts-mutations.ts   — Contacts CRUD (`normalizeAttendee`,
│                              `sanitizeContactEmails/Phones/Orgs`,
│                              `diffContactFields`, `renderContactPreview`).
└── helpers.ts              — Cross-surface helpers: `toEnvelope`,
                               `actorSurface`, `stringOr`, hashing,
                               body decoding, canonicalization.
```

### Shared state and dependency wiring

The facade in each `index.ts` owns:

- The configured `AppConfig` slice for `google` and `auth`.
- The `AuditLog` and `ApprovalsService`.
- The `TokenStore` and `GoogleOAuthClient`.
- The mutable identity cache (`cachedIdentity`), so all read sub-services
  see the same pinned identity without re-fetching `userinfo`.

Sub-services receive these via constructor injection. The identity
cache is **owned by the facade**, not by `GoogleIdentityService`;
`GoogleIdentityService` exposes pure functions (`pin`, `clearOnMismatch`,
`compareToAllowedEmail`) that the facade calls and whose results it
caches. This avoids two sub-services racing to repopulate the cache
when both call `ensureAllowedIdentity` at the same time.

### Public API compatibility

Every external import of `GoogleService` from
`apps/backend/src/services/google.js` must continue to resolve.

The plan:

1. Replace `services/google.ts` with a 1-line re-export module:
   `export * from "./google/index.js";` (alternatively keep the file
   entirely as the facade and put internals in `./google/...`).
2. Apply the same pattern to `services/google-mutations.ts`.
3. All current call sites (`routes/google.ts`, `services/integrations.ts`,
   `services/jobs/*`, `services/memory/gmail-sync.ts`,
   `services/memory/drive-sync.ts`, `services/memory/context-bootstrap.ts`,
   `services/chat.ts`, `services/orchestration.ts`, `server.ts`) keep
   the same import path. No call-site edits required for the rename
   step.
4. Method names on the facade match today's `GoogleService` /
   `GoogleMutationsService` methods exactly. The facade delegates
   to the appropriate sub-service.

### Scope boundaries — what this ADR does NOT change

- No change to public method signatures.
- No change to OAuth scopes (still ADR-0009 §1).
- No change to the identity-pin contract (still ADR-0007 / §16 of the
  Google context boot requirement).
- No change to audit-event names — sub-services log the same
  `google.*` action classes as today.
- No change to approval gates or risk classifications.
- No change to `runtime/` or `packages/contracts/`.

## Consequences

### Updates required before this ADR can move to `Accepted`

- `docs/integrations/google.md` — note the internal decomposition in
  the implementation section. Public surface remains as documented.
- `apps/backend/CLAUDE.md` — point readers at `services/google/` and
  `services/google-mutations/` directory structure rather than the
  monolithic files.
- No update needed to `docs/agents/*` (agent specs are surface-level,
  not implementation).

### What gets harder

- **Cross-surface refactors.** A change that needs to thread a new
  parameter through every read path now touches several files instead
  of one. Mitigation: keep cross-cutting concerns in the facade or in
  `helpers.ts`.
- **Identity-cache reasoning.** A bug in the cache now has more files
  to inspect. Mitigation: the cache lives only in the facade; sub-services
  see immutable identity values.
- **Initial PR.** Even a clean decomposition produces a large diff
  (≈ 4.8k LoC moved). Mitigation: land the two services as two
  separate commits; reviewer can run `git diff -M` for rename detection.

### What gets easier

- Per-surface ownership in code review.
- The pinning method has exactly one home.
- Failure attribution in `test/google.test.ts` — tests can be split
  into `test/google/*.test.ts` files matching the sub-service shape
  (this is a follow-up, not part of the initial implementation).
- The "google.ts split deferred" memory class never gets recreated
  under a new name, because the structure is now recorded here.

### Risk

- Medium. Touches read paths that boot Labeeb's Google context
  (root §16, ADR-0021). A bug in the facade wiring could surface as
  "no personal context" — exactly the failure mode the Google context
  boot requirement memory warns against.
- Mitigation: implementation lands behind the existing
  `test/google.test.ts` suite (currently green), and adds at least
  one new test per sub-service confirming the pin is shared across
  surfaces (one identity fetch shared by Gmail + Drive + Calendar
  reads).

## Alternatives considered

- **A. Helpers-only extraction.** Move only the bottom-of-file pure
  helpers and the error class out. Service classes stay as one file.
  Rejected: doesn't address the 2k-LoC class itself, leaves identity
  pinning duplicated across surfaces, doesn't satisfy what the audit
  bullet was clearly aiming at. The helpers extraction happens
  anyway as part of B (the `helpers.ts` files).

- **B. Surface-based decomposition with a facade.** Chosen above.

- **C. By-action decomposition.** One class per method
  (`GmailRecentAction`, `DriveRecentAction`, …). Rejected: file
  explosion (~30+ files), each ~50–100 LoC, with substantial
  ceremony per file. Doesn't match how the rest of `services/` is
  organized (one service per surface, not one class per method).

- **D. Keep monolithic, accept the size.** Rejected: the 2k-LoC class
  is already a documented pain point and the pinning method's six call
  sites in a single class is the kind of thing that grows new
  regressions on every change.

- **E. Move sub-services to `apps/backend/src/providers/google/`
  next to the OAuth client.** Rejected: `providers/` is for thin
  HTTP/SDK wrappers; `services/` is for orchestration that combines
  providers with audit, approvals, and config. The decomposition
  stays in `services/`.

## Open follow-ups

1. **Implementation in a separate session.** This ADR's status moves
   to `Accepted` only after the implementation PR lands green. The
   implementation must:
   - Produce two commits (one per service), not one mega-commit.
   - Pass the existing `test/google.test.ts` suite without changes
     to the test file (modulo any new sub-service-shared-identity
     test added during implementation).
   - Pass the existing `test/google-mutations.test.ts` suite (if
     present — to be confirmed).
   - Update `apps/backend/CLAUDE.md` and `docs/integrations/google.md`
     in the same PR.

2. **Test re-org as a follow-up.** Splitting `test/google.test.ts`
   into per-sub-service test files is a separate, smaller ADR-less
   refactor that should land after this one and after the test suite
   has stabilized for one merge cycle.

3. **`packages/contracts` audit.** Confirm that no contract types
   are co-defined inside `services/google.ts` or
   `services/google-mutations.ts`. If any are, they move to
   `packages/contracts/src/google.ts` as part of this work — flagged
   for the implementation session.

4. **`google.test.ts` runner mismatch.** The project test runner is
   `node --test` (per `apps/backend/package.json`), not vitest.
   Reviewers and future Claude sessions should not invoke
   `npx vitest run ...` against these files; it will report
   "No test suite found" while the tests in fact pass. This is not
   part of this ADR but is noted here because it directly caused the
   false deferral that motivated this decomposition.

## Amendment 2026-05-16 — Shim files removed

**Status:** Accepted (in-session by Labeeb, 2026-05-16).

### Decision

The two one-line re-export shim files introduced by the original ADR-0027
implementation are **deleted**:

- `apps/backend/src/services/google.ts` (was `export * from "./google/index.js";`)
- `apps/backend/src/services/google-mutations.ts` (was `export * from "./google-mutations/index.js";`)

All consumers import directly from the corresponding directory:

- `from "../services/google/index.js"` (or `./services/google/index.js`)
- `from "../services/google-mutations/index.js"` (or `./services/google-mutations/index.js"`)

This collapses the directory-with-`index.ts` + sibling-shim-file pair
into a single canonical entry point per surface, removing the
"two paths resolve to the same module" footgun that made the layout
ambiguous in code review.

### General convention adopted

The pattern established here now governs every
`services/<name>.ts` + `services/<name>/` collision in
`apps/backend/src/services/`:

> When a service grows from a single file into a folder, the folder's
> `index.ts` is the **only** public entry point. There is no sibling
> `<name>.ts` re-export shim. Existing shims are deleted; new
> decompositions land directly as `<name>/index.ts` with consumers
> importing the folder path.

This is purely a structural / readability rule. It does **not**
weaken any safety, permissioning, or audit rule in root `CLAUDE.md`
§5 or §12. The public method names on `GoogleService` and
`GoogleMutationsService`, the shared identity cache, the OAuth-
scope inventory, the approval gates, and the audit-event names are
all unchanged. ADR-0009, ADR-0007, ADR-0028, and ADR-0022 remain
authoritative for their respective contracts.

### Import sites that migrate

Grep on 2026-05-16 across `apps/backend/src` and `apps/backend/test`
finds **6 import sites** of the two shim paths (excluding the shim
files themselves and the legitimate intra-directory imports under
`services/google/` and `services/google-mutations/`):

| File                                                            | Symbol imported            | Old path                                | New path                                       |
|-----------------------------------------------------------------|----------------------------|-----------------------------------------|------------------------------------------------|
| `apps/backend/src/server.ts:37`                                 | `GoogleService`            | `./services/google.js`                  | `./services/google/index.js`                   |
| `apps/backend/test/google.test.ts:13`                           | `GoogleService`            | `../src/services/google.js`             | `../src/services/google/index.js`              |
| `apps/backend/test/chat-router.test.ts:17`                      | `type GoogleService`       | `../src/services/google.js`             | `../src/services/google/index.js`              |
| `apps/backend/test/adr-0011-draft-suggest.test.ts:278`          | `GoogleService`            | `../src/services/google.js`             | `../src/services/google/index.js`              |
| `apps/backend/test/adr-0015-orchestration-preferences.test.ts:23` | `GoogleService`            | `../src/services/google.js`             | `../src/services/google/index.js`              |
| `apps/backend/test/adr-0009-approval-and-audit.test.ts:1122`    | `classifyCalendarModifyAction` | `../src/services/google-mutations.js` | `../src/services/google-mutations/index.js`   |

(The `dist/` build output also references the shim path but is
regenerated on every build and is not edited by hand.)

The implementation PR that executes this amendment must:

1. Delete the two shim files.
2. Update the six import sites above.
3. Update `apps/backend/CLAUDE.md` §11 (see "Consequences" below).
4. Pass the existing backend test suite (`node --test`) with no
   logic changes — type-check failures here would indicate a stale
   build cache, not a real regression.

### Consequences

- `apps/backend/CLAUDE.md` §11 is updated in the same PR. The
  language "import-compatible re-export shims" no longer applies;
  the new text names the canonical entry points
  (`src/services/google/index.ts` and
  `src/services/google-mutations/index.ts`) and forbids re-introducing
  sibling shim files.
- No change to `docs/integrations/google.md` — the public surface
  is unchanged; only the path of the canonical entry moves.
- No change to root `CLAUDE.md`. The constitutional rules in §5
  and §12 are untouched.
- Subsequent decompositions in `apps/backend/src/services/` (e.g.,
  if `chat.ts` or `jobs.ts` ever splits into a folder) follow the
  same "folder with `index.ts`, no sibling shim" rule by default
  and do not require a new ADR to do so. **Note (2026-05-17):**
  the structural refactor of that date adopted a second acceptable
  shape — sibling-file façade re-exporting from a folder
  (`services/jobs.ts` + `services/jobs/…`,
  `services/permissions.ts` + `services/permissions/…`,
  `services/memory/store.ts` + `services/memory/store-*.ts`,
  etc.). The two ADR-0027 shims remain deleted; the broader
  pattern is documented in `apps/backend/CLAUDE.md` §11.

### What this amendment does NOT do

- It does not re-open the decomposition decision in §"Decision" above.
  The surface split, facade pattern, shared identity cache, and audit-
  event naming are all unchanged.
- It does not authorise any new outbound action, integration, or
  scope.
- It does not change the public method names on either facade. Every
  caller migrates by path, not by symbol.
