import type { AuditEntry, AuditOutcome, Reversibility, RiskClass } from "@waz/contracts";

import {
  ForbiddenError,
  ServiceUnavailableError,
} from "../errors.js";

import type { AuditLog } from "./audit.js";

/**
 * Permission / risk-classification.
 *
 * Contract (docs/risk-model/action-risk-classification.md and root
 * CLAUDE.md §5):
 *   - Every action is risk-classified before execution.
 *   - Unclassified actions never run.
 *   - High-risk actions ALWAYS require fresh per-action approval.
 *   - Standing approvals are limited to medium-risk classes.
 *
 * Current shape:
 *   - Single principal: Wasif (ADR-0007). No multi-user logic.
 *   - Action catalog is declared statically below. New actions MUST
 *     be added here BEFORE any code path can execute them — that is
 *     the invariant.
 *   - Each ADR that authorizes a surface extends this catalog; the
 *     scoped `apps/backend/CLAUDE.md` enumerates the authorized
 *     OpenAI consumers as a separate Hard Rule.
 *
 * When the runtime becomes its own process, this module is the seam
 * the runtime's Identity / Permissioning agent takes over; today the
 * backend-side `authorize()` IS that agent's enforcement point.
 */

export type Principal =
  /** The local user, currently the only principal. */
  | { kind: "user"; id: "wasif" }
  /** An internal subsystem acting on Waz's behalf (e.g. background worker). */
  | { kind: "subsystem"; id: string };

export interface ActionDescriptor {
  actionClass: string;
  riskClass: RiskClass;
  reversibility: Reversibility;
  /** Human-readable description. Shown in approval prompts when applicable. */
  description: string;
  /** Whether a per-action approval is required regardless of standing approvals. */
  requiresFreshApproval: boolean;
}

/**
 * Static action catalog. Each action a route or service can execute
 * MUST appear here. Unknown ids throw — this is intentional (root
 * CLAUDE.md §5.2: unclassified actions don't run).
 */
