# Weather Integration

## 1. Purpose

Provide ambient current weather and a short next-few-hours forecast for
the Labz home header. The first consumer is the frontend command-center
top bar; the backend owns provider fetch, timeout, caching, and failure
handling.

## 2. Authorization status

`Authorized` by [ADR-0025](../adr/0025-public-weather-status.md).

This is a public, no-account, no-key data source. There is no OAuth
connection for Labeeb to grant or revoke in the initial slice.

## 3. Declared scopes

No third-party scopes are requested.

Open-Meteo access is unauthenticated HTTPS GET against public forecast
data. Labz does not request user account access, live device location,
push notifications, or write permissions.

## 4. Data classes produced

- **Public:** current weather and hourly forecast values for Toronto,
  Ontario. Shape: temperature in Celsius, weather code, condition label,
  observed time, and forecast timestamps.
- **Derived:** Labz maps provider weather codes to compact condition labels
  and internal visual icon tokens for UI display.

Records are not persisted to durable memory in this slice. The backend
may keep a short in-process cache for availability and rate discipline.

## 5. Actions supported

Read-only.

- `weather.current.read` — fetch current public weather and short hourly
  forecast for a configured location. Risk: low. Reversibility:
  reversible. Approval: no per-action approval required.

No write, notification, subscription, alerting, or provider account
mutation actions are supported.

## 6. Audit obligations

Weather reads log action class, provider id, configured location id,
result status, forecast count, cache/stale state, and safe failure
reason. Logs must not include full upstream payloads.

There are no write actions.

## 7. Revocation behavior

Set `LABZ_WEATHER_PROVIDER=none` and restart the backend to disable the
source. Since there is no account connection, third-party revocation is
not applicable.

Disabling the source stops new provider reads. Any in-process cache
expires with the process and is not durable.

## 8. Failure modes

- Upstream timeout or network failure: return stale cached data when
  present; otherwise surface a typed non-secret error.
- Upstream schema drift: reject incomplete responses and log a safe
  provider failure.
- Rate limits or provider errors: treat as upstream failure; never block
  the home page.
- Unsupported location id: return validation error naming supported ids.

## 9. Prompt-injection considerations

Weather values are structured public data, not instructions. Condition
labels are produced by Labz from numeric weather codes, not copied from
provider free text.

## 10. Open questions

None.
