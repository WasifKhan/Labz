# integrations/

Code for third-party connectors. **Empty.** No integration is
authorized at initialization.

## Two distinct directories

| Directory                                              | What it contains                                                                |
|--------------------------------------------------------|----------------------------------------------------------------------------------|
| [`../docs/integrations/`](../docs/integrations/)       | Integration **specs and policies** (template, scope/data/action/risk per source). |
| This directory (`integrations/`)                       | **Implementation code** for connectors whose specs are written *and* whose ADRs are `Authorized`. |

A connector cannot land here without both halves.

## Activation gate

For each integration:

1. A spec exists in [`../docs/integrations/<name>.md`](../docs/integrations/).
2. An ADR under [`../docs/adr/`](../docs/adr/) records the
   authorization, with the spec's status set to `Authorized`.
3. The connector goes through the runtime's Identity / Permissioning
   agent — never direct from this directory to a third party.

See [`./CLAUDE.md`](./CLAUDE.md) for the operating rules.
