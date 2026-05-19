---
name: "source-command-review"
description: "Run Labz final review: code-reviewer always, security/privacy when triggered, then route findings."
---

# source-command-review

Use this skill when the user asks to run the migrated source command `review`.

## Command Template

1. Invoke `code-reviewer` on the diff.
2. Invoke `security-privacy-engineer` if the diff touches auth, secrets,
   scopes, audit, retention, risk, approval, personal data classes,
   prompt-injection-prone paths, or new external actions.
3. Return reviewer verdicts and findings by axis.
4. If any reviewer blocks or requests changes, route back to implementation.
5. If approved and a durable contract/convention changed, proceed to
   `source-command-update-memory`.

This command modifies nothing unless the user explicitly asks to apply review
fixes in the same turn.
