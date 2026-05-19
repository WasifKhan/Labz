# ADR-0032 — Voice similarity gate for spoken input

- **Status:** Accepted
- **Date:** 2026-05-16
- **Owner:** product-architect (authorized in-session by Labeeb)

## Context

Labz already has a voice agent: the frontend owns microphone input
through Web Speech recognition and voice output through the Voice
Agent. Labz also has exactly one human user, Labeeb. Labeeb asked for a
fast check before the voice agent continues: if the speaker does not
sound similar to Labz's active voice profile, Labz should only respond
with:

`Sorry, I only talk to Labeeb`

This is a biometric-adjacent control. Raw microphone audio is
Sensitive-class data, and Labz must not ship it to a third-party voice
identity provider or store a reusable voiceprint without an explicit
future ADR. The current TTS voice is also a public catalog voice, not
a cloned Labeeb voice, so this check cannot be treated as strong
identity proof. Google OAuth remains the real production auth gate
from ADR-0022.

## Decision

Add a local-first voice similarity gate for **spoken input**.

1. The browser captures a short microphone sample in parallel with
   Web Speech recognition when the mic button is clicked.
2. The browser derives minimized acoustic features locally:
   duration, sample rate, voiced ratio, mean pitch, pitch variation,
   spectral centroid, spectral rolloff, loudness, and zero-crossing
   rate.
3. Raw audio never leaves the browser. No waveform, transcript audio,
   biometric template, or reusable enrollment sample is persisted.
4. The frontend sends only those features plus the active voice
   profile id to `POST /api/voice/verify`.
5. The backend scores the features against Labz's active public-catalog
   voice profile (`labz.chill-toronto.v1`) and returns a pass/fail
   verdict.
6. On failure, the frontend does not dispatch the transcript into
   command parsing or chat. It renders and, if TTS is available,
   speaks exactly `Sorry, I only talk to Labeeb`.
7. On pass, the normal Labz command/chat path continues unchanged.
8. The frontend includes a per-wake `wakeSessionId` with verify
   requests. When that id changes, the backend resets the in-process
   failed-attempt escalation counter so the first denial after every
   Labz wake is the canonical Labeeb-only line. Subsequent failed
   attempts in the same wake may escalate.

The action class is `labz.voice.verify`. It is local-only and
reversible, and it stores only minimized feature metadata in audit.
The implementation treats it as low-risk because it does not retain
raw biometric data, call a third-party verifier, or mutate external
state. Any future implementation that stores an enrollment voiceprint,
uses a vendor speaker-verification API, or gates backend chat sessions
globally must file a new ADR and revisit the risk class.

## Consequences

- This improves voice-mode access discipline but is not strong
  authentication. It is a quick resemblance gate, not proof that the
  speaker is Labeeb.
- Typed input is not changed by this ADR. Production browser access
  remains governed by ADR-0022 Google OAuth.
- False rejects are possible in noisy rooms, with a bad microphone, or
  if Labeeb speaks very briefly. The sample window is intentionally
  short so the check stays practical.
- Audit entries for `labz.voice.verify` record score, threshold,
  reason, profile id, and rounded acoustic features. They never
  contain raw audio, waveform samples, or the recognized transcript.

## Alternatives considered

- **Third-party speaker verification.** Rejected for now: it sends
  biometric data to a new vendor and would need a provider, data
  handling posture, retention policy, and ADR.
- **Store a Labeeb enrollment voiceprint.** Rejected for this slice:
  storing a reusable biometric template raises the data class and
  retention burden. A future ADR can authorize a local-only vault
  design if needed.
- **Frontend-only gate.** Rejected because the decision should be
  auditable and policy-scored server-side, even though raw audio stays
  local.
- **Gate every text chat call.** Rejected as overreach for this slice.
  The request is about the voice agent path, and ADR-0022 already
  owns browser/session authentication.