const CATALOG: Record<string, ActionDescriptor> = {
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
  "weather.current.read": {
    actionClass: "weather.current.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read current public weather and short hourly forecast for a configured location.",
    requiresFreshApproval: false,
  },
  // Google read-only foundation surfaces (ADR-0004).
  "google.oauth.connect": {
    actionClass: "google.oauth.connect",
    riskClass: "low",
    reversibility: "reversible",
    description: "Issue a Google OAuth consent URL.",
    requiresFreshApproval: false,
  },
  "google.oauth.callback": {
    actionClass: "google.oauth.callback",
    riskClass: "low",
    reversibility: "reversible",
    description: "Exchange a Google OAuth authorization code for tokens.",
    requiresFreshApproval: false,
  },
  "google.oauth.disconnect": {
    actionClass: "google.oauth.disconnect",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Delete the locally-stored Google tokens and best-effort revoke them upstream.",
    requiresFreshApproval: false,
  },
  "google.identity.read": {
    actionClass: "google.identity.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read the connected Google account's email and display name.",
    requiresFreshApproval: false,
  },
  "google.gmail.snippet.read": {
    actionClass: "google.gmail.snippet.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "List the most recent Gmail inbox messages as minimised snippets.",
    requiresFreshApproval: false,
  },
  "google.gmail.message.read": {
    actionClass: "google.gmail.message.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read a single Gmail message's plain-text body, headers, and attachment metadata. " +
      "Body content is never written to the audit log; only character length is recorded.",
    requiresFreshApproval: false,
  },
  "google.gmail.attachment.read": {
    actionClass: "google.gmail.attachment.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Fetch the bytes of a single attachment on a Gmail message and stream " +
      "them to the operator. Uses the existing gmail.modify scope (which " +
      "subsumes read). Attachment bytes are never written to the audit log; " +
      "only filename, mime type, and byte count are recorded.",
    requiresFreshApproval: false,
  },
  "google.gmail.suggest.recipients": {
    actionClass: "google.gmail.suggest.recipients",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Derive unique sender addresses from the connected Gmail account's " +
      "recent inbox to power the compose-recipient autocomplete. Uses the " +
      "existing gmail.readonly scope; no Contacts scope is required.",
    requiresFreshApproval: false,
  },
  "google.gmail.send.prepare": {
    actionClass: "google.gmail.send.prepare",
    riskClass: "medium",
    reversibility: "reversible",
    description:
      "Validate a plain-text Gmail send (recipient, subject, body) and " +
      "open an approval. Never touches Gmail; the prepared draft only " +
      "lives in this process until the approval is granted.",
    requiresFreshApproval: false,
  },
  "google.gmail.send.execute": {
    actionClass: "google.gmail.send.execute",
    riskClass: "high",
    reversibility: "irreversible",
    description:
      "Send a previously-prepared plain-text Gmail message from the " +
      "connected account. ADR-0006 authorizes this surface; approval is " +
      "fresh per send — standing approvals are not allowed. ADR-0030 " +
      "widens the payload to carry user-supplied file attachments " +
      "without changing the fresh-approval requirement.",
    requiresFreshApproval: true,
  },
  // ADR-0030 §3.1 / §8 — local-only attachment staging surface.
  // Medium-risk because user-supplied bytes cross the trust boundary
  // into process memory, but no external state is mutated; the handle
  // expires on a hard TTL or is consumed by a later prepare/execute.
  "google.gmail.attachment.stage": {
    actionClass: "google.gmail.attachment.stage",
    riskClass: "medium",
    reversibility: "reversible",
    description:
      "Stage user-uploaded attachment bytes for a future Gmail send " +
      "or draft-create. Local-only: terminates inside the backend, " +
      "never reaches Google. Audit metadata records filename, content " +
      "type, size, and sha256 — never the bytes themselves.",
    requiresFreshApproval: false,
  },
  "google.calendar.snippet.read": {
    actionClass: "google.calendar.snippet.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "List upcoming events on the primary Google Calendar as minimised snippets.",
    requiresFreshApproval: false,
  },
  "google.calendar.event.read": {
    actionClass: "google.calendar.event.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read a single calendar event's full detail (description, attendees, conferencing link).",
    requiresFreshApproval: false,
  },
  "google.drive.snippet.read": {
    actionClass: "google.drive.snippet.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "List the most recently modified Drive files as minimised metadata snippets.",
    requiresFreshApproval: false,
  },
  "google.drive.file.read": {
    actionClass: "google.drive.file.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read metadata for a single Drive file (name, mime type, size, parents, web link). " +
      "Never fetches content bytes.",
    requiresFreshApproval: false,
  },
  "google.drive.file.preview": {
    actionClass: "google.drive.file.preview",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Fetch a size-capped plain-text preview for a Drive file (text / markdown / source / " +
      "Google Doc export). Binary mime types and oversized files are refused at the route.",
    requiresFreshApproval: false,
  },
  "google.drive.file.content.stream": {
    actionClass: "google.drive.file.content.stream",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Stream a Drive file's bytes for inline preview (images, PDF, or downloadable types). " +
      "Server-trusted MIME and filename; hard 25 MB cap; Content-Type defanged to a known-safe " +
      "set (ADR-0012). Bytes are never written to the audit log; only filename / mime / size.",
    requiresFreshApproval: false,
  },
  "google.gmail.draft.suggest": {
    actionClass: "google.gmail.draft.suggest",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Generate a plain-text reply draft for a Gmail message via the LlmProvider seam " +
      "(ADR-0011). Reads source message via gmail.modify; never writes to Gmail. " +
      "Body content is never written to the audit log; only character lengths.",
    requiresFreshApproval: false,
  },
  // Google mutation surfaces (ADR-0009 §2). Every entry mirrors the
  // action-class table verbatim: risk class, reversibility,
  // requiresFreshApproval, and the one-line description come from
  // the ADR. New entries here require an ADR update first.
  "google.gmail.draft.create": {
    actionClass: "google.gmail.draft.create",
    riskClass: "medium",
    reversibility: "reversible",
    description:
      "Create a draft in the connected mailbox; never auto-sent.",
    requiresFreshApproval: false,
  },
  "google.gmail.message.modify-labels": {
    actionClass: "google.gmail.message.modify-labels",
    riskClass: "medium",
    reversibility: "reversible",
    description: "Add or remove labels on an existing message.",
    requiresFreshApproval: false,
  },
  // Side effect of a successful, already-approved send: remove the
  // UNREAD label from the message that was just replied to so the
  // unread tab updates. Low-risk + reversible (Wasif can mark unread
  // again from Gmail). Inherits the gmail.modify scope already granted
  // for the send. Not a standalone surface — invoked only by
  // GmailSendService.send after `users.messages.send` returns 200.
  "google.gmail.message.mark-read": {
    actionClass: "google.gmail.message.mark-read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Remove the UNREAD label from a Gmail message Wasif just replied to. " +
      "Runs only after a successful send whose approval already covered the " +
      "outbound action; no separate approval is required.",
    requiresFreshApproval: false,
  },
  "google.gmail.message.trash": {
    actionClass: "google.gmail.message.trash",
    riskClass: "medium",
    reversibility: "reversible",
    description:
      "Move a message to Gmail trash; recoverable within Gmail's retention window.",
    requiresFreshApproval: false,
  },
  "google.gmail.message.delete": {
    actionClass: "google.gmail.message.delete",
    riskClass: "high",
    reversibility: "irreversible",
    description: "Permanent delete, bypassing trash.",
    requiresFreshApproval: true,
  },
  "google.calendar.event.create": {
    actionClass: "google.calendar.event.create",
    riskClass: "medium",
    reversibility: "reversible",
    description:
      "Create a new event on a calendar owned by the connected account.",
    requiresFreshApproval: false,
  },
  // ADR-0009 §2: self-only modification — medium, no fresh approval.
  // The service layer inspects attendees at prepare-time and re-
  // authorizes under the `.shared` action class below when any
  // non-Wasif attendee is present. The catalogue cannot encode the
  // tier-split naturally; the runtime classification does it.
  "google.calendar.event.modify": {
    actionClass: "google.calendar.event.modify",
    riskClass: "medium",
    reversibility: "reversible",
    description:
      "Modify time, location, description, or self-only attendee on an event.",
    requiresFreshApproval: false,
  },
  "google.calendar.event.modify.shared": {
    actionClass: "google.calendar.event.modify.shared",
    riskClass: "high",
    reversibility: "partially-reversible",
    description:
      "Modify an event with attendees other than Wasif. External invitees see the edit.",
    requiresFreshApproval: true,
  },
  "google.calendar.event.delete": {
    actionClass: "google.calendar.event.delete",
    riskClass: "high",
    reversibility: "irreversible",
    description:
      "Permanent delete; cancellation notices may go out.",
    requiresFreshApproval: true,
  },
  "google.drive.file.create": {
    actionClass: "google.drive.file.create",
    riskClass: "medium",
    reversibility: "reversible",
    description:
      "Create a new Drive file owned by the connected account.",
    requiresFreshApproval: false,
  },
  "google.drive.file.update-content": {
    actionClass: "google.drive.file.update-content",
    riskClass: "medium",
    reversibility: "reversible",
    description:
      "Replace or append file content; prior revision recoverable.",
    requiresFreshApproval: false,
  },
  "google.drive.file.rename": {
    actionClass: "google.drive.file.rename",
    riskClass: "medium",
    reversibility: "reversible",
    description: "Change a file's name.",
    requiresFreshApproval: false,
  },
  "google.drive.file.move": {
    actionClass: "google.drive.file.move",
    riskClass: "medium",
    reversibility: "reversible",
    description: "Move a file between folders.",
    requiresFreshApproval: false,
  },
  "google.drive.file.delete": {
    actionClass: "google.drive.file.delete",
    riskClass: "high",
    reversibility: "irreversible",
    description:
      "Trash a Drive file. Drive trash is not a durable recovery surface for files.",
    requiresFreshApproval: true,
  },
  // ADR-0009 §2 / §4: single entry covering ACL add/remove, role
  // changes, and link-share state transitions. Always high + fresh —
  // the only action class in ADR-0009 that touches data-sharing
  // externally.
  "google.drive.permission.modify": {
    actionClass: "google.drive.permission.modify",
    riskClass: "high",
    reversibility: "irreversible",
    description:
      "Any ACL edit, role change, or share-link creation. Lone class that touches data-sharing externally.",
    requiresFreshApproval: true,
  },
  "google.docs.document.modify": {
    actionClass: "google.docs.document.modify",
    riskClass: "medium",
    reversibility: "reversible",
    description:
      "Edit a Doc; revision history allows rollback.",
    requiresFreshApproval: false,
  },
  "google.contacts.contact.create": {
    actionClass: "google.contacts.contact.create",
    riskClass: "low",
    reversibility: "reversible",
    description: "Create a new contact.",
    requiresFreshApproval: false,
  },
  "google.contacts.contact.modify": {
    actionClass: "google.contacts.contact.modify",
    riskClass: "medium",
    reversibility: "reversible",
    description: "Edit an existing contact's fields.",
    requiresFreshApproval: false,
  },
  "google.contacts.contact.delete": {
    actionClass: "google.contacts.contact.delete",
    riskClass: "high",
    reversibility: "irreversible",
    description: "Permanent delete of a contact record.",
    requiresFreshApproval: true,
  },
  // Job-boards read-only foundation surfaces (ADR-0005, fixture-first).
  "jobs.providers.status": {
    actionClass: "jobs.providers.status",
    riskClass: "low",
    reversibility: "reversible",
    description: "Describe per-provider job-board readiness (fixture vs live).",
    requiresFreshApproval: false,
  },
  "jobs.listings.read": {
    actionClass: "jobs.listings.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read public job listings via a registered job-board provider " +
      "(Greenhouse / Lever / Ashby). Fixture-first; live mode only hits " +
      "publicly-documented job-board APIs intended for embedding.",
    requiresFreshApproval: false,
  },
  "jobs.detail.read": {
    actionClass: "jobs.detail.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read a single public job posting's detail payload.",
    requiresFreshApproval: false,
  },
  "jobs.application.prepare": {
    actionClass: "jobs.application.prepare",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Build a local-only application package for a job (no third-party calls). " +
      "Subsequent submission is gated by a fresh approval and never executes " +
      "a real third-party POST in this slice.",
    requiresFreshApproval: false,
  },
  "jobs.candidate.assemble": {
    actionClass: "jobs.candidate.assemble",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Assemble a candidate package for review: resolve job detail, pull " +
      "the configured Wasif profile, and best-effort detect resume files " +
      "via the read-only Drive metadata scope. No third-party writes.",
    requiresFreshApproval: false,
  },
  // jobs.application.submit / .apply — low-risk per ADR-0010.
  //
  // The substantive safety guarantee for the apply flow is the §12
  // code-level deferral of the real third-party POST (still in force),
  // not the approval gate. The approval gate's role here was friction-
  // for-friction's-sake; ADR-0010 removes it. When a future ADR
  // authorizes a real POST against a specific provider+account
  // pairing, the new per-provider action class MUST be registered as
  // high-risk + fresh-approval (that ADR will say so explicitly).
  "jobs.application.submit": {
    actionClass: "jobs.application.submit",
    riskClass: "low",
    reversibility: "irreversible",
    description:
      "Stage a prepared application against a third-party job board. " +
      "Records a 'submission-deferred' row instead of issuing a real " +
      "POST (root CLAUDE.md §12 still blocks wire traffic). Low-risk " +
      "per ADR-0010 — no fresh approval is required for the staging step.",
    requiresFreshApproval: false,
  },
  "jobs.discovery.refresh": {
    actionClass: "jobs.discovery.refresh",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Re-pull listings from every registered job-board provider, " +
      "normalize, deduplicate cross-board duplicates, and persist canonical " +
      "rows. Read-only against providers (ADR-0005); write-only into the " +
      "local SQLite store.",
    requiresFreshApproval: false,
  },
  "jobs.available.read": {
    actionClass: "jobs.available.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Return canonical job rows that have not yet been applied to. " +
      "Filters out any canonical job with a non-terminal application record " +
      "and caps recommendations to two per company, counting recent " +
      "successful applications.",
    requiresFreshApproval: false,
  },
  "jobs.application.apply": {
    actionClass: "jobs.application.apply",
    riskClass: "low",
    reversibility: "irreversible",
    description:
      "One-click apply against a canonical job. Atomically claims the " +
      "DB-unique application row, drives prepare + submit through the " +
      "configured execution path, and persists the durable outcome. " +
      "Live provider POSTs and browser submits are gated by " +
      "JOB_BOARDS_LIVE and ADR-0017/0018. Low-risk per ADR-0010 — no " +
      "fresh approval needed.",
    requiresFreshApproval: false,
  },
  "jobs.application.records.read": {
    actionClass: "jobs.application.records.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read durable application-attempt records.",
    requiresFreshApproval: false,
  },
  // Dismissals (ADR-0013). Both low-risk: dismissal is a local
  // "not interested" marker that never reaches a provider; restore is
  // an in-process delete of that marker.
  "jobs.application.dismiss": {
    actionClass: "jobs.application.dismiss",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Mark a canonical job as 'not interested' and hide it from the " +
      "active feed. Local-only marker; never touches a provider. " +
      "Reversible via jobs.application.restore.",
    requiresFreshApproval: false,
  },
  "jobs.application.restore": {
    actionClass: "jobs.application.restore",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Remove a 'not interested' marker. The canonical job becomes " +
      "eligible to reappear in the active feed when next discovered, " +
      "unless an application record already excludes it.",
    requiresFreshApproval: false,
  },
  "jobs.application.dismissed.read": {
    actionClass: "jobs.application.dismissed.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read durable 'not interested' markers.",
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
  // Standing dismiss rules (ADR-0014). All low-risk: a rule is a
  // local read-time filter that never reaches a provider; the
  // canonical store and provider listings remain unchanged.
  "jobs.standing_rule.create": {
    actionClass: "jobs.standing_rule.create",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Create a standing 'block all from <company>' rule so future " +
      "matches never appear in the active feed. Read-time filter " +
      "only; nothing reaches a provider. Reversible via " +
      "jobs.standing_rule.delete.",
    requiresFreshApproval: false,
  },
  "jobs.standing_rule.delete": {
    actionClass: "jobs.standing_rule.delete",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Remove a standing dismiss rule. Matching canonical rows " +
      "become eligible to reappear in the active feed on the next " +
      "discovery pass.",
    requiresFreshApproval: false,
  },
  "jobs.standing_rule.read": {
    actionClass: "jobs.standing_rule.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read the current set of standing dismiss rules.",
    requiresFreshApproval: false,
  },
  // Durable user-preferences store (ADR-0015). Single-user, local-only
  // state that never reaches an external system. The act of issuing
  // the write is Wasif's authorisation. Audit-logged on every call.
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
  "preferences.read": {
    actionClass: "preferences.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read durable user preferences (display name, comp floor, signoff, …) " +
      "from the local SQLite store.",
    requiresFreshApproval: false,
  },
  "preferences.write": {
    actionClass: "preferences.write",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Upsert a durable user-preference row. Last write wins. Audit-logged " +
      "with key, source, and value-type metadata — never the value itself.",
    requiresFreshApproval: false,
  },
  "preferences.delete": {
    actionClass: "preferences.delete",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Delete a durable user-preference row. Idempotent; audit entry " +
      "records whether a row was actually removed.",
    requiresFreshApproval: false,
  },
  // Banking read-only foundation surfaces (ADR-0008, CIBC via Plaid).
  // NOTE: No money-movement action classes are registered here.
  // Adding one is a §12 boundary crossing: a new ADR + approval-gated
  // route is required first. Do not paste a `banking.transfer.*` entry
  // into this catalog as a shortcut.
  "banking.providers.health": {
    actionClass: "banking.providers.health",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Describe banking-provider readiness without making a paid API call.",
    requiresFreshApproval: false,
  },
  "banking.accounts.read": {
    actionClass: "banking.accounts.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "List linked bank accounts (institution, name, mask, currency). " +
      "Read-only; never returns raw account numbers.",
    requiresFreshApproval: false,
  },
  "banking.balances.read": {
    actionClass: "banking.balances.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read current available/current balances and (for credit accounts) " +
      "limit + outstanding debt. Read-only.",
    requiresFreshApproval: false,
  },
  "banking.transactions.read.recent": {
    actionClass: "banking.transactions.read.recent",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read recent transactions across linked accounts within a configured " +
      "lookback window. Read-only; minimised to name + amount + date + category.",
    requiresFreshApproval: false,
  },
  "banking.summary.read": {
    actionClass: "banking.summary.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Build a homepage banking summary (primary debit balance, primary " +
      "credit card debt + limit, recent-purchases total). Read-only.",
    requiresFreshApproval: false,
  },
  // Phone surfaces (permissioned reads + outbound SMS).
  "phone.status.read": {
    actionClass: "phone.status.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read the configured phone provider's connection state.",
    requiresFreshApproval: false,
  },
  "phone.summary.read": {
    actionClass: "phone.summary.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Build a compact phone summary (unread count, last message preview, " +
      "battery / DND, coarse location). Read-only.",
    requiresFreshApproval: false,
  },
  "phone.messages.read": {
    actionClass: "phone.messages.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "List recent SMS / MMS messages with body previews truncated to a " +
      "fixed cap. Audit metadata records counts only, never message bodies.",
    requiresFreshApproval: false,
  },
  "phone.location.read": {
    actionClass: "phone.location.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read a coarse location snapshot from the phone provider. Precise " +
      "coordinates require an explicit user share — never inferred.",
    requiresFreshApproval: false,
  },
  "phone.apps.read": {
    actionClass: "phone.apps.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "List installed-app metadata where the platform exposes it. " +
      "Read-only and minimised to id / name / category / last-opened.",
    requiresFreshApproval: false,
  },
  "phone.device.read": {
    actionClass: "phone.device.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Read device status metadata (model, OS, battery, connectivity, DND).",
    requiresFreshApproval: false,
  },
  "phone.message.send": {
    // Classified low-risk because the route handler treats Wasif's
    // explicit UI click as the consent record (same rationale as the
    // ADR-0010 / ADR-0017 jobs.application.* carve-out). Until live
    // SMS is authorised, every send is also gated by the mock /
    // twilio provider, which returns `state: "blocked"` for the
    // unauthorised real-wire path. The audit entry records
    // recipient (masked) + body length + outcome — never the body.
    actionClass: "phone.message.send",
    riskClass: "low",
    reversibility: "irreversible",
    description:
      "Send an outbound SMS/MMS via the configured provider. Always tied " +
      "to an explicit UI click; the audit entry records recipient (masked) " +
      "and body length, never the body text.",
    requiresFreshApproval: false,
  },
  // Health surfaces (sensitive, read-only).
  "health.status.read": {
    actionClass: "health.status.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read the configured health provider's connection state.",
    requiresFreshApproval: false,
  },
  "health.summary.read": {
    actionClass: "health.summary.read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Build a compact health summary (latest HR, sleep, activity). " +
      "Read-only; the response carries metric values without medical claims.",
    requiresFreshApproval: false,
  },
  "health.sleep.read": {
    actionClass: "health.sleep.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read recent sleep sessions and per-stage breakdown.",
    requiresFreshApproval: false,
  },
  "health.heart-rate.read": {
    actionClass: "health.heart-rate.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read recent heart-rate samples and resting / HRV metrics.",
    requiresFreshApproval: false,
  },
  "health.activity.read": {
    actionClass: "health.activity.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read step / distance / active-energy summaries.",
    requiresFreshApproval: false,
  },
  "health.workouts.read": {
    actionClass: "health.workouts.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read recent workout summaries.",
    requiresFreshApproval: false,
  },
  // Social surfaces (read + draft + publish).
  "social.status.read": {
    actionClass: "social.status.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read per-platform connection state and capabilities.",
    requiresFreshApproval: false,
  },
  "social.summary.read": {
    actionClass: "social.summary.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Build the multi-platform social summary for the home page.",
    requiresFreshApproval: false,
  },
  "social.account.read": {
    actionClass: "social.account.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read per-platform account profile info (handle, counts).",
    requiresFreshApproval: false,
  },
  "social.feed.read": {
    actionClass: "social.feed.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "List recent posts from connected social platforms.",
    requiresFreshApproval: false,
  },
  "social.messages.read": {
    actionClass: "social.messages.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "List recent DMs / mentions where official APIs allow.",
    requiresFreshApproval: false,
  },
  "social.draft.create": {
    actionClass: "social.draft.create",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Create a local social-media draft. No platform mutation — drafts " +
      "are local until an explicit publish action runs.",
    requiresFreshApproval: false,
  },
  "social.draft.read": {
    actionClass: "social.draft.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "List local social-media drafts.",
    requiresFreshApproval: false,
  },
  "social.publish": {
    // Classified low-risk by the same UI-click-as-consent carve-out
    // as `phone.message.send`. Real-platform publishing is also
    // architecturally blocked by the platform-specific provider
    // placeholders (every `publish()` returns `state: "blocked"`
    // for unauthorised platforms) until a per-platform ADR lands.
    actionClass: "social.publish",
    riskClass: "low",
    reversibility: "partially-reversible",
    description:
      "Publish a previously-saved draft to its platform. Always tied to an " +
      "explicit UI publish click; the audit entry records draft id, " +
      "platform, and outcome.",
    requiresFreshApproval: false,
  },
};

export function describeAction(actionClass: string): ActionDescriptor {
  const a = CATALOG[actionClass];
  if (!a) {
    throw new Error(
      `Unknown action class "${actionClass}". Add it to the catalog ` +
        `in services/permissions.ts before invoking it (root CLAUDE.md §5.2).`,
    );
  }
  return a;
}

export type AuthorizationOutcome =
  | { decision: "allow"; action: ActionDescriptor }
  | { decision: "deny"; action: ActionDescriptor; reason: string }
  | { decision: "require-approval"; action: ActionDescriptor; reason: string };

/**
 * Decide whether the principal may execute the action.
 *
 * Rules:
 *   - Low-risk: allow.
 *   - Medium-risk: require-approval (no standing approvals yet —
 *     deferred until ADR-0029).
 *   - High-risk: require-approval, ALWAYS.
 *   - Subsystem principals follow the same rules as the user; they
 *     cannot bypass approval just because they are internal.
 *
 * Each authorized integration has its own ADR carve-out — e.g.
 * `jobs.application.apply` is treated as low-risk under ADR-0010 even
 * though it produces external state, because the operator's apply
 * click IS the consent record.
 */
export function authorize(
  principal: Principal,
  actionClass: string,
): AuthorizationOutcome {
  const action = describeAction(actionClass);

  if (action.riskClass === "low" && !action.requiresFreshApproval) {
    return { decision: "allow", action };
  }
  if (principal.kind === "subsystem") {
    return {
      decision: "deny",
      action,
      reason: "Subsystems cannot self-approve; route via the approvals API.",
    };
  }
  return {
    decision: "require-approval",
    action,
    reason: `Action "${action.actionClass}" is ${action.riskClass}-risk and requires a fresh approval.`,
  };
}

/**
 * Shared permission guard for service-layer call sites. Replaces the
 * 8 nearly-identical `private allow(actionClass)` methods that used
 * to live on each top-level service. Each variant preserved a
 * slightly different thrown-class / message shape; the options here
 * capture those differences so every call site keeps its exact
 * behavior.
 *
 * `onNonAllow`:
 *   - `"forbidden-on-deny"` — throw `ForbiddenError` only when
 *     `decision === "deny"`. `require-approval` flows through
 *     silently because the service handles approvals downstream
 *     (banking, gmail-send, jobs).
 *   - `"forbidden-on-non-allow"` — throw `ForbiddenError` whenever
 *     `decision !== "allow"` (health, social, phone).
 *   - `"service-unavailable-on-non-allow"` — throw
 *     `ServiceUnavailableError` whenever `decision !== "allow"`
 *     (preferences, weather).
 *
 * `messageStyle`:
 *   - `"plain"` — `Action "<actionClass>" denied: <reason>`
 *     (banking, gmail-send, jobs).
 *   - `"reason-with-details"` — pass `outcome.reason` (or a fallback)
 *     as the message and include `{ actionClass, decision }` as the
 *     error details (health, social, phone, weather).
 *   - `"prefix-with-details"` — pass `prefix` as the message and
 *     include `{ actionClass, decision }` as the error details
 *     (preferences uses this with a fixed prefix string).
 */
export type AssertAllowOptions =
  | {
      onNonAllow: "forbidden-on-deny";
      messageStyle: "plain";
    }
  | {
      onNonAllow: "forbidden-on-non-allow";
      messageStyle: "reason-with-details";
      /** Fallback message when `outcome.reason` is absent. */
      fallbackMessage?: string;
    }
  | {
      onNonAllow: "service-unavailable-on-non-allow";
      messageStyle: "reason-with-details";
      fallbackMessage?: string;
    }
  | {
      onNonAllow: "service-unavailable-on-non-allow";
      messageStyle: "prefix-with-details";
      /** Fixed message; receives no template substitution. */
      prefix: string;
    };

export function assertAllow(
  actionClass: string,
  opts: AssertAllowOptions,
): void {
  const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);

  // "forbidden-on-deny" only fires on hard deny; require-approval is
  // tolerated (the caller handles approval downstream).
  if (opts.onNonAllow === "forbidden-on-deny") {
    if (outcome.decision === "deny") {
      throw new ForbiddenError(
        `Action "${actionClass}" denied: ${outcome.reason}`,
      );
    }
    return;
  }

  // All other variants throw on every non-allow decision.
  if (outcome.decision === "allow") return;

  const details = { actionClass, decision: outcome.decision };

  if (opts.onNonAllow === "forbidden-on-non-allow") {
    const message =
      ("reason" in outcome ? outcome.reason : null) ??
      opts.fallbackMessage ??
      "Action denied.";
    throw new ForbiddenError(message, details);
  }

  if (opts.messageStyle === "prefix-with-details") {
    throw new ServiceUnavailableError(opts.prefix, details);
  }

  const message =
    ("reason" in outcome ? outcome.reason : null) ??
    opts.fallbackMessage ??
    "Action denied.";
  throw new ServiceUnavailableError(message, details);
}

/**
 * Append an audit entry with `riskClass` and `reversibility`
 * derived from the action catalog. Replaces the boilerplate of
 * repeating those two fields at every `audit.append()` call site —
 * which means a catalog change can never silently desync from an
 * audit emitter.
 *
 * Use for sites where `actionClass` is a registered catalog entry.
 * Sites that emit a derived action class (e.g. `<action>.prepare`,
 * `<action>.execute`) keep using `audit.append()` directly with the
 * parent descriptor's classification.
 */
export function auditAction(
  audit: AuditLog,
  input: {
    actor: string;
    actionClass: string;
    target: string;
    outcome: AuditOutcome;
    approvalId?: string;
    detail?: Record<string, unknown>;
  },
): AuditEntry {
  const action = describeAction(input.actionClass);
  return audit.append({
    actor: input.actor,
    actionClass: input.actionClass,
    riskClass: action.riskClass,
    reversibility: action.reversibility,
    target: input.target,
    outcome: input.outcome,
    approvalId: input.approvalId,
    detail: input.detail,
  });
}
