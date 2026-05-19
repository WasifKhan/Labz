# `apps/backend/test/fixtures/`

Test-only fixture data, organized by domain.

Created in the 2026-05-16 test-infra dedup sweep (slot 1, item 6).

## Layout

```
test/fixtures/
  <domain>/
    <fixture-name>.ts        # TypeScript so the shape is type-checked
    <fixture-name>.json      # JSON only when the raw bytes are the test object
```

Examples: `test/fixtures/gmail/`, `test/fixtures/memory/`.

## When to extract

- A test file has a >50-line inline literal that is logically a
  fixture (canned API response, canned message body, canned record
  set). Extract to `test/fixtures/<domain>/<name>.ts` and import.
- Sub-50-line inline fixtures stay inline — extracting below that
  threshold is churn.

## When NOT to use

- DO NOT put production fixtures here. Production-consumed fixtures
  must stay where the production code imports them from. Moving them
  here would break the runtime build.
- DO NOT use real Labeeb data. Every fixture must be clearly INVENTED
  and labeled as such.

## Audit of existing fixtures (2026-05-16)

| Location                                                | Production-consumed?    | Decision                                                    |
| ------------------------------------------------------- | ----------------------- | ----------------------------------------------------------- |
| Ad-hoc inline test fixtures < 50 lines                  | —                       | Leave inline — extraction below 50 lines is churn.       |
| Ad-hoc inline test fixtures ≥ 50 lines                  | —                       | Eligible for extraction here on next opportunistic touch. |

No fixture moves were performed in slot 1. The directory exists so
that future opportunistic extractions have an obvious home.
