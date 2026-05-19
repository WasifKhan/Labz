# scripts/

Developer utility scripts. These are local-only helpers; nothing here
makes external calls or takes risky action.

## `Labz`

One-command local startup for the foundation slice.

```sh
./scripts/Labz          # build, start, wait, print URLs
./scripts/Labz stop     # stop containers (keeps Postgres volume)
./scripts/Labz reset    # stop AND drop the Postgres volume
./scripts/Labz logs     # tail logs from all services
./scripts/Labz status   # docker compose ps
```

Startup output is intentionally terse: one line for each image build,
container startup, service readiness, and integration readiness. During
long first-pass backend context loading it prints an occasional
still-waiting line. Use `LABZ_VERBOSE=1 ./scripts/Labz` to show raw
Docker Compose output while debugging.

`/Labz` (the Claude Code slash command at
[`../.claude/commands/Labz.md`](../.claude/commands/Labz.md)) wraps this
script.
