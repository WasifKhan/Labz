# ADR-0020 — OpenAI TTS as Labz's neural-TTS provider

- **Status:** Superseded by [ADR-0029](./0029-elevenlabs-default-tts.md) (2026-05-16)
- **Date:** 2026-05-15
- **Owner:** product-architect (authorized in-session by Labeeb)

> **Superseded.** The provider / model / voice defaults in this ADR
> are no longer authoritative — Labz's default neural-TTS path is
> [ADR-0029](./0029-elevenlabs-default-tts.md) (ElevenLabs via
> auto-detect, OpenAI as the explicit fallback). Everything else in
> this ADR — route shape (`POST /api/voice/speak`), audit posture,
> risk class (`labz.voice.speak`), startup readiness gate,
> no-cloned-voice rule, no-background-TTS rule — carries forward
> unchanged. Read this ADR for the *why* behind the voice surface;
> read ADR-0029 for what runs today.

## Context

Web Speech (the browser's built-in `SpeechSynthesis` API) is the only
TTS adapter active in `apps/frontend/src/lib/voice/`. After two
profile tuning passes Labeeb's reaction was unambiguous:

1. The Web Speech voices read British by default on macOS / iOS.
   Fixed in `voice/profile.ts` + the `webSpeech.ts` locale filter.
2. Even with the en-CA / en-US fix, Web Speech voices read
   news-anchor / professional. Every shipped platform voice is
   engineered for broadcast-style delivery; there is no
   "young-adult / laid-back" preset to pick on this surface.

The `ServerTtsAdapter` placeholder has been in the tree since the
initial voice slice landed; the file header explicitly says: "A
higher-quality, consistent voice would route through the backend: a
typed contract in `@labz/contracts` (`POST /api/voice/speak` → audio
stream), an integration spec under `docs/integrations/`, and an ADR
pinning the provider." This ADR is that ADR.

`OPENAI_API_KEY` is already present in `.env` and authorized under
[ADR-0003](./0003-foundation-test-chat.md) for `/api/chat` and under
[ADR-0011](./0011-gmail-draft-suggest.md) for
`/api/google/gmail/draft-suggest`. The backend scoped rules
(`apps/backend/CLAUDE.md` §2) enumerate authorized OpenAI consumers
and require an ADR to add a third. The TTS endpoint
(`POST /v1/audio/speech`, model `gpt-4o-mini-tts`) is a separate
API surface from `chat.completions` but shares the SDK and key, so
this ADR is required.

## Decision

Authorize a third OpenAI consumer: the Labz voice agent. Concretely:

1. **New backend endpoint** `POST /api/voice/speak` in
   `apps/backend/src/routes/voice.ts`, served by
   `services/voice.ts`, calling a new `OpenAiSpeechProvider` in
   `providers/openai-speech.ts`. The provider uses the OpenAI SDK's
   `audio.speech.create` surface only — it does not import
   `LlmProvider` and the existing `OpenAiProvider` (chat completions)
   remains unchanged.

2. **Default model: `gpt-4o-mini-tts`.** This model accepts an
   `instructions` field — the existing
   `VoiceProfile.stylePrompt` is wired into it verbatim. Model is
   overridable via `OPENAI_TTS_MODEL`.

3. **Default voice: `ballad`** (changed from `ash` after Labeeb's
   feedback that `ash` reads "clear assistant" rather than chill).
   `ballad` is OpenAI's warmer, storyteller-style masculine voice and
   pairs better with the `chill-toronto` persona's unhurried,
   slightly-playful read. `onyx` is too deep / authoritative, `echo`
   reads stiff, `fable` leans British. `verse` is a viable fallback
   when a more expressive read is wanted — it's left as an opt-in
   override. Voice id is overridable via `OPENAI_TTS_VOICE`. **No
   celebrity-cloned or custom-cloned voice is used or supported** —
   only the public OpenAI catalog. Root §6 (anti-invention) and §5.3
   (no impersonation) hold.

4. **Risk-classification.** A new action `labz.voice.speak` is added
   to `services/permissions.ts`, classified **low / reversible /
   no-fresh-approval**. TTS reads a string and returns audio bytes;
   it modifies no external state, sends no message, and creates no
   user-visible side effect outside the local browser audio output.
   This matches the existing `labz.chat.test` classification.

5. **Audit.** Every call appends an audit entry (`actor =
   backend.services.voice`, `target =
   openai-tts:<model>:<voice>`, `outcome = success|failure`,
   `detail = { textChars, audioBytes, latencyMs, format,
   styleInstructionsLength }`). The input text and the audio bytes
   are **not** stored in the audit detail — only the metadata above
   — keeping voice on parity with how `services/chat.ts` redacts
   bulk content from the request logger. Audit is non-optional;
   failures audit too.

6. **Frontend.** `ServerTtsAdapter` is fleshed out to `POST` to the
   new endpoint, retrieve the audio bytes, and play them via a
   single managed `HTMLAudioElement`. `selectAdapter()` prefers the
   server adapter when configured; Web Speech remains the silent
   fallback if the server endpoint is unreachable or returns 503.

6a. **Startup readiness gate.** Voice output is a hard startup
   capability. The frontend runs `validateStartupVoice()` before
   mounting the command center. The validation path synthesizes and
   plays a short utterance through the active adapter, not just a
   boolean capability check. Startup may complete only when playback
   succeeds, or when the user is placed into an explicit recovery
   state for permission-needed, audio-blocked/user-gesture-required,
   provider-failure, playback-failure, no-adapter, or unknown-failure.
   On autoplay block, the server adapter keeps the already-fetched
   audio so the "Enable Labz voice" click can retry playback from the
   browser's user activation instead of starting over after the
   activation window has expired.

7. **Key handling.** The OpenAI key is read only in the backend
   provider, never returned to the browser, never logged, never
   embedded in audit detail. Same posture as the existing chat
   path.

8. **No standing background TTS.** The endpoint runs only in
   response to a frontend `speak()` call. No batch synthesis, no
   pre-warming, no caching of previous audio outputs across
   sessions — root §12 ("auto-running background workers that take
   external actions") still applies; OpenAI TTS is metered, and
   silent re-call is a §12 regression.

## Consequences

- Labeeb's voice spend now includes per-call TTS usage on top of
  chat. Both are billed under the same key.
- `apps/backend/CLAUDE.md` §2 must be updated to enumerate
  `/api/voice/speak` as the third authorized OpenAI consumer.
- `docs/product/home-layout.md` (Voice responses section) must
  update to reflect neural TTS as the active adapter, with Web
  Speech as fallback.
- `docs/agents/` does not yet contain a Voice Agent spec; this
  ADR creates the implicit spec in code (`voice/profile.ts` is the
  source of truth for the persona, `services/voice.ts` is the
  source of truth for the request flow). A formal
  `docs/agents/voice-agent.md` is captured as an open follow-up
  rather than gating this change.
- The frontend `VoiceProfile.stylePrompt` is now load-bearing — it
  drives every utterance's delivery direction. Future tuning of
  Labz's voice character happens in the profile, not in code that
  consumes it.
- The persona is named `labz.chill-toronto.v1` and is now mirrored
  on the backend (`apps/backend/src/services/persona.ts`) so the
  *written* tone (chill Toronto friend, light banter, anti-corporate
  openers) is injected into Labz's chat system prompt. The two ids
  move together: a character change bumps both the persona module
  and the frontend `VoiceProfile.id`.
- Web Speech remains shipped (locale filter + hint list intact) for
  graceful degradation when the backend is unreachable or
  `OPENAI_API_KEY` is unset.
- Startup voice is no longer best-effort. Post-startup acknowledgements
  still must not throw into chat or renderer action paths, but initial
  load blocks at the voice recovery UI until Labz can actually play
  speech or the blocker is clearly surfaced.

## Alternatives considered

- **ElevenLabs / Cartesia / Azure Neural.** Higher voice fidelity
  on the chill / young-adult dimension, broader voice catalogs,
  some support custom-cloned voices. Rejected for now: each adds a
  new vendor, a new secret, and a new ADR (root §6 — no integration
  invention). OpenAI is already authorized for two surfaces; the
  marginal authorization cost is small. Re-evaluate if `ballad`'s
  delivery is still insufficient.
- **Keep tuning Web Speech.** Already done twice; the platform's
  newsreader bias is the ceiling, not the tuning.
- **Custom-cloned voice (any provider).** Rejected outright by §5.3
  and §6 — Labz does not impersonate any specific person, and no
  cloned voice is or will be supported. Public-figure references
  (Drake / Toronto cadence) remain stylistic shorthand only and do
  not appear in any code, doc, or audit field.
- **Stream audio over WebSocket.** TTS calls are short and the
  first-byte latency dominates; a single REST blob with `Audio`
  playback is simpler and adequate. Streaming becomes interesting
  only when greeting lengths grow.

## Open follow-ups

- Author a `docs/agents/voice-agent.md` spec consolidating: persona
  invariants, adapter selection rules, audit fields, risk class,
  permissions entry, and the `OPENAI_TTS_*` env surface.
- Decide whether long-form / multi-utterance responses should
  stream rather than blob-fetch. Not required by today's usage
  (greetings + short acks).
- When a second neural-TTS provider is evaluated, factor
  `OpenAiSpeechProvider` behind a `SpeechProvider` interface — the
  same swap pattern `LlmProvider` provides for chat.
