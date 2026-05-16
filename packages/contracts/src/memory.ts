// ---------- Memory & persistent context (ADR-0021) ---------------------

/** Stable kinds for durable memory records. */
export type MemoryRecordKind =
  | "fact"
  | "preference"
  | "correction"
  | "instruction"
  | "theme"
  | "project"
  | "relationship"
  | "note";

/** Origin of a durable memory record. */
export type MemoryRecordSource =
  | "user"
  | "inferred"
  | "system"
  | "drive"
  | "diary"
  | "gmail";

export interface MemoryRecord {
  id: string;
  kind: MemoryRecordKind;
  /** Optional canonical slug for dedupe; null for free-form notes. */
  key: string | null;
  content: string;
  source: MemoryRecordSource;
  /** Back-pointer into a conversation message when extracted from chat. */
  sourceMessageId: string | null;
  sourceLabel: string;
  /** 0..100. Higher records win when retrieval truncates. */
  salience: number;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
}

export type ConversationMessageRole = "user" | "assistant" | "system" | "event";

export interface ConversationMessage {
  id: string;
  sessionId: string;
  role: ConversationMessageRole;
  content: string;
  surface: string;
  importance: number;
  tags: string[];
  extractedMemoryIds: string[];
  createdAt: string;
}

export interface ConversationSession {
  id: string;
  surface: string;
  startedAt: string;
  lastMessageAt: string;
  messageCount: number;
  summary: string;
  summaryUpdatedAt: string | null;
}

/**
 * POST /api/chat — now carries an optional sessionId so the backend
 * threads each message into the persistent conversation log. When
 * sessionId is omitted, the server starts a new session and returns
 * its id in the response (the frontend should latch it in
 * localStorage so refreshes stay in the same conversation).
 *
 * The session id is intentionally chosen by the frontend (it knows
 * when a user dismisses or rotates conversation context) — the
 * backend just persists what arrives.
 */
export interface ChatSessionExtension {
  /** Optional client-stable conversation id (UUIDv4 recommended). */
  sessionId?: string;
  /** Optional source surface (defaults to "chat"). */
  surface?: string;
}

export interface ChatResponseSessionExtension {
  /** Echoed back so the frontend can latch a freshly-minted session. */
  sessionId: string;
  /** Per-message ids the backend just persisted. */
  userMessageId: string;
  assistantMessageId: string;
}

/** Source-specific memory summary (Drive truth folder, diary, etc.). */
export interface MemorySourceSummary {
  id: string;
  kind: string;
  externalId: string;
  externalRevision: string | null;
  externalModifiedAt: string | null;
  label: string;
  summary: string;
  byteSize: number;
  processedAt: string;
  error: string | null;
}

export type ContextSourceReadyState =
  | "ready"
  | "loading"
  | "partial"
  | "not-configured"
  | "not-connected"
  | "scope-missing"
  | "empty"
  | "error";

export interface ContextSourceReadiness {
  id: "gmail" | "drive" | "diary" | "calendar" | string;
  label: string;
  state: ContextSourceReadyState;
  indexedRecords: number;
  indexedSources: number;
  lastIndexedAt: string | null;
  reason: string;
}

/**
 * GET /api/context/startup — the bootstrap context bundle Waz uses
 * to feel like a continuing relationship instead of a fresh chatbot.
 * Every field is best-effort: an integration that is not configured
 * surfaces as an empty list / null, never an error. The frontend
 * displays a single "Loading your context…" state while this is
 * in flight; the response is also pulled into the chat system
 * prompt on the next /api/chat call.
 */
export interface StartupContextResponse {
  generatedAt: string;
  /** Identity record (display name, primary email) for personalisation. */
  identity: {
    displayName: string | null;
    primaryEmail: string | null;
  };
  /** Durable memory records ranked by salience + recency. */
  durableMemory: MemoryRecord[];
  /** Compact rolling summaries of the N most-recent conversation sessions. */
  recentConversations: Array<{
    session: ConversationSession;
    excerpt: ConversationMessage[];
  }>;
  /** Currently-open threads inferred from durable-memory `project`/`theme` rows. */
  openThreads: Array<{ key: string | null; content: string; updatedAt: string }>;
  /** Prioritized Google Drive source summaries from the last sync. */
  driveTruth: MemorySourceSummary[];
  /** Last-known widget summaries (jobs, banking, calendar, etc.). */
  widgetSnapshots: Array<{ key: string; payload: unknown; capturedAt: string }>;
  /** Per-source boot/readiness state for personal context ingestion. */
  sourceReadiness: ContextSourceReadiness[];
  /** Free-form per-source loading notes shown in the UI. */
  notes: string[];
}

