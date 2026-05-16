# integrations/

Future home for third-party connector code, once an ADR fixes a
runtime-as-its-own-process split. **Empty today** — the working
connector code lives under
[`../apps/backend/src/providers/`](../apps/backend/src/providers/).

## Two distinct directories

| Directory                                              | What it contains                                                                |
|--------------------------------------------------------|----------------------------------------------------------------------------------|
| [`../docs/integrations/`](../docs/integrations/)       | Integration **specs and policies** (template, scope/data/action/risk per source). |
| This directory (`integrations/`)                       | **Future** home for connector implementation code, per the original ADR-0001 split. Not used today. |
| [`../apps/backend/src/providers/`](../apps/backend/src/providers/) | **Implementation code** for every authorized connector today (Google, Plaid, Twilio, mobile-bridge, OpenAI, job-board providers, social/health placeholders). |

Per scoped `apps/backend/CLAUDE.md`: until `runtime/` is implemented, the
backend IS the integration gateway. New provider work lands under
`apps/backend/src/providers/<name>/` and the per-domain service
(`apps/backend/src/services/<domain>.ts`) wires it up with audit +
approvals + permission checks.

## Activation gate (unchanged)

For each integration:

1. A spec exists in [`../docs/integrations/<name>.md`](../docs/integrations/).
2. An ADR under [`../docs/adr/`](../docs/adr/) records the
   authorization, with the spec's status set to `Authorized`.
3. The connector code (currently under `apps/backend/src/providers/`)
   goes through the `services/permissions.ts:authorize` gate and emits
   audit entries on success and failure.

A connector cannot land anywhere without both halves (spec + ADR).

See [`./CLAUDE.md`](./CLAUDE.md) for the operating rules.
