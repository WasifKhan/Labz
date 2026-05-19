# ADR-0029 — ElevenLabs as Labz's default neural-TTS provider

- **Status:** Accepted
- **Date:** 2026-05-16
- **Owner:** product-architect (authorized in-session by Labeeb)
- **Supersedes:** [ADR-0020](./0020-openai-tts-voice-agent.md)

## Context

[ADR-0020](./0020-openai-tts-voice-agent.md) (Accepted 2026-05-15)
pinned OpenAI's `gpt-4o-mini-tts` with voice `ballad` as Labz's
neural-TTS provider, and listed "ElevenLabs / Cartesia / Azure
Neural" under *Alternatives considered* with the closing line:
"Re-evaluate if `ballad`'s delivery is still insufficient."

In the day since ADR-0020 landed:

1. `ElevenLabsSpeechProvider` was added in
   `apps/backend/src/providers/elevenlabs-speech.ts` behind the
   `SpeechProvider` seam ADR-0020's *Open follow-ups* called out, with
   `LABZ_TTS_PROVIDER=elevenlabs` as the opt-in switch. Tone is shaped
   via voice id + `voice_settings` (stability / similarity / style /
   speaker_boost) rather than free-form `instructions`.
2. The ElevenLabs path delivers the casual / young-adult NA register
   `chill-toronto.v1` aims for in a way `gpt-4o-mini-tts` does not —
   `ballad` still reads "warm TTS narrator" rather than "friend in a
   chat." Voice id `nPczCjzI2devNBz1zQrb` ("Brian") + the tuned
   `voice_settings` block gets us audibly closer to the persona spec.
3. Sister project Aiza (`backend/app/services/voice/`) already
   auto-detects the provider from credentials, preferring ElevenLabs
   when its key is set. Two-runtime divergence on the same call —
   "which TTS plays?" — is a recurring source of confusion.
4. `ELEVENLABS_API_KEY` is already present in Labz's `.env`. The
   opt-in flag was never set in practice, so the production path
   today is still OpenAI even though the operator has both credentials
   configured.

The decision facing us: leave ADR-0020's opt-in posture in place
(operator must set `LABZ_TTS_PROVIDER=elevenlabs`), or flip the default
so the more expressive read is what `POST /api/voice/speak` produces
out of the box.

## Decision

Flip the default. Concretely:

1. **Resolver becomes auto-detect, mirroring Aiza.**
   `loadLlm()` in `apps/backend/src/config/loaders.ts` resolves the
   provider in this order:
   - `LABZ_TTS_PROVIDER=elevenlabs` → ElevenLabs (explicit).
   - `LABZ_TTS_PROVIDER=openai` → OpenAI (explicit).
   - `LABZ_TTS_PROVIDER` unset + `ELEVENLABS_API_KEY` present →
     ElevenLabs (auto-detect).
   - Otherwise → OpenAI.

   A hard "always ElevenLabs" default would 503 anyone with only an
   OpenAI key; auto-detect preserves graceful operation.

2. **No silent cross-provider fallback at runtime.** Provider
   selection happens once at config load. If the selected provider's
   key is missing or its upstream errors, `POST /api/voice/speak`
   returns 503 and the frontend's Web Speech adapter takes over —
   same posture ADR-0020 §6/§7 set. We do not, on a per-request
   basis, retry the other neural provider.

3. **Authorization surface unchanged.**
   `apps/backend/CLAUDE.md` §2 is updated to list
   `ElevenLabsSpeechProvider` alongside `OpenAiSpeechProvider` as
   authorised consumers of the `POST /api/voice/speak` route. The
   provider classes share the `SpeechProvider` interface; no new
   action id, no new audit shape, no new permissions descriptor.
   `labz.voice.speak` from ADR-0020 covers both paths.

