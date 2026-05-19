# Phone integration

Permissioned visibility into Labeeb's phone — recent SMS / MMS, device
status, coarse location, recently-used apps — plus an outbound SMS
flow. Read-only by default; the single mutator (`POST
/api/phone/messages/send`) is intent-driven (an explicit UI click)
and audit-logged on every attempt.

This file is a **provider seam description**, not an ADR. Live SMS
sending against a real carrier still needs its own ADR (see
[`adr/`](../adr/)) — until then the Twilio / Mobile Bridge providers
return `state: "blocked"` for any unauthorised wire call.

## Provider seam

`apps/backend/src/providers/phone/` defines a single `PhoneProvider`
interface implemented by:

| Provider id      | File                  | Reads                           | Sends                        |
|------------------|-----------------------|---------------------------------|------------------------------|
| `mock`           | `mock.ts`             | in-process fixtures (dev only)  | echoes locally; never on wire|
| `twilio`         | `twilio.ts`           | n/a — outbound-only             | gated; awaits ADR + approval |
| `mobile-bridge`  | `mobile-bridge.ts`    | placeholder — needs companion   | placeholder                  |

The service layer (`services/phone.ts`) owns:

- audit + permissioning (`phone.summary.read`,
  `phone.messages.read`, `phone.location.read`, `phone.apps.read`,
  `phone.device.read`, `phone.message.send`),
- recipient validation (E.164 in `normalizeE164`),
- body validation (non-empty, ≤ 1600 chars),
- masking the recipient in audit metadata (last-4 only),
- never recording the body text.

Routes live in `routes/phone.ts` and surface as:

- `GET  /api/phone/status`
- `GET  /api/phone/summary`
- `GET  /api/phone/messages?limit=N`
- `GET  /api/phone/location`
- `GET  /api/phone/apps`
- `GET  /api/phone/device-status`
- `POST /api/phone/messages/send`

## Configuration

| Env var                        | Required when      | Notes                                  |
|--------------------------------|--------------------|----------------------------------------|
| `LABZ_SMS_PROVIDER`             | always (or unset)  | `mock` / `twilio` / `mobile-bridge`    |
| `LABZ_OWNER_PHONE_NUMBER`       | optional           | Labeeb's own number, E.164. Never hardcoded. |
| `LABZ_PHONE_TIMEOUT_MS`         | optional           | default 10000                          |
| `TWILIO_ACCOUNT_SID`           | `twilio`           |                                        |
| `TWILIO_AUTH_TOKEN`            | `twilio`           | **secret**                             |
| `TWILIO_FROM_NUMBER`           | `twilio`           |                                        |
| `LABZ_MOBILE_BRIDGE_URL`        | `mobile-bridge`    | local endpoint the companion app exposes |
| `LABZ_MOBILE_BRIDGE_TOKEN`      | `mobile-bridge`    | **secret** — pairing bearer            |

Unset provider → home-page Phone widget renders the "not configured"
state with a pointer to this file.

## Permissions surface

The provider also reports per-capability permission states (see the
`PhonePermissionState` contract). The home page renders these as a
permission strip in the Phone Focus Panel so Labeeb can see at a
glance which capabilities are missing and what to do about them.

## Safety notes

- **No scraping.** Implementations must speak official carrier APIs
  or the future companion app — no screen capture, push-notification
  interception, or undocumented private APIs.
- **No silent retries.** A failed `sendMessage` surfaces verbatim;
  the audit log captures the real outcome.
- **Recipient masking.** The audit entry records the recipient as
  `phone:•••• <last4>`, never the raw E.164 string.
- **No body in logs.** The audit detail records `bodyLength`, not
  the body text.
