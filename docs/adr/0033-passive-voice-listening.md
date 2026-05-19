# ADR-0033 — Passive always-listening voice input

- **Status:** Accepted
- **Date:** 2026-05-16
- **Owner:** product-architect (authorized in-session by Labeeb)

## Context

ADR-0032 added a voice similarity gate for spoken input. Labeeb then
asked whether Labz can always listen while ignoring background noises
that do not sound like prompts or communication directed at Labz.

This expands the microphone surface. Always-listening must therefore
be local-first, bounded to the visible command-center session, and
strict about what reaches backend command/chat paths.

## Decision

Add passive spoken-input listening in the browser.

1. When the command center is mounted, visible, authenticated by the
   existing app gate, and the browser exposes Web Speech recognition,
   Labz starts a passive continuous recognition loop.
2. Raw microphone audio remains browser-managed. Labz does not persist
   background audio, microphone chunks, or ignored transcripts.
3. Passive transcripts are filtered locally before any backend call.
   A transcript is actionable only when it is directly addressed to
   Labz (`Labz`, `hey Labz`, `AI Labeeb`, etc.) and the remainder looks
   like a prompt or command.
4. Non-addressed speech, incidental background speech, and wake-word
   fragments are dropped silently.
5. Candidate passive prompts still run through ADR-0032 voice
   verification before entering command parsing or `/api/chat`.
6. If the similarity gate fails, Labz uses the ADR-0032 denial policy:
   the first failed attempt in the current wake says
   `Sorry, I only talk to Labeeb`; subsequent failed attempts in that
   wake may use the backend escalation copy.
7. Passive listening stops while the document is hidden and restarts
   when visible again. It does not intentionally process speech while
   Labz is speaking or already handling a command.

This ADR does not add a new backend action class. The existing
`labz.voice.verify` audit entry covers candidate prompts that pass the
local passive filter and reach the backend verifier. Ignored
background speech is not audited because Labz does not retain or act on
it.

## Consequences

- Labz can feel always available in voice mode without dispatching
  random room conversation.
- Browser-level speech recognition may still involve the browser
  vendor's recognition implementation. Labz's application code
  minimizes retention and backend egress; it cannot change how a
  browser implements Web Speech internally.
- False positives are constrained by wake/addressing plus command
  shape plus ADR-0032 similarity. False negatives are possible if
  Labeeb does not address Labz by name.

## Alternatives considered

- **Process every continuous transcript.** Rejected: too much ambient
  speech would enter command/chat paths.
- **Custom wake-word model.** Rejected for this slice: it adds a new
  model/runtime dependency and needs separate validation. The
  deterministic transcript filter is sufficient for the current
  browser-based voice surface.
- **Server-side streaming audio.** Rejected: raw microphone audio
  would leave the browser continuously, widening the privacy surface
  without a need in this slice.
