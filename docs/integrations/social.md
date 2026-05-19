# Social media integration

Read + draft + publish surfaces for Instagram, X, and YouTube via
each platform's **official API**. Publishing is split from drafting:
a draft is authored locally; a publish only runs when Labeeb clicks
Publish in the Focus Panel.

This file is a **provider seam description**, not an ADR. Live
publishing against a real account needs its own per-platform ADR
(see [`adr/`](../adr/)). Until then each placeholder provider
returns `state: "blocked"` on `publish()` and the UI labels the
button accordingly.

## Provider seam

`apps/backend/src/providers/social/` defines a `SocialProvider`
interface that every platform implements:

| Platform   | File                  | Mock path           | Real path                |
|------------|-----------------------|---------------------|--------------------------|
| Instagram  | `placeholders.ts`     | `mock.ts`           | placeholder              |
| X          | `placeholders.ts`     | `mock.ts`           | placeholder              |
| YouTube    | `placeholders.ts`     | `mock.ts`           | placeholder              |

`MockSocialProvider` is shared across all three platforms; the
service layer constructs one instance per platform.

Capability flags (`SocialCapabilityFlags`) are platform-specific.
Examples in this slice:

| Platform   | canReadMessages | canPublishText | canPublishImage | canPublishVideo |
|------------|------------------|----------------|------------------|------------------|
| Instagram  | false            | false          | true             | true             |
| X          | true             | true           | true             | false            |
| YouTube    | false            | false          | false            | true             |

The Compose tab in the Focus Panel honours these — the Publish
button is disabled when the platform doesn't support any of the
text / image / video paths.

The service layer (`services/social.ts`) authorises:

- `social.status.read`, `social.summary.read`, `social.account.read`
- `social.feed.read`, `social.messages.read`
- `social.draft.create`, `social.draft.read`
- `social.publish`

It also owns the in-memory draft store. Drafts persist for the
process lifetime only — durable persistence requires the Personal
Context agent.

Routes live in `routes/social.ts`:

- `GET  /api/social/summary`
- `GET  /api/social/provider-status`
- `GET  /api/social/accounts`
- `GET  /api/social/feed?limit=N`
- `GET  /api/social/messages?limit=N`
- `GET  /api/social/drafts`
- `POST /api/social/drafts`        — create a draft (low-risk)
- `POST /api/social/publish`       — publish an existing draft

## Configuration

| Env var                        | Notes                                                                                  |
|--------------------------------|----------------------------------------------------------------------------------------|
| `LABZ_SOCIAL_MOCK_PROVIDERS`    | comma-separated subset of `{instagram,x,youtube}` to run in mock mode regardless of creds |
| `LABZ_SOCIAL_TIMEOUT_MS`        | default 10000                                                                          |
| `INSTAGRAM_CLIENT_ID`          |                                                                                        |
| `INSTAGRAM_CLIENT_SECRET`      | **secret**                                                                             |
| `INSTAGRAM_ACCESS_TOKEN`       | **secret**                                                                             |
| `X_CLIENT_ID`                  |                                                                                        |
| `X_CLIENT_SECRET`              | **secret**                                                                             |
| `X_ACCESS_TOKEN`               | **secret**                                                                             |
| `YOUTUBE_CLIENT_ID`            |                                                                                        |
| `YOUTUBE_CLIENT_SECRET`        | **secret**                                                                             |
| `YOUTUBE_ACCESS_TOKEN`         | **secret**                                                                             |

## Safety notes

- **Official APIs only.** Implementations must not scrape, automate
  logins, or use undocumented private endpoints.
- **No background publishes.** `social.publish` only runs from a
  route handler that just received an explicit UI click. Background
  workers must not call it.
- **Draft / publish split.** Drafting never mutates the platform.
  Publishing always re-fetches the draft by id; the same draft can
  be published at most once.
- **Capability honesty.** The UI hides actions the platform doesn't
  expose — we never advertise a feature we can't deliver.
- **Audit trail.** Every draft create + publish lands in the audit
  log with platform id, body length, asset count, and outcome.
