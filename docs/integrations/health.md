# Health (smartwatch) integration

Read-only access to sensitive health metrics — heart rate, sleep,
activity, workouts — through a provider abstraction that lets Labz
swap between vendors without changing the UI or the service layer.

This file is a **provider seam description**, not an ADR. Live reads
against a real wearable need their own ADR per provider; until then
each placeholder satisfies the interface but returns empty results.

## Provider seam

`apps/backend/src/providers/health/` defines a `HealthProvider`
interface implemented by:

| Provider id    | File                              | Notes                                  |
|----------------|-----------------------------------|----------------------------------------|
| `mock`         | `mock.ts`                         | clearly-invented fixtures              |
| `apple-health` | `placeholders.ts`                 | bridge-based; needs export companion   |
| `google-fit`   | `placeholders.ts`                 | OAuth handshake deferred to ADR        |
| `fitbit`       | `placeholders.ts`                 | OAuth handshake deferred to ADR        |
| `oura`         | `placeholders.ts`                 | OAuth handshake deferred to ADR        |

The service layer (`services/health.ts`) authorises six action
classes (`health.status.read`, `health.summary.read`,
`health.sleep.read`, `health.heart-rate.read`,
`health.activity.read`, `health.workouts.read`), audit-logs every
call, and clamps `workouts` to a hard cap of 20.

Routes live in `routes/health-metrics.ts` (separate from the
existing `/health` liveness probe in `routes/health.ts`):

- `GET /api/health/provider-status`
- `GET /api/health/summary`
- `GET /api/health/sleep`
- `GET /api/health/heart-rate`
- `GET /api/health/activity`
- `GET /api/health/workouts?limit=N`

## Configuration

| Env var                       | Notes                                          |
|-------------------------------|------------------------------------------------|
| `LABZ_HEALTH_PROVIDER`         | `mock` / `apple-health` / `google-fit` / `fitbit` / `garmin` / `oura` / unset |
| `LABZ_HEALTH_TIMEOUT_MS`       | default 10000                                  |
| `APPLE_HEALTH_BRIDGE_URL`     | local endpoint for the HealthKit export bridge |
| `GOOGLE_FIT_CLIENT_ID`        |                                                |
| `GOOGLE_FIT_CLIENT_SECRET`    | **secret**                                     |
| `FITBIT_CLIENT_ID`            |                                                |
| `FITBIT_CLIENT_SECRET`        | **secret**                                     |
| `OURA_CLIENT_ID`              |                                                |
| `OURA_CLIENT_SECRET`          | **secret**                                     |

## Safety notes

- **Sensitive memory.** Per root CLAUDE.md §4, health data is one of
  the sensitive memory classes. The current slice does not persist
  health values outside the per-request scope. Any future durable
  storage requires an explicit retention rule decided by the
  Personal Context agent.
- **No medical claims.** Renderers display metric values + trends.
  The UI never synthesises diagnoses, risk scores, or
  "should-sleep-more" advisories.
- **No write path.** No method on the interface mutates provider
  state. Future provider implementations must not add one without
  a fresh ADR.
