#!/usr/bin/env bash
# UserPromptSubmit hook for the Labz repo.
#
# Injects a short, repo-local reminder to follow the Labz development loop
# unless the prompt is obviously trivial or the user opts out with `quick:` /
# `q:`. This is intentionally soft context; it never blocks the prompt.

set -euo pipefail

payload="$(cat)"
prompt="$(printf '%s' "$payload" | jq -r '.prompt // ""')"

case "$prompt" in
  q:*|Q:*|quick:*|Quick:*|QUICK:*)
    jq -nc '{
      hookSpecificOutput: {
        hookEventName: "UserPromptSubmit",
        additionalContext: "Labz pipeline opt-out detected (quick:/q: prefix). Treat as a one-shot task; skip the full /start -> /plan -> /implement -> /validate -> /review -> /update-memory loop unless the work clearly grows."
      }
    }'
    exit 0
    ;;
esac

jq -nc '{
  hookSpecificOutput: {
    hookEventName: "UserPromptSubmit",
    additionalContext: (
      "Labz pipeline reminder. For non-trivial work, follow: " +
      "/start -> /plan -> /implement -> /validate -> /review -> /update-memory. " +
      "Read AGENTS.md, root CLAUDE.md, relevant scoped CLAUDE.md, relevant docs/ADRs, and active memory at ~/.claude/projects/-Users-labeeb-Labz/memory/MEMORY.md when current product preferences may matter. " +
      "Skip a step only if you state why. If the prompt is trivial, conversational, or meta about the workflow itself, skip the pipeline silently. " +
      "User may prefix with `quick:` or `q:` to opt out."
    )
  }
}'
