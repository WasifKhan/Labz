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

Examples: `test/fixtures/jobs/`, `test/fixtures/gmail/`,
`test/fixtures/memory/`.

## When to extract

- A test file has a >50-line inline literal that is logically a
  fixture (canned API response, canned message body, canned record
  set). Extract to `test/fixtures/<domain>/<name>.ts` and import.
- Sub-50-line inline fixtures stay inline — extracting below that
  threshold is churn.

## When NOT to use

- DO NOT put production fixtures here. Production-consumed fixtures
  (e.g., the fallback dataset in `src/providers/jobs/fixtures/*` —
  imported by `providers/jobs/{ashby,lever,greenhouse}.ts` at
  runtime as the dataset used when `JOB_BOARDS_LIVE` is off) MUST
  stay where the production code imports them from. Moving them here
  would break the runtime build.
- DO NOT use real Wasif data. Every fixture must be clearly INVENTED
  and labeled as such — see `src/providers/jobs/fixtures/*.ts` for
  the convention.

## Audit of existing fixtures (2026-05-16)

| Location                                                | Production-consumed?    | Decision                                                    |
| ------------------------------------------------------- | ----------------------- | ----------------------------------------------------------- |
| `apps/backend/src/providers/jobs/fixtures/ashby.ts`     | YES (`providers/jobs/ashby.ts` imports `ASHBY_FIXTURE_LISTINGS`) | Leave in place — moving would break the runtime build. |
| `apps/backend/src/providers/jobs/fixtures/lever.ts`     | YES (`providers/jobs/lever.ts` imports `LEVER_FIXTURE_LISTINGS`) | Leave in place — same.                                  |
| `apps/backend/src/providers/jobs/fixtures/greenhouse.ts` | YES (`providers/jobs/greenhouse.ts` imports `GREENHOUSE_FIXTURE_LISTINGS`) | Leave in place — same.                                  |
| `apps/frontend/src/components/approvals/fixtures.ts`    | n/a — frontend, not backend | Out of scope for backend test-infra dedup.              |
| Ad-hoc inline test fixtures < 50 lines                  | —                       | Leave inline — extraction below 50 lines is churn.       |
| Ad-hoc inline test fixtures ≥ 50 lines                  | —                       | Eligible for extraction here on next opportunistic touch. |

No fixture moves were performed in slot 1. The directory exists so
that future opportunistic extractions have an obvious home.
