---
name: "source-command-waz"
description: "Start the local Dockerized Waz app using scripts/Waz and report frontend/backend health without printing secrets."
---

# source-command-waz

Use this skill when the user asks to run the migrated source command `Waz` or
to boot the local Waz development stack.

## Command Template

1. Verify root `.env` exists. If missing, copy from `.env.example` only with a
   warning to fill real values; do not invent credentials.
2. Verify Docker is installed and reachable.
3. Run `./scripts/Waz`.
4. Report:
   - Frontend URL.
   - Backend URL.
   - Health URL.
   - Any unhealthy service logs.
5. Do not print secrets or token values.

Never use this command to deploy beyond the developer machine.
