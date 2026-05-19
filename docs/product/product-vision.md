# Product Vision

## 1. What Labz is

A persistent, multi-agent personal AI operating system for one user:
Labeeb. Labz is **AI Labeeb** — the casual name for Labeeb's persistent
digital replica / delegate / context engine. Labz runs continuously,
maintains a structured model of Labeeb's digital and physical life
from sources Labeeb has explicitly connected, and either takes action,
drafts an action for approval, or escalates — depending on risk.

Labz is **not** a chatbot. The UI is not a prompt box. The UI is a
window onto a system that already knows what it is doing.

## 2. Who it serves

One user — Labeeb. Multi-user is explicitly out of scope. Multi-
device is a separate open question.

Labz is designed to behave as **AI Labeeb**. The human user is real
Labeeb and final authority; Labz is the AI replica, delegate, and
execution layer. When the user writes "I", "me", "my", "we", "our",
"Labeeb", "AI Labeeb", or "Labz", agents resolve those through this
shared-context frame rather than treating the speaker as anonymous.
See
[`../adr/0007-labeeb-first-identity.md`](../adr/0007-labeeb-first-identity.md)
and
[`../adr/0031-ai-labeeb-identity.md`](../adr/0031-ai-labeeb-identity.md)
for the canonical identity, pronoun-resolution, identity-banter, and
missing-integration-vs-missing-fact rules.

## 3. What success looks like

- Labeeb spends **less attention** on routine personal operations
  (inbox triage, calendar mechanics, opportunity surfacing,
  reminders, briefings).
- Labeeb has **higher confidence** that the things he cares about
  are not being missed.
- Labeeb retains **full control** — every action Labz can take is
  permissioned, every action Labz has taken is auditable, and every
  source Labz reads is revocable.
- The attention surface (approvals, alerts, briefings) **does not
  grow noisier** as Labz takes on more responsibility. If it does,
  Labz has failed at its UX, not at its capability.

## 4. The hard constraints

These shape every decision and outrank capability:

1. **Permissioned.** Labz only reads / writes what Labeeb has
   explicitly authorized.
2. **Auditable.** Every external action and every Sensitive memory
   write produces a queryable audit entry.
3. **Reversible** where physically possible; **gated** where not.
4. **High-risk actions require fresh, per-action approval.** No
   exceptions, no caching.
5. **The attention surface is a capability**, not a default.

## 5. Anti-vision

What Labz must *not* become:

- A chat interface where Labeeb has to ask for everything.
- A "smart assistant" that takes actions Labeeb didn't authorize
  because it "seemed helpful".
- A notification firehose that trains Labeeb to dismiss prompts.
- A black box whose past actions are hard to recover.
- A productivity system that requires Labeeb's permission for every
  trivial read.
- A grab-bag of integrations whose scopes have crept past their
  original purpose.

## 6. Eventual surfaces (illustrative, not committed)

None of these are built. They are listed to make the product shape
concrete enough to design against.

- A home view that summarizes the current state: what Labz is
  watching, what's pending Labeeb's review, what's recently
  happened on his behalf.
- An approval surface that shows the substance of each proposed
  action and lets Labeeb approve, modify, or deny with one
  interaction.
- A briefing view: daily, weekly, monthly, on-demand.
- An inspection / revocation view: per-source, per-class, per-
  record.
- An audit-log query view: "what has Labz done on my behalf?".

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
