# integrations/google/

Future home for the Google connector once the runtime's Identity /
Permissioning agent and integration gateway exist (per
[`../CLAUDE.md`](../CLAUDE.md) and root `CLAUDE.md` §3).

## Where the code actually lives today

The connector code for the foundation slice lives under the
backend, mirroring the OpenAI precedent from ADR-0003:

- `apps/backend/src/providers/google/` — OAuth client, token store,
  surface clients (Gmail / Calendar / Drive).
- `apps/backend/src/services/google.ts` — backend-side wiring,
  audit-log appends, action-class enforcement.
- `apps/backend/src/routes/google.ts` — HTTP surface.

This arrangement matches the foundation-slice rule that backend
code may host the provider seam temporarily; the runtime gateway
takes over once it exists. The seam — the `GoogleConnector`
interface in `apps/backend/src/providers/google/index.ts` — is the
swap point.

## Authorization

This integration is authorized per
[`../../docs/adr/0004-google-oauth-foundation.md`](../../docs/adr/0004-google-oauth-foundation.md).

It is **read-only**. See
[`../../docs/integrations/google.md`](../../docs/integrations/google.md)
for the spec.

## Move plan

When the runtime gateway lands:

1. Move `apps/backend/src/providers/google/*` here (preserve the
   public interface).
2. Make the backend depend on the runtime gateway rather than
   importing this directory directly.
3. Move the token store behind the secrets-backend agreed upon in
   the corresponding ADR.
