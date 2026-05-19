# ADR-0011 — LLM-powered Gmail draft suggestions

- **Status:** Accepted
- **Date:** 2026-05-14
- **Owner:** Labeeb
- **Extends:** [ADR-0003](./0003-openai-foundation-test.md) (LlmProvider seam), [ADR-0006](./0006-gmail-send-authorized.md) (Gmail send approval gate), [ADR-0009](./0009-google-comprehensive-mutation.md) §3 (approval-payload discipline)

## Context

[ADR-0003](./0003-openai-foundation-test.md) authorized the `LlmProvider`
seam for `POST /api/chat` **only**, and the backend's scoped
[`CLAUDE.md` §2](../../apps/backend/CLAUDE.md) restates that as a
hard rule: "Adding a second LLM consumer requires the LLM-routing
ADR."

The new Google workspace surface (built atop ADR-0004 / 0006 / 0009)
exposes a "Draft response" button on a selected Gmail message. The
first cut used a deterministic, template-only draft so we could ship
without crossing the §2 boundary. That template is safe — it never
fabricates content — but it is also obviously a placeholder: it
greets the sender, inserts `[Your reply here]`, and quotes the
original. Labeeb still writes the whole reply.

The product intent recorded in the workspace task is to have Labz
produce a useful first draft from the original message and the
configured Labeeb identity, while never sending it automatically and
never silently logging the body.

This ADR is the LLM-routing ADR §2 calls for, narrowly authorising
**one** additional `LlmProvider` consumer for that one purpose.

## Decision

1. **One additional authorised LLM-consumer path.**

   | Path                                  | Risk class | Action class                       | Provider seam |
   |---------------------------------------|------------|------------------------------------|---------------|
   | `POST /api/google/gmail/draft-suggest` | low       | `google.gmail.draft.suggest`        | `LlmProvider` |

   No other LLM call paths are unblocked. Adding a second consumer
   after this one still requires a fresh ADR.

2. **Reads original message context server-side.** The route takes a
   Gmail message id (and an optional `userHint` string from Labeeb),
   loads the message via the existing `gmail.modify` scope, and
   passes a minimised representation (sender display name, subject,
   plain-text body, threading hints) into the LLM call. The browser
   never sends the original message body — it is read server-side
   from Google so a tampered client cannot exfiltrate inbox content
   through the prompt path.

3. **Output is suggestion only.** The response carries a generated
   plain-text body and nothing more. The route **never** prepares a
   send, **never** opens an approval, and **never** writes to Google.
   Sending follows the existing ADR-0006 prepare → fresh-approval →
   send pipeline; this ADR does not loosen that gate.

4. **Risk class — low — justification.**
   - No external system state is changed by the LLM call.
   - No tool-use, no function-calling, no integrations exposed to
     the model.
   - The model output never reaches Gmail without an additional,
     fresh per-action approval at send time (ADR-0006).
   - The data class read into the prompt is *Labeeb's own inbox*,
     and the route is authenticated by the same single-user
     posture the rest of the backend assumes.
   - The model is instructed to leave bracketed placeholders when
     a reply depends on information it cannot know — never to
     fabricate commitments, dates, money, or relationships.

5. **Body never written to the audit log.** Per the §5 discipline
   of ADR-0009, the audit entry for this action class records:
   - source `messageId`, source `threadId`
   - character length of the original message body
   - character length of the generated draft
   - LLM provider id + model id + token usage + latency
   - outcome (success / fallback / failure)

   The original body, the generated body, and any `userHint` are
   **never** recorded. (This is the same posture as
   `google.gmail.send.prepare`, which logs length-only.)

6. **Conservative system prompt.** The system prompt lives at
   `apps/backend/src/services/gmail-draft.system-prompt.ts`
   (checked in, reviewable). It tells the model:
   - It is acting as Labeeb and drafting a reply Labeeb will review
     before sending.
   - It must not invent commitments, dates, prices, names of
     people Labeeb has not mentioned, or links.
   - When the right reply depends on unknown information, it must
     leave a bracketed placeholder (e.g. `[confirm the date]`).
   - The output is plain text — no HTML, no markdown headings,
     no signature blocks unless Labeeb's identity provides one.
   - It must not fabricate quoted sections of the original.

7. **Graceful degradation.** If `OPENAI_API_KEY` is missing, the
   provider returns 503 from `complete`. The route surfaces this as
   a typed `ErrorEnvelope` with `service_unavailable`. The frontend
   then falls back to the deterministic template draft. The product
   is never broken by an unconfigured LLM — drafts always exist; the
   only difference is quality.

8. **Rate-limited per-process.** The service enforces 10
   draft-suggest calls per rolling 60 seconds (same window as
   `prepare-send`). Rate-limit hits return `rate_limited`, not 5xx.

9. **No multi-recipient generation.** The suggestion is the body of
   a reply to the original sender. It does not invent CC / BCC
   recipients, and the route does not accept recipient overrides.

## Consequences

What this unblocks:
- Frontend can show genuinely useful first drafts.
- A path now exists for a future ADR to add, for example, calendar
  smart-suggest or briefing-summaries on top of the same seam.

What this does **not** unblock:
- Any other LLM consumer outside `draft-suggest` and `/api/chat`.
- Auto-send. Sends still require a fresh per-action approval
  (ADR-0006), regardless of how the body was produced.
- Logging the body. The §5 length-only discipline applies even at
  failure paths.

Docs updated together with this ADR:
- `docs/integrations/google.md` §5 (new action-class row).
- `docs/risk-model/action-risk-classification.md` (new row in the
  ADR-0009 §2 table; `google.gmail.draft.suggest` is low, no fresh
  approval).
- `apps/backend/CLAUDE.md` §2 (note that ADR-0011 has authorised
  the second `LlmProvider` consumer; adding a third still requires
  a new ADR).

## Alternatives considered

- **Stay on the template-only draft.** Lowest risk, but the workspace
  task explicitly asks for a useful first draft, and the template is
  visibly a placeholder. Rejected because the goal is *helpful*, not
  *defensible-but-useless*.
- **Generate drafts in the browser by calling an LLM directly.**
  Violates `apps/frontend/CLAUDE.md` §2 (no direct third-party calls
  from the browser) and §3 (no credentials in client code). Hard no.
- **Reuse `POST /api/chat` from the frontend with a structured prompt.**
  This works around the §2 rule technically but smuggles a second
  consumer behind the first, with no audit-class distinction and no
  body-length-only discipline. Rejected — the right move is to name
  the new consumer and bound it.
- **Authorise the model to draft and stage a Gmail draft.** Mixing
  generation and creation-of-side-effect makes the path harder to
  reason about. Rejected: ADR-0011 only generates text; staging /
  sending stays on the existing ADR-0006 / 0009 pipeline.

## Open follow-ups

- A future ADR can authorise the same draft-suggest path against an
  alternative provider for offline / private inference. The
  `LlmProvider` interface is the swap point.
- A future ADR can authorise calendar-event-suggest or
  briefing-summary on the same seam. Each will be its own ADR with
  its own action class.