export interface ContextReadinessResponse {
  generatedAt: string;
  sources: ContextSourceReadiness[];
}

export interface PersonalContextSyncResponse {
  generatedAt: string;
  sources: ContextSourceReadiness[];
  recordsTouched: number;
}

/** GET /api/memory — flat list of durable-memory records. */
export interface MemoryListResponse {
  records: MemoryRecord[];
  total: number;
  timestamp: string;
}

/** PUT /api/memory — upsert a durable memory record. */
export interface MemoryUpsertRequest {
  id?: string;
  kind: MemoryRecordKind;
  key?: string | null;
  content: string;
  source?: MemoryRecordSource;
  sourceLabel?: string;
  salience?: number;
  expiresAt?: string | null;
}

export interface MemoryUpsertResponse {
  record: MemoryRecord;
  auditId: string;
}

/** DELETE /api/memory/:id — revoke a durable memory record. */
export interface MemoryDeleteResponse {
  id: string;
  deleted: boolean;
  auditId: string;
  timestamp: string;
}

/** GET /api/conversations — list of recent sessions for inspection. */
export interface ConversationListResponse {
  sessions: ConversationSession[];
  timestamp: string;
}

/** GET /api/conversations/:id — full message log for a session. */
export interface ConversationDetailResponse {
  session: ConversationSession;
  messages: ConversationMessage[];
  timestamp: string;
}

/**
 * POST /api/memory/sync-drive — kick off prioritized Google Drive memory sync.
 * Body is empty. The service lists Drive metadata, filters to the
 * hardcoded ADR-0028 priority set, and indexes only selected files.
 */
export interface DriveTruthSyncResponse {
  /**
   * Per-source summary of what changed since the last successful
   * sync: which files were reprocessed, which were skipped due to
   * matching change-detection metadata, and which errored.
   */
  folders: Array<{
    kind: "truth-objective" | "truth-subjective" | "diary" | string;
    folderId: string;
    state:
      | "not-configured"
      | "not-connected"
      | "ok"
      | "partial"
      | "error";
    reason: string;
    processed: number;
    skipped: number;
    errors: number;
  }>;
  generatedAt: string;
  /** Total durable-memory records refreshed by this sync. */
  recordsTouched: number;
}

// ---------- Semantic memory retrieval (ADR-0023) -----------------------

/**
 * POST /api/memory/embed-backfill — one-shot pass that embeds every
 * `memory_records` row that lacks an embedding row (or whose
 * embedding row is stamped with a different model than the current
 * configured one). Returns counts only; never the vectors.
 */
export interface MemoryEmbedBackfillResponse {
  /** Records whose embedding was missing AND was generated by this pass. */
  embedded: number;
  /** Records skipped because the configured embedding model is disabled. */
  skipped: number;
  /** Records that errored mid-pass. */
  errors: number;
  /** Records inspected total. */
  total: number;
  /** Embedding model the pass used. */
  model: string;
  /** Vector dimension the pass produced. */
  dim: number;
  generatedAt: string;
}

// ---------- Scheduled memory tasks (ADR-0024) -------------------------

/**
 * POST /api/memory/rollup — kick off an episodic-to-durable rollup
 * pass. Heuristic: phrases that recur across distinct chat
 * sessions get promoted into `theme` durable-memory records.
 */
export interface MemoryRollupResponse {
  /** Distinct candidate phrases observed in the window. */
  candidates: number;
  /** Candidates promoted into a durable theme record. */
  promoted: number;
  /** Candidates whose theme record already existed (idempotent upsert). */
  refreshed: number;
  /** Windows-scanned message count. */
  messageWindow: number;
  generatedAt: string;
}

/**
 * POST /api/memory/sessions/:id/summarize — refresh the rolling
 * summary for a single conversation session.
 */
export interface MemorySessionSummarizeResponse {
  sessionId: string;
  summary: string;
  summaryUpdatedAt: string;
  /** Whether the LLM was used (false ⇒ trivial fallback summary). */
  usedLlm: boolean;
}
