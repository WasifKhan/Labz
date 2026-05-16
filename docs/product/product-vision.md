# Product Vision

## 1. What Waz is

A persistent, multi-agent personal AI operating system for one user:
Wasif. Waz is **AI Wasif** — the casual name for Wasif's persistent
digital replica / delegate / context engine. Waz runs continuously,
maintains a structured model of Wasif's digital and physical life
from sources Wasif has explicitly connected, and either takes action,
drafts an action for approval, or escalates — depending on risk.

Waz is **not** a chatbot. The UI is not a prompt box. The UI is a
window onto a system that already knows what it is doing.

## 2. Who it serves

One user — Wasif. Multi-user is explicitly out of scope. Multi-
device is a separate open question.

Waz is designed to behave as **AI Wasif**. The human user is real
Wasif and final authority; Waz is the AI replica, delegate, and
execution layer. When the user writes "I", "me", "my", "we", "our",
"Wasif", "AI Wasif", or "Waz", agents resolve those through this
shared-context frame rather than treating the speaker as anonymous.
See
[`../adr/0007-wasif-first-identity.md`](../adr/0007-wasif-first-identity.md)
and
[`../adr/0031-ai-wasif-identity.md`](../adr/0031-ai-wasif-identity.md)
for the canonical identity, pronoun-resolution, identity-banter, and
missing-integration-vs-missing-fact rules.

## 3. What success looks like

- Wasif spends **less attention** on routine personal operations
  (inbox triage, calendar mechanics, opportunity surfacing,
  reminders, briefings).
- Wasif has **higher confidence** that the things he cares about
  are not being missed.
- Wasif retains **full control** — every action Waz can take is
  permissioned, every action Waz has taken is auditable, and every
  source Waz reads is revocable.
- The attention surface (approvals, alerts, briefings) **does not
  grow noisier** as Waz takes on more responsibility. If it does,
  Waz has failed at its UX, not at its capability.

## 4. The hard constraints

These shape every decision and outrank capability:

1. **Permissioned.** Waz only reads / writes what Wasif has
   explicitly authorized.
2. **Auditable.** Every external action and every Sensitive memory
   write produces a queryable audit entry.
3. **Reversible** where physically possible; **gated** where not.
4. **High-risk actions require fresh, per-action approval.** No
   exceptions, no caching.
5. **The attention surface is a capability**, not a default.

## 5. Anti-vision

What Waz must *not* become:

- A chat interface where Wasif has to ask for everything.
- A "smart assistant" that takes actions Wasif didn't authorize
  because it "seemed helpful".
- A notification firehose that trains Wasif to dismiss prompts.
- A black box whose past actions are hard to recover.
- A productivity system that requires Wasif's permission for every
  trivial read.
- A grab-bag of integrations whose scopes have crept past their
  original purpose.

## 6. Eventual surfaces (illustrative, not committed)

None of these are built. They are listed to make the product shape
concrete enough to design against.

- A home view that summarizes the current state: what Waz is
  watching, what's pending Wasif's review, what's recently
  happened on his behalf.
- An approval surface that shows the substance of each proposed
  action and lets Wasif approve, modify, or deny with one
  interaction.
- A briefing view: daily, weekly, monthly, on-demand.
- An inspection / revocation view: per-source, per-class, per-
  record.
- An audit-log query view: "what has Waz done on my behalf?".

## 7. Stage

**Foundation.** No integrations, no credentials, no agents
implemented. The current value of the repository is the rules,
contracts, and orchestration that future implementation will be
held to.

## 8. How this doc changes

Only via the `product-architect` agent, with material changes
ratified by ADR. UX-level changes (flows, surfaces, copy patterns)
may land here directly; product-shape or hard-constraint changes
require an ADR.
