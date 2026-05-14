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

`/Waz` (the Claude Code slash command at
[`../.claude/commands/Waz.md`](../.claude/commands/Waz.md)) wraps this
script.
