# ADR-0025 — Public weather status for the home header

- **Status:** Accepted
- **Date:** 2026-05-16
- **Owner:** Labeeb

## Context

Labz's home page needs a compact real-time weather surface near the
existing clock. The frontend cannot call third-party services directly,
and Labz's integration rules require every external data source to be
explicit. This use case is ambient, read-only, and location-fixed to
Toronto, Ontario for the initial slice. It does not require Labeeb's live
location, an account, OAuth scopes, or an API key.

Open-Meteo's forecast API supports current conditions, hourly forecast
variables, Celsius units by default, time-zone-aware local timestamps,
and no-key access for this class of use.

## Decision

Labz will serve home-header weather through the backend at
`GET /api/weather/current`. The initial provider is Open-Meteo, queried
server-side for Toronto, Ontario using fixed coordinates and
`timezone=America/Toronto`.

The endpoint is read-only and low-risk. It returns only minimized weather
status needed by the UI: current temperature in Celsius, condition,
internal visual icon token, weather code, observed time, and a short
hourly forecast preview. The backend applies a short timeout, caches
successful responses, logs provider failures, and may return stale cached
data when refresh fails.

No provider key is committed or required. If a future provider requires a
secret, it must use server-side env/secret management and the frontend
must continue to receive only the first-party Labz contract.

## Consequences

- The home page can display current Toronto weather without exposing
  secrets or adding browser-side third-party calls.
- Weather becomes an authorized public, read-only integration surface
  documented in `docs/integrations/weather.md`.
- The backend action catalog gains `weather.current.read` as a low-risk,
  reversible read.
- Provider availability is best-effort. A slow or unavailable upstream
  must not block Labz's home page.
- The first slice supports only the `toronto` location id. Adding more
  locations is a backend contract extension, not a hard-coded frontend
  change.

## Alternatives considered

- **Browser-to-provider fetch.** Rejected because frontend policy forbids
  direct third-party calls and would make future provider secrets unsafe.
- **OpenWeatherMap.** Rejected for this slice because it requires an API
  key, while current Toronto conditions and hourly forecast can be served
  without credentials.
- **Environment Canada directly.** Reasonable for Canadian weather, but
  it is heavier to normalize for the compact header and does not improve
  the current no-key implementation enough for this slice.
- **Large dashboard widget.** Rejected because the home-screen
  constitution requires compact glanceable status near the command-center
  header, not a new vertical weather section.

## Open follow-ups

None.
