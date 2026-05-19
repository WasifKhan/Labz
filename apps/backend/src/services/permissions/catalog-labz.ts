import type { ActionDescriptor } from "./_types.js";

export const LABZ_CATALOG: Record<string, ActionDescriptor> = {
  "labz.chat.test": {
    actionClass: "labz.chat.test",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Send a prompt to the foundation-test LLM provider. No tools, " +
      "no external actions, no account access.",
    requiresFreshApproval: false,
  },
  "labz.chat.route": {
    actionClass: "labz.chat.route",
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
  "labz.voice.speak": {
    actionClass: "labz.voice.speak",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Synthesize a short utterance via the configured neural-TTS " +
      "provider (OpenAI TTS, ADR-0020). Reads a text string, returns " +
      "audio bytes; modifies no external state.",
    requiresFreshApproval: false,
  },
  "labz.voice.verify": {
    actionClass: "labz.voice.verify",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Score minimized browser-derived acoustic features against Labz's " +
      "active voice profile before admitting voice input. Raw microphone " +
      "audio never leaves the browser and no biometric template is stored.",
    requiresFreshApproval: false,
  },
  "labz.approvals.list": {
    actionClass: "labz.approvals.list",
    riskClass: "low",
    reversibility: "reversible",
    description: "List pending approval requests.",
    requiresFreshApproval: false,
  },
  "labz.approvals.decide": {
    actionClass: "labz.approvals.decide",
    riskClass: "low",
    reversibility: "irreversible",
    description:
      "Grant or deny a pending approval request. The decision itself " +
      "is recorded; the downstream action is what it gates.",
    requiresFreshApproval: false,
  },
  "labz.audit.read": {
    actionClass: "labz.audit.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read entries from the audit log.",
    requiresFreshApproval: false,
  },
  "labz.integrations.list": {
    actionClass: "labz.integrations.list",
    riskClass: "low",
    reversibility: "reversible",
    description: "List integration descriptors and their authorization state.",
    requiresFreshApproval: false,
  },
  "labz.people.read": {
    actionClass: "labz.people.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read the people-memory roster (ADR-0034). Read-only metadata: " +
      "canonical name, group, relationship summary, traits. Joking / " +
      "private / serious packets are chat-prompt only and never returned.",
    requiresFreshApproval: false,
  },
  // Persistent memory store (ADR-0021). Single-user, local-only.
  // All four classes are low-risk: nothing here reaches a third
  // party, and read/write/delete are reversible by the user (the
  // delete just removes a row from the local SQLite). Inspecting
  // and revoking memory must be a first-class capability — see
  // root CLAUDE.md §4 and docs/memory/memory-architecture.md.
  "labz.memory.read": {
    actionClass: "labz.memory.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read durable memory records (facts, preferences, corrections, " +
      "themes, projects, relationships, notes) from the local SQLite " +
      "memory store.",
    requiresFreshApproval: false,
  },
  "labz.memory.write": {
    actionClass: "labz.memory.write",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Upsert a durable memory record. Salience and source are " +
      "captured; the audit entry records record-kind + source + " +
      "content-length, never the content itself when source is " +
      "marked sensitive.",
    requiresFreshApproval: false,
  },
  "labz.memory.delete": {
    actionClass: "labz.memory.delete",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Delete a durable memory record. Idempotent; audit entry " +
      "records whether a row was actually removed.",
    requiresFreshApproval: false,
  },
  "labz.memory.extract": {
    actionClass: "labz.memory.extract",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Opportunistic LLM-driven extraction of durable memory " +
      "candidates from a conversation turn. The extractor never " +
      "auto-promotes a candidate to durable storage without first " +
      "running it through the memory-write action class.",
    requiresFreshApproval: false,
  },
  "labz.memory.drive-sync": {
    actionClass: "labz.memory.drive-sync",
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
  "labz.memory.gmail-sync": {
    actionClass: "labz.memory.gmail-sync",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Sync recent Gmail message bodies into the local durable memory " +
      "store. Uses the existing Gmail read/modify scope; never writes " +
      "back to Gmail. Audit entries record counts and message ids only, " +
      "never email body content.",
    requiresFreshApproval: false,
  },
  "labz.conversation.write": {
    actionClass: "labz.conversation.write",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Append a chat message (user, assistant, system, or event) to " +
      "the persistent conversation log. Retention is one year by " +
      "default (configurable per ADR-0021).",
    requiresFreshApproval: false,
  },
  "labz.conversation.read": {
    actionClass: "labz.conversation.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read recent conversation messages and session summaries.",
    requiresFreshApproval: false,
  },
  "labz.context.startup": {
    actionClass: "labz.context.startup",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Assemble the startup-context bundle (recent conversation " +
      "summary, durable memory, widget snapshots, Drive truth/diary " +
      "digests). Read-only across every source it consults.",
    requiresFreshApproval: false,
  },
  // ADR-0023 — semantic-retrieval embeddings.
  "labz.memory.embed.write": {
    actionClass: "labz.memory.embed.write",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Persist or overwrite the embedding vector for a durable " +
      "memory record. Audit entry records record id, model, and " +
      "dim — never the vector contents.",
    requiresFreshApproval: false,
  },
  "labz.memory.embed.read": {
    actionClass: "labz.memory.embed.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read embedding vectors during semantic retrieval. Internal " +
      "consumer is MemoryStoreService.retrieve(); never exposed " +
      "through a public route.",
    requiresFreshApproval: false,
  },
  "labz.memory.embed.backfill": {
    actionClass: "labz.memory.embed.backfill",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "One-shot backfill pass that embeds every memory record " +
      "without an embedding row (or whose row uses a different " +
      "model than the current configured one).",
    requiresFreshApproval: false,
  },
  // ADR-0024 — scheduled memory tasks.
  "labz.memory.rollup": {
    actionClass: "labz.memory.rollup",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Episodic-to-durable rollup pass. Promotes recurring chat " +
      "phrases into durable `theme` memory records via a stable " +
      "key, so the upsert is idempotent across passes.",
    requiresFreshApproval: false,
  },
  "labz.memory.session.summarize": {
    actionClass: "labz.memory.session.summarize",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Refresh the rolling summary for a single conversation " +
      "session. Best-effort LLM call; fails open with a trivial " +
      "metadata-only summary when the LLM is unavailable.",
    requiresFreshApproval: false,
  },
  "labz.memory.scheduler.tick": {
    actionClass: "labz.memory.scheduler.tick",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Marker class for scheduled-task audit entries. Surfaces in " +
      "the audit timeline so a missed or runaway scheduled pass " +
      "is greppable. The wrapped task is logged separately by its " +
      "own action class.",
    requiresFreshApproval: false,
  },
  "labz.widget.snapshot.write": {
    actionClass: "labz.widget.snapshot.write",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Persist a compact widget-state snapshot the startup context " +
      "bundle can quote without re-fetching every panel.",
    requiresFreshApproval: false,
  },
};
