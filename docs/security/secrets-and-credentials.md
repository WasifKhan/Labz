# Secrets and Credentials

## 1. Hard rules

- **No secrets in the repository.** Ever. Not in code, docs, fixtures,
  tests, examples, commit messages, or CI configuration.
- **No secrets in memory beyond their need.** Tokens are fetched at
  use, not cached unbounded.
- **No secrets in audit-log payloads.** The log records that an
  action used a credential, never the credential itself. Reference
  by id, never by value.
- **No secrets in prompts to LLMs.** If a downstream call requires a
  credential, it is invoked outside the prompt path.
- **No secrets in logs of any kind.** Implementations must scrub or
  refuse to log known credential shapes.

## 2. Credential lifecycle

Every credential has a lifecycle that Agent 1 manages:

1. **Issuance** — granted via the relevant authorization flow with the
   narrowest scope that satisfies the integration's declared needs.
2. **Storage** — held in a dedicated secrets backend, never the source
   tree, never a plaintext file in a shared location. The backend
   itself is an open question (ADR required).
3. **Access** — fetched by Agent 1 only, on behalf of a specific,
   authorized request, and passed to the integration gateway without
   ever crossing other agents.
4. **Rotation** — on a defined cadence per credential class, and on
   demand. Rotation failures block dependent actions; they do not
   silently degrade.
5. **Revocation** — immediate, with propagation to memory, scheduled
   jobs, drafts, and active workflows.

## 3. Scopes

- Every integration spec declares the **scopes it needs** and the
  **scopes it does not need**.
- Granting a scope is an explicit user act, recorded in the audit log.
- Scope upgrades are new authorization events; they are never implicit.
- If an action requires a scope the current connection lacks, the
  action **fails closed**. It does not silently request the missing
  scope.

## 4. Anti-patterns (forbidden)

- `.env` files committed to the repo.
- Long-lived "master" tokens shared across integrations.
- Scopes granted "to be safe" beyond what an integration requires.
- Cached refresh tokens used past their declared lifetime.
- "Test" credentials that work in production.
- Hard-coded fallback credentials for "convenience".

## 5. Open questions

- Secrets backend (system keychain, dedicated vault product, cloud
  KMS, encrypted local store). ADR required.
- Whether different secret classes live in different backends (e.g.,
  payment-related secrets in a stricter vault).
- Step-up authentication on secret access for high-risk classes.
- How rotation cadence is encoded per credential class.
