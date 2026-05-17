# apps/backend/src/services/

Service layer between the HTTP routes and the integration providers.
Every service:

- Authorizes each action via `services/permissions.ts:authorize`
  (root `CLAUDE.md` §5.2).
- Appends an audit entry on success and on failure
  (`docs/security/audit-logging.md`).
- Gates medium- and high-risk actions through
  `services/approvals.ts`.
- Translates provider shapes into the typed contracts in
  `@waz/contracts`.

## Service index

| Service | Owns | Owning ADR(s) | Key invariants |
|---------|------|---------------|-----------------|
| `permissions.ts` | Action catalog + `authorize()` outcome | §5 root | Unknown action ids throw; high-risk always requires approval |
| `audit.ts` | Append-only audit ring buffer | `docs/security/audit-logging.md` | Metadata-only; never raw payloads. In-memory today (ADR-0028 deferred) |
| `approvals.ts` | Issue + decide + sweep | `docs/risk-model/approval-gates.md` | TTL-bounded; standing approvals out of scope (ADR-0029 deferred) |
| `auth/` | Application sign-in (Google OAuth, allowlisted email) | ADR-0022 | Production refuses to boot with unsafe config |
| `chat.ts` + `prompts/chat.ts` + `identity.ts` | `/api/chat` foundation-test flow + per-request memory retrieval + deterministic direct identity answers | ADR-0003, ADR-0021, ADR-0031 | Waz is AI Wasif; persistent log is the system of record |
| `personal-context.ts` | Identity record + source readiness | ADR-0007 | Missing-integration ≠ missing-fact; surfaces typed readiness state |
| `google.ts` | OAuth lifecycle + read-only snippet/detail surfaces | ADR-0004, ADR-0009, ADR-0012 | Disconnected paths never 5xx |
| `google-mutations.ts` | Per-action prepare/execute for Gmail/Calendar/Drive/Docs/Contacts | ADR-0009 | prepare → approval → execute always audited; redaction rules per surface |
| `gmail-send.ts` | Gmail plain-text send | ADR-0006 | Body never appears in audit log |
| `gmail-draft.ts` + `prompts/gmail-draft.ts` | LLM-backed reply drafting | ADR-0011 | Drafts never auto-sent |
| `jobs.ts` + `jobs/*` | Listings, canonical dedup, candidate package, apply runner, dismissals, standing rules, optional LLM relevance rerank | ADR-0005, ADR-0010, ADR-0013, ADR-0014, ADR-0016, ADR-0017, ADR-0018, ADR-0037 | One attempt per canonical job (DB unique); idempotency-key support; LLM rerank is structured JSON with heuristic fallback |
| `captcha/` | ADR-0019 Band A solver gateway | ADR-0019 | Off by default; per-action allowlist; no challenge artifacts stored |
| `banking.ts` | Plaid/mock read-only surfaces | ADR-0008 | No money-movement surfaces; `_NoMoneyMovementSurfaces` type trip-wire |
| `phone.ts` | SMS context + outbound (mock/Twilio/mobile-bridge) | ADR-0001 phone item | Provider-specific; placeholders for unauthorized platforms |
| `health.ts` | Smartwatch / health metrics (mock + placeholder providers) | Spec-only | Placeholder providers return blocked state |
| `social.ts` | Instagram / X / YouTube read + draft + publish | Spec-only | Real publish blocked behind per-platform ADR |
| `voice.ts` | OpenAI TTS adapter | ADR-0020 | Audit metadata-only (textChars/audioBytes, never text or audio) |
| `weather.ts` | Open-Meteo current/forecast | ADR-0025 | Public API; no credentials; cached |
| `preferences.ts` | `user_preferences` key/value store | ADR-0015 | Last-write-wins; per-key shape validated by service caller |
| `integrations.ts` | `/api/integrations` descriptor view | (overview) | Config-derived; no live fetches |
| `orchestration.ts` | Active-widget orchestration metadata | ADR-0015 | Local-only; no external state |
| `memory/` | ADR-0021 persistent multi-layer memory | ADR-0021, ADR-0023, ADR-0024 | Source attribution; revocation propagates |

## Memory subdirectory

`services/memory/` is its own world (11 modules):

- `store.ts` — durable memory records (facts/preferences/notes/themes/relationships).
- `conversation.ts` — chat sessions + messages, 1-year retention by default.
- `extraction.ts` — opportunistic LLM extraction from chat turns.
- `summarizer.ts` — rolling per-session summary.
- `rollup.ts` — episodic → durable promotion of recurring themes.
- `drive-sync.ts` — prioritized Google Drive memory sync from the
  ADR-0028 path set.
- `gmail-sync.ts` — recent-inbox digest into memory.
- `widget-snapshots.ts` — last-known glanceable state per widget.
- `context-bootstrap.ts` — one-shot startup ingestion.
- `startup.ts` — assembles the `StartupContextResponse` bundle.
- `embed-backfill.ts` — fills semantic embeddings for older records.
- `scheduler.ts` — ADR-0024 in-process scheduler for Drive sync /
  rollup / summarizer.
- `_logger.ts` — shared `BackgroundLogger` seam consumed by every
  long-running memory service.

## Shared helpers (`_*`)

- `services/memory/_logger.ts` — `BackgroundLogger`,
  `noopBackgroundLogger`, `fromFastifyLogger`. Use this rather than
  redeclaring `info/warn/error` on each service.

Companion helpers elsewhere in the backend:

- `routes/_body.ts` — `jsonObject`, `stringField`, `optionalString`,
  `arrayField`, `requireString`, `requireObject` for typed body
  validation.
- `providers/jobs/_fetch.ts` — shared `fetchJson` for the Greenhouse,
  Lever, and Ashby providers (preserves the `cfg.fetchImpl` test
  seam).
