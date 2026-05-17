# apps/backend/

Waz's first-party HTTP API. Stack fixed by [ADR-0002](../../docs/adr/0002-foundation-stack.md):
**Node.js 20 + TypeScript 5 + Fastify 4.** LLM provider for the
foundation-test chat fixed by [ADR-0003](../../docs/adr/0003-openai-foundation-test.md).

## Status — foundation slice

### What exists

| Endpoint | Method | Purpose | Risk class |
|---|---|---|---|
| `/health` | GET | Process health (uptime, version, timestamp) | n/a |
| `/ready` | GET | Readiness probe; trivially returns 200 in the foundation slice | n/a |
| `/api/status` | GET | Reports the 7 subsystem layers (`auth`, `integrations`, `orchestration`, `persistence`, `llm`, `audit`, `approvals`) | n/a |
| `/api/chat` | POST | Server-side OpenAI call with the checked-in safety system prompt. Returns content + usage + `auditId`. | **low** |
| `/api/integrations` | GET | Lists known integrations and their authorization state | **low** |
| `/api/approvals` | GET | All approval records (pending + decided + expired) | **low** |
| `/api/approvals/pending` | GET | Pending approvals only | **low** |
| `/api/approvals/:id/decision` | POST | Grant or deny a pending approval; produces an audit entry | **low** |
| `/api/audit` | GET | Read the audit ring buffer (filterable by actor/action prefix) | **low** |
| `/api/google/status` | GET | Google OAuth connection state + granted scopes + identity (read-only) | **low** |
| `/api/google/auth/url` | GET | Build a Google OAuth consent URL with a single-use state nonce | **low** |
| `/api/google/auth/callback` | GET | OAuth callback. Exchanges code → tokens, persists, redirects | **low** |
| `/api/google/disconnect` | POST | Delete locally-stored Google tokens; best-effort upstream revoke | **low** |
| `/api/google/gmail/recent` | GET | Up to 5 most recent Gmail inbox snippets (read-only, minimised) | **low** |
| `/api/google/calendar/upcoming` | GET | Up to 5 upcoming Calendar events on the primary calendar (read-only) | **low** |
| `/api/google/drive/recent` | GET | Up to 5 most recently modified Drive files (metadata only) | **low** |

Every response (including errors) carries a correlated `requestId` matching the structured log.

### What does NOT exist

- No endpoint performs an external side effect on Wasif's accounts. Future endpoints that send mail, change calendars, post publicly, apply to jobs, or delete data **must** go through `/api/approvals` and the audit log (root `CLAUDE.md` §12, [`docs/risk-model/action-risk-classification.md`](../../docs/risk-model/action-risk-classification.md)).
- No durable audit log. The in-memory ring buffer is the foundation-slice implementation; `audit.isDurable()` returns `false` and `/api/status` reports the audit layer as `stub`. Swap point: `services/audit.ts` → `AuditLog` interface.
- No durable approval queue. Same shape: `services/approvals.ts` → `ApprovalsService` interface.
- No tool-use / function-calling for the LLM. The system prompt explicitly tells the model it has no tools.

## Service / provider structure

```
src/
  config.ts              — env loading + redaction
  errors.ts              — typed errors → ErrorEnvelope
  server.ts              — Fastify wiring, error handler, service construction
  providers/
    openai.ts            — LlmProvider interface + OpenAI implementation
    google/              — Google connector seam (ADR-0004)
      index.ts           — Public surface (token store + OAuth client + clients)
      oauth-client.ts    — OAuth code/refresh/revoke + state-nonce store
      token-store.ts     — File-backed token persistence (0600), in-memory variant
      scopes.ts          — Authorized scope catalog + widening validator
      surfaces.ts        — Read-only Gmail / Calendar / Drive clients
  services/
    audit.ts             — AuditLog interface + InMemoryAuditLog
    permissions.ts       — Principal model + static action catalog + authorize()
    approvals.ts         — ApprovalsService interface + in-memory impl with TTL
    chat.ts              — ChatService: validates, authorizes, audits, calls provider
    prompts/             — LLM system-prompt builders (chat.ts, gmail-draft.ts)
    google.ts            — GoogleService: OAuth lifecycle + snippet endpoints + audit
    integrations.ts      — IntegrationsRegistry (read-only descriptors)
    orchestration.ts     — Stub agent registry (5 runtime agents declared)
  routes/                — Thin handlers; logic lives in services/
test/
  smoke.test.ts          — node:test in-process boot via app.inject()
  google.test.ts         — Google route smoke (not-configured + configured/disconnected)
  google-connector.test.ts — OAuth client + token store + surface clients (mocked fetch)
  jobs.test.ts           — Jobs routes: listings / detail / prepare / approval-gated submit
```

Conventions:

- **Routes are thin.** They parse inputs, call a service, and return the typed response.
- **Services own business logic and audit.**
- **Providers own external integrations.** No service imports a vendor SDK directly.
- **Schemas / models** live in [`packages/contracts/`](../../packages/contracts/). The frontend and backend share them.

## Permission / approval / audit guarantees

These are not advisory — they are checked at every action site:

1. **Every action is risk-classified before it runs.** `services/permissions.ts` holds the static action catalog. Unknown action ids throw. Adding an action class to a route requires adding it to the catalog first (root `CLAUDE.md` §5.2).
2. **High-risk actions always require fresh per-action approval.** Caching is forbidden ([`docs/risk-model/approval-gates.md`](../../docs/risk-model/approval-gates.md) §7).
3. **Standing approvals are limited to medium-risk.** Not implemented in the foundation slice.
4. **Every action — success or failure — appends an audit entry.** Failures appended before the error propagates.
5. **Secrets stay server-side.** The OpenAI key is read in `providers/openai.ts` and lives in the closure of one provider instance. It is never logged, never returned in any response, never sent to the frontend.

