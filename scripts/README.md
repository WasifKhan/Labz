# scripts/

Developer utility scripts. These are local-only helpers; nothing here
makes external calls or takes risky action.

## `Waz`

One-command local startup for the foundation slice.

```sh
./scripts/Waz          # build, start, wait, print URLs
./scripts/Waz stop     # stop containers (keeps Postgres volume)
./scripts/Waz reset    # stop AND drop the Postgres volume
./scripts/Waz logs     # tail logs from all services
./scripts/Waz status   # docker compose ps
```

Startup output is intentionally terse: one line for each image build,
container startup, service readiness, and integration readiness. During
long first-pass backend context loading it prints an occasional
still-waiting line. Use `WAZ_VERBOSE=1 ./scripts/Waz` to show raw
Docker Compose output while debugging.

`/Waz` (the Claude Code slash command at
[`../.claude/commands/Waz.md`](../.claude/commands/Waz.md)) wraps this
script.
