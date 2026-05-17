# providers/ — Scoped Claude Operating Context

Inherits from [`../../CLAUDE.md`](../../CLAUDE.md) (backend) and the
root [`../../../../CLAUDE.md`](../../../../CLAUDE.md). Read those first.

## Contract

The integration-gateway layer. Each `*Provider` adapts exactly one
external vendor (Google, OpenAI, ElevenLabs, Plaid, Twilio, Greenhouse,
Lever, Ashby, …) behind a typed interface defined in the same folder.
A provider does HTTP + retry + auth-handshake + error-mapping + DTO
translation — and nothing else. It is the only place in the codebase
allowed to instantiate vendor SDKs or hit external hosts.

The allowlist of authorised OpenAI / ElevenLabs consumers in
[`../../CLAUDE.md` §Hard rule 2](../../CLAUDE.md) is binding. Adding a
new vendor or a new consumer of an existing one requires an ADR.

## Allowed imports

- Other providers in the same vendor folder (e.g. `google/oauth.ts`
  is consumed by `google/gmail-read.ts`).
- Typed contracts and shared error types from `@waz/contracts`.
- The future `lib/http/` shared fetch + retry seam.

## Forbidden imports

- `../services/` — a provider that imports a service is a layering
  bug; pass dependencies in via the constructor instead.
- `../routes/` — always.
- `../db/` — providers are stateless from the app's point of view.
  Persistence (token storage, idempotency keys, retry state) is
  owned by a service or a `*Store` injected by the service.

## Conventions

- One folder per vendor when surface area is non-trivial
  (`providers/google/`, `providers/jobs/`, `providers/banking/`,
  `providers/phone/`, `providers/social/`, `providers/health/`).
  A single-file provider is fine for narrow surfaces
  (`openai.ts`, `openai-speech.ts`, `openai-embeddings.ts`,
  `elevenlabs-speech.ts`).
- Class name is `FooProvider` and the file implements (or
  re-exports the implementor of) a sibling `FooProvider` interface
  — `LlmProvider`, `SpeechProvider`, `EmbeddingProvider`,
  `BankingProvider`, `PhoneProvider`, `JobProvider`,
  `SocialProvider`, `HealthProvider`.
- Vendor-shaped DTOs stay inside the provider folder. Public
  methods return contract-shaped objects from `@waz/contracts`.
- Intra-folder privates use the `_underscore.ts` prefix
  (`providers/jobs/_fetch.ts`).
- Errors thrown across the seam are typed (`OAuthUpstreamError`,
  domain-specific provider errors). Never throw raw `Error` for an
  upstream failure a service is expected to recover from.

## Common mistakes to avoid

- Logging request bodies, refresh tokens, or response payloads at
  any log level. Status, latency, and a sanitised error shape are
  the upper bound.
- Hard-coding the user's email / account / preferences inside a
  provider. The provider takes a connection / credential by
  argument and does not know who the principal is.
- Silently widening scope — adding a new Google API call or a new
  Plaid product is a scope change and needs the per-integration
  spec in [`../../../../docs/integrations/`](../../../../docs/integrations/)
  to be updated first.
