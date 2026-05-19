# Integrations — Scoped Claude Operating Context

Inherits from the root [`CLAUDE.md`](../../CLAUDE.md). Read it first.

## Scope of this directory

Specifications for every external account, service, or data source
that Labz is authorized to read from or act upon.

## Hard rules for integrations

1. **No integration is connected by default.** A spec in this
   directory describes *what an integration would look like* if
   Labeeb connects it. It does not authorize anything.
2. **Every integration declares minimum scopes** and rejects scope
   expansion without a new explicit authorization.
3. **Every integration goes through Agent 1** for credential access
   and authorization checks. Direct third-party calls outside that
   path are bugs.
4. **No integration writes to durable memory directly.** It produces
   attributed records that Agent 2 ingests under the relevant data
   class.
5. **Every action an integration can perform is risk-classified.**
   No "convenience" actions outside the risk model.
6. **Every integration is revocable.** Revocation propagates to
   memory and active workflows.
7. **No fixtures derived from real Labeeb data in this repository.**
   When examples are useful, build them from invented, clearly
   non-real data — and label it as such.

## Rules for editing integration specs

- Use the [integration template](./integration-template.md) for every
  new spec.
- Every spec must list: purpose, declared scopes, data classes
  produced, actions supported (with risk class), failure modes,
  revocation behavior.
- A spec without an explicit, ADR-backed authorization to implement
  is design-only. Do not write integration code based on a spec that
  has not been authorized.
