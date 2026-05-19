# Security and Privacy

Security and privacy are first-class architecture concerns in Labz, not
a later hardening pass. See scoped rules in [`./CLAUDE.md`](./CLAUDE.md)
and the root [`CLAUDE.md`](../../CLAUDE.md) §5.

## Contents

- [`threat-model.md`](./threat-model.md) — Adversaries, assets,
  surfaces, and the attack classes Labz must resist.
- [`secrets-and-credentials.md`](./secrets-and-credentials.md) — How
  credentials are stored, accessed, rotated, and revoked.
- [`data-retention-and-privacy.md`](./data-retention-and-privacy.md) —
  Data classes, minimization, retention, inspection, revocation.
- [`audit-logging.md`](./audit-logging.md) — The audit log contract:
  what is logged, what is never logged, and how it is queried.

## Core stance

- **Least privilege**, always. Narrowest scope that does the job.
- **Explicit consent** for every connection and every category of
  action.
- **Reversibility** wherever physically possible.
- **Auditable** end-to-end. Labeeb can answer "what has Labz done on my
  behalf?" exhaustively at any time.
- **User-controlled retention.** Labeeb can revoke, delete, and inspect.
- **Safe failure.** When in doubt, Labz blocks rather than guesses.
