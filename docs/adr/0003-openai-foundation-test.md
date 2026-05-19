# ADR-0003 — OpenAI as the foundation-test LLM provider

- **Status:** Accepted
- **Date:** 2026-05-13
- **Owner:** Labeeb

## Context

The foundation slice ([ADR-0002](./0002-foundation-stack.md)) gave Labz a
runnable backend and frontend but no LLM call path. The next foundation
piece is a server-side, end-to-end "talk to Labz" loop:

- The browser sends a prompt to `apps/backend/`.
- The backend runs the request through the permission / risk-classification
  and audit-log scaffolds.
- The backend (and only the backend) calls an LLM provider with a
  system prompt that constrains Labz's behavior.
- The response and a redacted trace are returned to the frontend.

[ADR-0001](./0001-decisions-deferred.md) item #8 deferred LLM provider
selection and routing policy. This ADR narrowly authorizes OpenAI for
the foundation-test path only, so the seams above can be built and
exercised. It does **not** commit Labz to OpenAI as the production
provider, nor authorize OpenAI for any flow other than the test
endpoint.

## Decision

1. **Authorized scope:** OpenAI is the LLM provider for `POST /api/chat`
   in the foundation slice. No other code path may call OpenAI.
2. **Default model:** `gpt-4o-mini` (`OPENAI_MODEL` env var overrides for
   local experimentation). The choice is deliberately small / cheap /
   recent — this is a foundation-test, not a production routing policy.
3. **Provider seam:** The OpenAI client lives in
   `apps/backend/src/providers/openai.ts`. The chat service in
   `apps/backend/src/services/chat.ts` is provider-agnostic and
   receives an `LlmProvider` interface so a future ADR can swap or
   route between providers without touching service or route code.
4. **Server-side only.** The API key is loaded from `OPENAI_API_KEY` via
   the backend's config loader and is **never** sent to or accessible
   from the browser. The frontend has no concept of which provider is
   in use.
5. **Risk class:** The chat endpoint executes a **low-risk** action class
   (`labz.chat.test`). Justification per
   [`../risk-model/action-risk-classification.md`](../risk-model/action-risk-classification.md):
   - No external system state is changed by the model call.
   - The model has no tool-use, no function-calling, no integrations.
   - The data class is "user-supplied prompt + model output"; nothing
     from Labeeb's accounts is read.
   - The system prompt explicitly tells the model it has no tools and
     cannot act on Labeeb's behalf.
6. **Audit:** Every chat call produces an audit-log entry capturing the
   prompt, redacted system prompt id, model id, token usage, latency,
   and outcome. (See limitations below: audit storage is in-memory in
   this slice.)
7. **Safety prompt:** The system prompt for the test chat states
   that Labz is in foundation-test mode, has no tools, cannot read
   accounts, cannot send messages or take actions, and must surface
   anything it would "want to do" as a description rather than an
   attempt to do it. The prompt body is checked in as
   `apps/backend/src/services/chat.system-prompt.ts` so it is reviewable.
8. **Graceful degradation:** If `OPENAI_API_KEY` is missing or empty,
   `POST /api/chat` returns `503 service_unavailable` with a typed
   `ErrorEnvelope` and a clear message; the process does not crash and
   no other endpoint is impacted.

## Consequences

What this unblocks:

- A real, server-side, audited LLM call path that the rest of the
  backend's scaffolds (permissions, approvals, audit) can be
  validated against.
- The frontend can render a working "talk to Labz" exchange without
  any new client-side capabilities.

What this **does not** unblock (still requires its own ADR):

- LLM routing policy (multi-provider, model selection by data class).
- Function-calling, tool-use, or any agent that lets the model
  trigger external action.
- Streaming responses (the foundation slice returns a single JSON
  payload).
- Long-term audit-log storage (in-memory only — see ADR-0002
  consequences). The audit-tier ADR is still required before any
  high-risk action runs.
- Use of OpenAI for any other endpoint, including drafts, summaries,
  classifications, or background workers.

Downsides accepted:

- A specific vendor is now mentioned in code and config. The seam
  (`LlmProvider` interface) keeps the swap cost small if the routing
  ADR later picks differently.
- The default model name is a vendor-specific string. When the
  routing ADR lands, this becomes data, not a default.

Docs updated as part of this ADR:

- `apps/backend/README.md` documents the chat endpoint and the
  missing-key behavior.
- `apps/backend/CLAUDE.md` adds an "OpenAI is the only authorized
  provider, only for `/api/chat`" hard rule.
- `docs/context/open-questions.md` cross-links this ADR for item #8.

## Alternatives considered

- **Defer the LLM provider entirely.** Rejected: every other safety
  scaffold (permissions, audit, approval) needs at least one real
  action path to be validated. A pure stub does not exercise the seams.
- **Multi-provider abstraction in this slice.** Rejected for now: an
  abstraction with one consumer is a wrong abstraction. The
  `LlmProvider` interface is enough seam to add a second provider in
  the routing ADR.
- **Anthropic / Gemini / local model.** All viable; OpenAI was picked
  because the user-provided `.env` already contains an `OPENAI_API_KEY`.
  Picking another provider would have invented a credential the user
  has not provisioned (violates root `CLAUDE.md` §6).

## Open follow-ups

- LLM routing policy ADR — multi-provider, data-class-aware routing.
- Durable audit-log storage ADR before any high-risk action runs.
- Tool-use / function-calling ADR — required before the model can
  trigger any agent action.
- Streaming-response ADR — required before /api/chat streams.
