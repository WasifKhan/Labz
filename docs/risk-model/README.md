# Action Risk Model

Labz classifies every action it can take by **risk**. The classification
determines whether the action runs immediately, requires approval, or
requires *fresh* per-action approval. This is the heart of Labz's
human-in-the-loop posture.

## Contents

- [`action-risk-classification.md`](./action-risk-classification.md) —
  The three-tier risk model and how to classify actions.
- [`approval-gates.md`](./approval-gates.md) — How approvals are
  requested, granted, recorded, and revoked.

## Non-negotiables

- Every action declares its risk class **before** execution.
- Unclassified actions do not execute.
- Misclassifying a high-risk action as low-risk is a critical bug.
- Reversibility is part of risk classification: irreversible actions
  are at least medium-risk and often high-risk.
- Standing approvals are explicit, time-bounded, scope-bounded, and
  revocable. There is no implicit standing approval for any
  high-risk class.
