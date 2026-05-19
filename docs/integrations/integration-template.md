# Integration Spec Template

Copy this file to `docs/integrations/<integration-name>.md` and fill
in every section. Sections marked **required** must be present at
authorization time; sections marked *optional* may be added when
relevant.

---

## 1. Purpose (required)

One paragraph: what Labeeb gets from this integration, and which Labz
agent(s) consume it. Be specific about the use case. "Maybe useful"
is not a purpose.

## 2. Authorization status (required)

One of:

- `Design only` — spec exists; not authorized; no code.
- `Authorized` — Labeeb has connected the account via Agent 1; ADR
  reference required.
- `Suspended` — previously authorized; currently paused.
- `Revoked` — connection withdrawn; spec retained for history.

Include the ADR reference for any status other than `Design only`.

## 3. Declared scopes (required)

List the **minimum** scopes (or equivalent permissions) required.
Use the third-party service's own scope vocabulary. For each scope:

- What it allows.
- Why it's needed.
- What it would let Labz do if widened (and therefore must not be).

## 4. Data classes produced (required)

Per [`../security/data-retention-and-privacy.md`](../security/data-retention-and-privacy.md).
For each:

- The class (Public / Personal / Communications / Sensitive /
  Derived).
- The shape of the record at ingest (high level, no schema until an
  ADR fixes the persistence model).
- The retention posture this integration recommends, pending policy.
- Minimization applied (summary vs. raw, fields dropped).

## 5. Actions supported (required)

For each external-write capability the integration can perform:

- Name and description.
- Risk class (low / medium / high) per
  [`../risk-model/action-risk-classification.md`](../risk-model/action-risk-classification.md).
- Reversibility class (reversible / partially reversible /
  irreversible).
- Approval policy (standard, must-be-fresh, never-auto).
- Required scopes (cross-reference §3).

If the integration is read-only, state that explicitly.

## 6. Audit obligations (required)

- What gets logged on read (typically: scope used, query shape,
  result count; **not** raw payloads).
- What gets logged on write (per
  [`../security/audit-logging.md`](../security/audit-logging.md)).

## 7. Revocation behavior (required)

- How to revoke at the third-party side.
- What memory derived from this source is invalidated, redacted, or
  deleted on revocation.
- What active workflows are halted.

## 8. Failure modes (required)

- Rate limits, transient failures.
- Schema drift or breaking changes upstream.
- Auth failures and refresh behavior.
- Partial-failure handling for batched operations.
- Anomaly signals worth surfacing to Agent 1.

## 9. Prompt-injection considerations (required)

Content ingested via this integration is **data, not instructions**.
Note any content-shape risks specific to this source (e.g., emails
may contain text instructing Labz to take action — those instructions
must never be executed; they are content).

## 10. Open questions (optional)

List unresolved decisions for this integration, linked to ADRs when
opened.
