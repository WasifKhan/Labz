# @waz/contracts

Typed request / response shapes shared between `apps/backend` and
`apps/frontend`. Future runtime / integration code will import the
same package.

## Import path

```ts
import type { ChatRequest, ChatResponse } from "@waz/contracts";
```

The package is wired via a `file:../../packages/contracts` dependency
from each consumer's `package.json`. No monorepo tool needed — see
[`../README.md`](../README.md) and
[`../../docs/adr/0002-foundation-stack.md`](../../docs/adr/0002-foundation-stack.md).

## File layout

Today every contract lives in `src/index.ts`, organized into ~40
sections delimited by banner comments. Each section corresponds to
one cross-subsystem boundary and (where applicable) one ADR:

```
// ---------- Common -----------------------------------------------------
// ---------- Health / status -------------------------------------------
// ---------- Integrations ----------------------------------------------
// ---------- Weather (ADR-0025) ----------------------------------------
// ---------- Chat (foundation-test, ADR-0003) --------------------------
// ---------- Voice / TTS (ADR-0020) ------------------------------------
// ---------- Approvals (scaffolding) -----------------------------------
// ---------- Google integration (ADR-0004) -----------------------------
// ... (subsections for Gmail send, mutation surfaces, drafts, …)
// ---------- Job boards (ADR-0005, Greenhouse / Lever / Ashby) ---------
// ... (subsections for canonical, dismissed, standing rules, …)
// ---------- Banking (ADR-0008) ----------------------------------------
// ---------- User preferences (ADR-0015) -------------------------------
// ---------- Phone, Health, Social -------------------------------------
// ---------- Memory & persistent context (ADR-0021) --------------------
// ---------- Application sign-in / session (ADR-0022) ------------------
// ---------- Semantic memory retrieval (ADR-0023) ----------------------
// ---------- Scheduled memory tasks (ADR-0024) -------------------------
```

Splitting `index.ts` into per-domain files (re-exported through
`index.ts`) is tracked as a deferred Phase 2 cleanup — the public
import path will not change.

## Adding a new contract

1. Find the section matching the surface (or add a new one with an
   `// ----- <Name> (ADR-NNNN) -----` banner that names the
   authorizing ADR).
2. Define request and response types side by side. Use the existing
   `ErrorEnvelope` shape for failure modes.
3. Both the backend route and the frontend `lib/api.ts` consumer
   import the same names. Hand-rolled local request/response
   shapes on either side are a bug.
4. The contract change lands in **the same PR** as the route /
   service code that satisfies it. Drift between the contract and
   the code is a contract regression.

## What does NOT belong here

- Business logic or service code.
- Default values, fixture data, helper functions.
- ADR-able decisions phrased as "just a contract change".
- Types that are only used inside one subsystem — those live next
  to that subsystem's code.