4. **Audit fields keep their shape, with `target` reflecting the
   provider actually called.** `target = elevenlabs-tts:<model>:<voice>`
   or `openai-tts:<model>:<voice>`. Metadata-only (textChars,
   audioBytes, latencyMs, format) — input text and audio bytes are
   still not stored, on parity with ADR-0020 §5.

5. **Key handling unchanged.** Each provider reads its own key only
   inside its own module; neither key is ever returned to the
   browser, logged, or embedded in audit detail.

6. **No standing background TTS.** Root §12 still applies. Neither
   provider runs without a frontend `speak()` call.

7. **Voice profile unchanged.** `labz.chill-toronto.v1` is still the
   persona. On the ElevenLabs path the OpenAI-only `instructions`
   string is silently ignored — tone is shaped through voice id +
   `voice_settings` (defaults: `nPczCjzI2devNBz1zQrb` "Brian",
   stability 0.4, similarity 0.75, style 0.6, speaker_boost true).
   These defaults are overridable via the `ELEVENLABS_*` env block
   in `loaders.ts`.

## Consequences

- The default voice spend is now ElevenLabs-metered. Both keys
  remain authorised; operators with only `OPENAI_API_KEY` continue
  to land on the OpenAI path.
- `apps/backend/CLAUDE.md` §2 updated — `ElevenLabsSpeechProvider`
  is now enumerated as an authorised speech provider for
  `/api/voice/speak`; the route is served by whichever provider the
  resolver picks. Fifth-consumer ADR gate is unchanged (chat,
  gmail-draft, voice, embeddings, plus this default-flip stays
  within the voice slot).
- `docs/product/home-layout.md` Voice-responses section updated to
  describe the auto-detect default and the ElevenLabs voice
  settings. The OpenAI path is documented as the explicit fallback
  rather than the default.
- ADR-0020's *Open follow-ups* item ("factor `OpenAiSpeechProvider`
  behind a `SpeechProvider` interface") is closed — the seam already
  exists and is what makes today's decision a one-line resolver
  change rather than a structural rewrite.
- ADR-0020 is marked **Superseded by ADR-0029**. Its provider /
  model / voice defaults are no longer authoritative; everything
  else (route shape, audit posture, risk class, startup readiness
  gate, no-cloned-voice rule, no-background-TTS rule) carries
  forward unchanged.
- The frontend `ServerTtsAdapter` does not care which neural
  provider answers — it consumes the typed `POST /api/voice/speak`
  contract. No frontend code change required.
- Web Speech remains the silent fallback when the configured
  provider has no key or returns 503. ADR-0020 §6 / §6a still hold.

## Alternatives considered

- **Keep ADR-0020's opt-in posture.** The "right" voice is one
  `.env` line away. Rejected: the operator has both keys
  configured, the more expressive read is the one we want by
  default, and aligning with Aiza's resolver eliminates a
  cross-runtime trip hazard.
- **Hardcode `ttsProvider = "elevenlabs"` unconditionally.**
  Simplest possible change. Rejected because Labz is also run by
  contributors / CI environments that may have only an OpenAI key;
  503-on-startup for that case is a regression for no gain.
- **Add per-request provider selection** (e.g., a `provider` field
  on `POST /api/voice/speak`). Rejected as scope creep — no caller
  needs it, and it widens the audit surface without a real use case.
- **Re-tune `gpt-4o-mini-tts` first** (different voice, longer
  instructions). Already attempted with `ballad`. Voice catalog
  ceiling, not tuning.

## Open follow-ups

- If long-form responses ever need streaming, ElevenLabs' streaming
  endpoint becomes interesting first — that revisits the
  ADR-0020 *Open follow-ups* streaming question with a different
  answer for the ElevenLabs branch.
- A short tuning loop on `ELEVENLABS_STYLE` / `_STABILITY` against
  recorded greetings, in case the current defaults still read
  slightly stagey. Tracked as a profile-tuning task, not an ADR.
- `docs/agents/voice-agent.md` (ADR-0020 open follow-up) — when
  written, must describe both providers and the resolver, not just
  the OpenAI path.
