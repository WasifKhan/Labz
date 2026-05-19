# Labz

Labz is Labeeb's personal AI command center. It is adapted from Waz, Wasif's
assistant, with Labz-specific identity, setup, voice, and local developer flow.

Labz runs locally with Docker and starts with:

```sh
python labz.py
```

The only manual setup should be editing the root `.env` file and having Docker
available.

## Quick Start

Prerequisites:

- Docker Desktop, or a compatible Docker engine with Docker Compose v2
- Python 3

Steps:

1. Clone the repo.
2. Copy `.env.example` to `.env`, or let `python labz.py` create it on first run.
3. Fill the provider keys you want to use.
4. Start Labz:

   ```sh
   python labz.py
   ```

5. Open `http://localhost:5173`.

Useful commands:

```sh
python labz.py check   # verify Docker and show missing config without starting
python labz.py logs    # stream Docker logs
python labz.py status  # docker compose ps
python labz.py stop    # stop containers, keep local volumes
python labz.py reset   # stop containers and remove local volumes
```

`./scripts/Labz` is kept as a compatibility wrapper around `python labz.py`.

## Configuration

The root `.env` file is the single local configuration file. Do not commit it.
`.env.example` contains placeholders only.

Provider selectors:

- `PROMPT_PROVIDER=openai` enables chat through OpenAI and requires
  `OPENAI_API_KEY`.
- `VOICE_PROVIDER=server` uses backend TTS; `browser` uses browser speech where
  available; `none` disables voice.
- `TTS_PROVIDER=auto` picks ElevenLabs if `ELEVENLABS_API_KEY` is present,
  otherwise OpenAI. You can force `openai` or `elevenlabs`.
- `AUTH_PROVIDER=google` enables Google login when the `AUTH_*` values are
  present. Localhost development can boot without auth configured.

Required for the core AI experience:

- `OPENAI_API_KEY` when `PROMPT_PROVIDER=openai`

Optional providers:

- `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` for Gmail, Calendar, Drive,
  Docs, and Contacts.
- `ELEVENLABS_API_KEY` plus voice settings for ElevenLabs TTS.
- `AUTH_GOOGLE_CLIENT_ID`, `AUTH_GOOGLE_CLIENT_SECRET`,
  `AUTH_SESSION_SECRET`, and `LABZ_ALLOWED_EMAIL` for app login.
- Banking, phone, health, social, and weather provider variables as needed.

`EMAIL` and `PASSWORD` are legacy broad credentials. They may not work for
Gmail, GitHub, banks, or social platforms because many services require OAuth,
app passwords, or provider-specific API tokens. Prefer provider-specific
credentials and never reuse a personal password where OAuth or an app token is
required.

## Missing Credentials

Labz should still start when optional credentials are missing. The UI shows a
setup/status panel that separates required setup from optional providers and
explains what each missing value enables. Secret values are not printed in logs
or shown in the browser.

If chat is unavailable, check:

- `PROMPT_PROVIDER`
- `OPENAI_API_KEY`
- backend logs with `python labz.py logs`

If Google surfaces are unavailable, check:

- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REDIRECT_URI`
- the Google OAuth consent flow in the UI

If `EMAIL` / `PASSWORD` login fails, assume the provider needs OAuth, an app
password, or a provider-specific token instead of the account password.

## What Was Removed

Labz does not include Waz's job search or application automation. Job
dashboards, apply flows, job-board integrations, job routes, job contracts,
job docs, and job-specific tests have been removed or hidden.

## Repository Layout

```text
apps/
  frontend/         React + Vite user-facing command center
  backend/          Fastify API, integrations, services, SQLite store
packages/
  contracts/        Shared TypeScript contracts
docs/               Architecture, ADRs, security, deployment notes
scripts/            Compatibility wrappers and utilities
```

## Validation

Common local checks:

```sh
npm run typecheck --prefix packages/contracts
npm run typecheck --prefix apps/backend
npm run typecheck --prefix apps/frontend
python labz.py check
curl http://localhost:4000/health
```

The Docker stack contains `labz-postgres`, `labz-backend`, and
`labz-frontend`.
