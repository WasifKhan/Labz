import type { ActionDescriptor } from "./_types.js";

export const WAZ_CATALOG: Record<string, ActionDescriptor> = {
  "waz.chat.test": {
    actionClass: "waz.chat.test",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Send a prompt to the foundation-test LLM provider. No tools, " +
      "no external actions, no account access.",
    requiresFreshApproval: false,
  },
  "waz.chat.route": {
    actionClass: "waz.chat.route",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Two-pass chat router: a classifier LLM call selects at most one " +
      "structured tool (email.compose preview, calendar.upcoming read, " +
      "memory.search). Tool execution is delegated to the tool's own " +
      "action class; the router itself never sends, deletes, posts, or " +
      "writes external state.",
    requiresFreshApproval: false,
  },
  "waz.voice.speak": {
    actionClass: "waz.voice.speak",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Synthesize a short utterance via the configured neural-TTS " +
      "provider (OpenAI TTS, ADR-0020). Reads a text string, returns " +
      "audio bytes; modifies no external state.",
    requiresFreshApproval: false,
  },
  "waz.voice.verify": {
    actionClass: "waz.voice.verify",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Score minimized browser-derived acoustic features against Waz's " +
      "active voice profile before admitting voice input. Raw microphone " +
      "audio never leaves the browser and no biometric template is stored.",
    requiresFreshApproval: false,
  },
  "waz.approvals.list": {
    actionClass: "waz.approvals.list",
    riskClass: "low",
    reversibility: "reversible",
    description: "List pending approval requests.",
    requiresFreshApproval: false,
  },
  "waz.approvals.decide": {
    actionClass: "waz.approvals.decide",
    riskClass: "low",
    reversibility: "irreversible",
    description:
      "Grant or deny a pending approval request. The decision itself " +
      "is recorded; the downstream action is what it gates.",
    requiresFreshApproval: false,
  },
  "waz.audit.read": {
    actionClass: "waz.audit.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read entries from the audit log.",
    requiresFreshApproval: false,
  },
  "waz.integrations.list": {
    actionClass: "waz.integrations.list",
    riskClass: "low",
    reversibility: "reversible",
    description: "List integration descriptors and their authorization state.",
    requiresFreshApproval: false,
  },
  "waz.people.read": {
    actionClass: "waz.people.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read the people-memory roster (ADR-0034). Read-only metadata: " +
      "canonical name, group, relationship summary, traits. Joking / " +
      "private / serious packets are chat-prompt only and never returned.",
    requiresFreshApproval: false,
  },
  // waz.captcha.solve — ADR-0019 Band A.
  //
  // Sub-action invoked by the ADR-0018 browser-driver when a CAPTCHA
  // is detected on the apply page AND CAPTCHA_SOLVER_LIVE=true AND
  // the (parentActionClass, challengeType) pair is in
  // CAPTCHA_SOLVER_ALLOWLIST. Consent is inherited from the parent
  // jobs.application.apply attempt — no fresh approval is requested
  // (same construction ADR-0018 uses for its other sub-steps). Per
  // ADR-0019 the action is medium-risk: it produces a third-party
  // state change (token issued against Wasif's solver account) but
  // does not itself mutate the apply target; the apply submit that
  // consumes the token is the high-impact event and remains under
  // jobs.application.apply's own classification. Outside Band A
  // (any parentActionClass other than jobs.application.apply or
  // jobs.application.submit), the solver service rejects the call;
  // this descriptor is not a back door to enable Band B / C.
  "waz.captcha.solve": {
    actionClass: "waz.captcha.solve",
    riskClass: "medium",
    reversibility: "irreversible",
    description:
      "Route a detected CAPTCHA challenge through the configured " +
      "third-party solver (currently 2Captcha) and return a response " +
      "token to the parent action. Authorized by ADR-0019 Band A — " +
      "only the jobs.application.* parent classes may invoke. Gated " +
      "by CAPTCHA_SOLVER_LIVE + per-(action, challenge) allowlist + " +
      "local rate-limit floor. Consent inherited from parent action; " +
      "no fresh approval.",
    requiresFreshApproval: false,
  },
  // Persistent memory store (ADR-0021). Single-user, local-only.
  // All four classes are low-risk: nothing here reaches a third
  // party, and read/write/delete are reversible by the user (the
  // delete just removes a row from the local SQLite). Inspecting
  // and revoking memory must be a first-class capability — see
  // root CLAUDE.md §4 and docs/memory/memory-architecture.md.
  "waz.memory.read": {
    actionClass: "waz.memory.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read durable memory records (facts, preferences, corrections, " +
      "themes, projects, relationships, notes) from the local SQLite " +
      "memory store.",
    requiresFreshApproval: false,
  },
  "waz.memory.write": {
    actionClass: "waz.memory.write",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Upsert a durable memory record. Salience and source are " +
      "captured; the audit entry records record-kind + source + " +
      "content-length, never the content itself when source is " +
      "marked sensitive.",
    requiresFreshApproval: false,
  },
  "waz.memory.delete": {
    actionClass: "waz.memory.delete",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Delete a durable memory record. Idempotent; audit entry " +
      "records whether a row was actually removed.",
    requiresFreshApproval: false,
  },
  "waz.memory.extract": {
    actionClass: "waz.memory.extract",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Opportunistic LLM-driven extraction of durable memory " +
      "candidates from a conversation turn. The extractor never " +
      "auto-promotes a candidate to durable storage without first " +
      "running it through the memory-write action class.",
    requiresFreshApproval: false,
  },
  "waz.memory.drive-sync": {
    actionClass: "waz.memory.drive-sync",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Sync Drive truth-folder and diary content into the durable " +
      "memory store. Uses the existing Drive read scope; never " +
      "writes back to Drive. Change detection avoids re-summarising " +
      "files whose modifiedTime / etag has not advanced since the " +
      "last successful sync.",
    requiresFreshApproval: false,
  },
  "waz.memory.gmail-sync": {
    actionClass: "waz.memory.gmail-sync",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Sync recent Gmail message bodies into the local durable memory " +
      "store. Uses the existing Gmail read/modify scope; never writes " +
      "back to Gmail. Audit entries record counts and message ids only, " +
      "never email body content.",
    requiresFreshApproval: false,
  },
  "waz.conversation.write": {
    actionClass: "waz.conversation.write",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Append a chat message (user, assistant, system, or event) to " +
      "the persistent conversation log. Retention is one year by " +
      "default (configurable per ADR-0021).",
    requiresFreshApproval: false,
  },
  "waz.conversation.read": {
    actionClass: "waz.conversation.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read recent conversation messages and session summaries.",
    requiresFreshApproval: false,
  },
  "waz.context.startup": {
    actionClass: "waz.context.startup",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Assemble the startup-context bundle (recent conversation " +
      "summary, durable memory, widget snapshots, Drive truth/diary " +
      "digests). Read-only across every source it consults.",
    requiresFreshApproval: false,
  },
  // ADR-0023 — semantic-retrieval embeddings.
  "waz.memory.embed.write": {
    actionClass: "waz.memory.embed.write",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Persist or overwrite the embedding vector for a durable " +
      "memory record. Audit entry records record id, model, and " +
      "dim — never the vector contents.",
    requiresFreshApproval: false,
  },
  "waz.memory.embed.read": {
    actionClass: "waz.memory.embed.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read embedding vectors during semantic retrieval. Internal " +
      "consumer is MemoryStoreService.retrieve(); never exposed " +
      "through a public route.",
    requiresFreshApproval: false,
  },
  "waz.memory.embed.backfill": {
    actionClass: "waz.memory.embed.backfill",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "One-shot backfill pass that embeds every memory record " +
      "without an embedding row (or whose row uses a different " +
      "model than the current configured one).",
    requiresFreshApproval: false,
  },
  // ADR-0024 — scheduled memory tasks.
  "waz.memory.rollup": {
    actionClass: "waz.memory.rollup",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Episodic-to-durable rollup pass. Promotes recurring chat " +
      "phrases into durable `theme` memory records via a stable " +
      "key, so the upsert is idempotent across passes.",
    requiresFreshApproval: false,
  },
  "waz.memory.session.summarize": {
    actionClass: "waz.memory.session.summarize",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Refresh the rolling summary for a single conversation " +
      "session. Best-effort LLM call; fails open with a trivial " +
      "metadata-only summary when the LLM is unavailable.",
    requiresFreshApproval: false,
  },
  "waz.memory.scheduler.tick": {
    actionClass: "waz.memory.scheduler.tick",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Marker class for scheduled-task audit entries. Surfaces in " +
      "the audit timeline so a missed or runaway scheduled pass " +
      "is greppable. The wrapped task is logged separately by its " +
      "own action class.",
    requiresFreshApproval: false,
  },
  "waz.widget.snapshot.write": {
    actionClass: "waz.widget.snapshot.write",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Persist a compact widget-state snapshot the startup context " +
      "bundle can quote without re-fetching every panel.",
    requiresFreshApproval: false,
  },
};
