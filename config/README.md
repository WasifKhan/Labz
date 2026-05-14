# config/

Non-secret configuration for the apps and the runtime — feature
flags, environment routing, policy parameters that change between
environments. **Empty.** No format chosen.

## What lives here

- Per-environment, non-secret configuration files.
- Policy parameters (retention windows, approval-expiration
  durations, quiet-hours defaults) once those decisions land in
  ADRs.
- Feature flags for in-progress capabilities.

## What does NOT live here

- **Secrets.** Tokens, keys, passwords, refresh tokens, OAuth
  credentials. Those live in the secrets backend chosen by ADR;
  the runtime's Identity agent is the only consumer.
- Application code.
- ADR-able decisions phrased as "config" to avoid writing an ADR.

## Discipline

Configuration is a contract too. A new config key requires:

- A defined default.
- A statement of which subsystem reads it.
- An assertion that absence of the key fails closed, not open.
