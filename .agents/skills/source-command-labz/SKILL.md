---
name: "source-command-labz"
description: "Start the local Dockerized Labz app using scripts/Labz and report frontend/backend health without printing secrets."
---

# source-command-labz

Use this skill when the user asks to run the migrated source command `Labz` or
to boot the local Labz development stack.

## Command Template

1. Verify root `.env` exists. If missing, copy from `.env.example` only with a
   warning to fill real values; do not invent credentials.
2. Verify Docker is installed and reachable.
3. Run `./scripts/Labz`.
4. Report:
   - Frontend URL.
   - Backend URL.
   - Health URL.
   - Any unhealthy service logs.
5. Do not print secrets or token values.

Never use this command to deploy beyond the developer machine.
