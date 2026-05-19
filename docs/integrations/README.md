# Integrations

This directory houses one spec per external integration or public data
source Labeeb chooses to connect or authorize.

See scoped rules in [`./CLAUDE.md`](./CLAUDE.md), and use the
[integration template](./integration-template.md) for new specs.

## Candidate integration classes

Listed for design context only. Connecting any of these is an
explicit, separate decision per integration, recorded in an ADR and
in the Identity / Permissioning Agent's record of authorized
connections.

- Google Workspace (Gmail, Calendar, Drive, etc.)
- GitHub (repository and workflow context for the Labz codebase
  itself)
- Social media accounts
- Job platforms
- Messaging systems
- Smartphone telemetry
- Smartwatch / wearable telemetry
- Maps / location history
- Sleep, fitness, heart-rate, and activity data
- Personal documents and files
- Other personal data sources

For each, a spec must be written before any code is written, and an
ADR must record the authorization decision before the integration
becomes active.

## Authorized specs

- [Weather](./weather.md) — public, no-account Toronto weather for the
  home header, authorized by ADR-0025.
