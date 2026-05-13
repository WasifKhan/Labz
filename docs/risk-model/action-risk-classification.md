# Action Risk Classification

## 1. The three classes

### Low-risk

Actions that are:

- **Read-only** with respect to external systems, OR
- Confined to Waz's internal state, AND
- Fully reversible or no-effect, AND
- Not involving Sensitive-class data.

Examples (illustrative; none authorized to run yet):

- Summarize an authorized inbox view.
- Organize internal task records.
- Generate a draft that is never sent.
- Produce a daily briefing for Wasif.

**Policy:** May execute without per-action approval. Always audit-logged.

### Medium-risk

Actions that:

- Change personal state but are **reversible** or **low-impact**, OR
- Involve Personal- or Communications-class data, OR
- Modify Waz's own operational configuration in ways that affect
  future behavior.

Examples:

- Move an email to a folder.
- Reschedule a calendar event between Wasif's own slots.
- Star or save a job listing for review.
- Adjust a notification preference within a category Wasif has
  enabled.

**Policy:** Approval required, **unless** Wasif has issued a current,
scope-matching standing approval for the action class. Always
audit-logged. Standing approvals are time-bounded and revocable.

### High-risk

Actions that are any of:

- **External communication** (send email, message, post, reply).
- **Deletion** of email, files, posts, comments, calendar entries,
  repository content, or anything not internally reversible.
- **Public** posting or replying.
- **Job applications.**
- **Modifying calendar commitments** that involve other people.
- **Accessing highly private data** (full inbox content, location
  history, biometric/health streams) beyond what a workflow
  strictly requires.
- **Account-settings changes** on any connected service.
- **Sharing personal information externally.**
- **Financial commitments** of any kind.
- **Anything irreversible** that wasn't already in a lower class.

**Policy:** **Always** requires fresh, explicit, per-action approval.
Caching is not permitted. Standing approvals do not cover this class.
Always audit-logged with full context.

## 2. How to classify

1. **Does it touch external systems?** If no, it's at most low-risk
   (unless it modifies operational configuration — then medium).
2. **Is the data class Sensitive?** Then at least medium; often
   high.
3. **Is the action reversible?** If no, it's at least medium; for
   high-impact irreversibility, high.
4. **Could a mistake be visible to other people?** (publish,
   communicate, apply, post) — high.
5. **Could a mistake cost money or commit Wasif to something?** —
   high.
6. **Could the same action, repeated by mistake, cause harm?** —
   raise the class.

When in doubt, classify **higher**. A high-risk classification that
turns out to be unnecessary is a friction cost. A low-risk
classification that turns out to be wrong is a safety incident.

## 3. Examples mapped

| Action                                                | Class    |
|-------------------------------------------------------|----------|
| Generate a daily briefing summary                     | Low      |
| Draft (not send) an email reply                       | Low      |
| Move an authorized email to a label                   | Medium   |
| Reschedule a personal calendar block (no attendees)   | Medium   |
| Send the drafted email                                | High     |
| Reply publicly to a social media post                 | High     |
| Apply to a job posting                                | High     |
| Delete an email or thread                             | High     |
| Reschedule a meeting that has external attendees      | High     |
| Read full inbox content beyond what a workflow needs  | High     |
| Save an article reference to a personal reading list  | Low      |
| Change a connected account's notification settings    | High     |
| Buy something on Wasif's behalf                       | High     |

(This table is intentionally short — it sets defaults. Real
classifications live in each integration spec.)

## 4. Reversibility classes

Independent of risk class but informs it:

- **Reversible** — Waz can undo the action programmatically with no
  external trace beyond audit.
- **Partially reversible** — Some effects can be undone; some
  (e.g., notifications already delivered) cannot.
- **Irreversible** — Cannot be undone by Waz once executed. Always
  at least medium; usually high.

## 5. Anti-patterns (forbidden)

- "Bulk-approve" prompts that bundle high-risk actions into a single
  click.
- LLM-generated reclassifications that lower an action's risk
  without human policy change.
- Re-using an old approval token for a new action.
- Treating draft+autosend as low-risk because "the draft step was
  reviewed earlier".
