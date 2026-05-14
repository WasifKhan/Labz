# integrations/banking/

Future home for the banking connector (CIBC via Plaid, with the
Flinks slot reserved) once the runtime's Identity / Permissioning
agent and integration gateway exist (per
[`../CLAUDE.md`](../CLAUDE.md) and root `CLAUDE.md` §3).

## Where the code actually lives today

The connector code for the foundation slice lives under the
backend, mirroring the Google / OpenAI precedent:

- `apps/backend/src/providers/banking/` — provider abstraction +
  the Plaid implementation + the mock provider for tests.
- `apps/backend/src/services/banking.ts` — backend-side wiring,
  audit-log appends, action-class enforcement, data minimisation,
  the `_NoMoneyMovementSurfaces` type-level trip-wire.
- `apps/backend/src/routes/banking.ts` — HTTP surface
  (`GET` only).

This arrangement matches the foundation-slice rule that backend
code may host the provider seam temporarily; the runtime gateway
takes over once it exists. The seam — the `BankingProvider`
interface in
`apps/backend/src/providers/banking/types.ts` — is the swap point.

## Authorization

This integration is authorized per
[`../../docs/adr/0008-banking-foundation.md`](../../docs/adr/0008-banking-foundation.md).

It is **read-only**. Money movement (transfers, bill payments,
EFT/ACH, card payments, Interac e-Transfer, investment trades,
loan actions) is **not** authorized and is blocked at the
architecture level — not just at the route level. See
[`../../docs/integrations/banking.md`](../../docs/integrations/banking.md)
for the spec.

## Move plan

When the runtime gateway lands:

1. Move `apps/backend/src/providers/banking/*` here (preserve the
   public interface).
2. Make the backend depend on the runtime gateway rather than
   importing this directory directly.
3. Move `PLAID_ACCESS_TOKEN` behind the secrets-backend agreed upon
   in ADR-0001 item #6. This is a **prerequisite** for treating the
   banking integration as production-grade.