## Future security hardening (clearly marked in code)

Each item below is annotated with `// FUTURE:` at the relevant file.

- **Durable audit storage + tamper-evidence** — `services/audit.ts`. Requires ADR for deferred-item #11.
- **Durable approval queue + push routing** — `services/approvals.ts`. Approval surface ADR.
- **Secrets backend** — currently the backend reads `.env` directly. The runtime's Identity / Permissioning agent will own credential fetch (root `CLAUDE.md` §5.1).
- **Authn at the HTTP edge** — the foundation slice has no session layer. All requests are treated as the local user `wasif`. A real session model lands with the Identity agent.
- **Schema validation at the boundary** — request bodies are spot-checked. A schema library (e.g. `zod`, `typebox`) should land alongside contract validation.
- **Rate-limiting** — none. `@fastify/rate-limit` or equivalent is appropriate before the backend faces the open internet.

## Development

```sh
# from repo root — full Docker stack
./scripts/Waz

# or host-side
cd apps/backend
npm install
npm run dev       # tsx watch
npm test          # node:test smoke suite (in-process, no real ports)
npm run build && npm start
```

## Environment variables

See [`../../.env.example`](../../.env.example) for the canonical list.

| Var | Default | Notes |
|---|---|---|
| `NODE_ENV` | `development` | `development` / `production` / `test` |
| `BACKEND_HOST` | `0.0.0.0` | Bind host |
| `BACKEND_PORT` | `4000` | Bind port |
| `BACKEND_CORS_ORIGINS` | `http://localhost:5173` | Comma-separated allowed origins |
| `DATABASE_URL` | unset | Postgres placeholder; no schema yet |
| `OPENAI_API_KEY` | unset | Required for `/api/chat`. Missing → 503. |
| `OPENAI_MODEL` | `gpt-4o-mini` | Default model id |
| `OPENAI_MAX_OUTPUT_TOKENS` | `512` | Hard cap |
| `OPENAI_TIMEOUT_MS` | `30000` | Per-request timeout |
| `AUDIT_BUFFER_SIZE` | `1000` | In-memory ring buffer capacity |
| `APPROVAL_DEFAULT_TTL_SECONDS` | `900` | Per-approval TTL |
| `GOOGLE_CLIENT_ID` | unset | Google OAuth client id. Set to enable `/api/google/*`. |
| `GOOGLE_CLIENT_SECRET` | unset | Google OAuth client secret. Read server-side only. |
| `GOOGLE_REDIRECT_URI` | `http://localhost:4000/api/google/auth/callback` | Must match a registered redirect URI on the OAuth client. |
| `GOOGLE_REFRESH_TOKEN` | unset | Optional bootstrap. Seeds the token store on first boot. |
| `GOOGLE_TOKEN_PATH` | `data/google-tokens.json` | Where Google tokens are persisted, mode 0600. Local-only. |
| `GOOGLE_SUCCESS_REDIRECT_URL` | `http://localhost:5173/?google=connected` | OAuth-callback success redirect. |
| `GOOGLE_FAILURE_REDIRECT_URL` | `http://localhost:5173/?google=error` | OAuth-callback failure redirect. |
| `WAZ_ALLOWED_EMAIL` | `wasif.k1112@gmail.com` in local `.env` | The only Google identity Waz accepts for both app sign-in and Google API context. A Gmail/Drive token for any other account is cleared and reported as an error. |
| `WAZ_DRIVE_TRUTH_OBJECTIVE_FOLDER_ID` / `WAZ_DRIVE_TRUTH_SUBJECTIVE_FOLDER_ID` / `WAZ_DRIVE_DIARY_FOLDER_ID` | unset | Drive folders indexed into durable memory at startup. Leave blank only when that context source should explicitly show as not configured. |

## Connecting Google (ADR-0004)

The full setup steps live in [`../../docs/integrations/google-setup.md`](../../docs/integrations/google-setup.md).
The short version:

1. Create a Google Cloud project; enable Gmail API, Calendar API, Drive API.
2. Create an OAuth client (type **Web application**), register
   `http://localhost:4000/api/google/auth/callback` as a redirect URI,
   and set `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` in `.env`.
3. Start the backend and visit
   [http://localhost:4000/api/google/auth/url](http://localhost:4000/api/google/auth/url)
   to obtain the consent URL, then open it in your browser. Google
   redirects back, the backend stores tokens under `data/google-tokens.json`.
4. The callback verifies the connected account is `WAZ_ALLOWED_EMAIL`
   (`wasif.k1112@gmail.com` locally). If a different Google account
   is selected, Waz clears the token and asks for consent again.
5. The home page's Gmail / Calendar / Drive panels now show real read-only
   snippets. Startup also runs the personal-context bootstrap:
   Gmail is indexed from recent message bodies, and Drive truth/diary
   folders are indexed when the three `WAZ_DRIVE_*_FOLDER_ID` values
   are configured. Click **Disconnect** to clear tokens.

After changing Google scopes, deleting `data/google-tokens.json`, or
seeing an account-mismatch / scope-missing status, re-run the consent
flow from `/api/google/auth/url`.

See [`./CLAUDE.md`](./CLAUDE.md) for operating rules.
