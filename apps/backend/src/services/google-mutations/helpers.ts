import { createHash, randomUUID } from "node:crypto";
import type {
  CalendarAttendeeContract,
  CalendarEventCreateExecuteResponse,
  CalendarEventCreatePrepareResponse,
  CalendarEventCreateRequest,
  CalendarEventDeleteExecuteResponse,
  CalendarEventDeletePrepareResponse,
  CalendarEventDeleteRequest,
  CalendarEventModifyExecuteResponse,
  CalendarEventModifyPrepareResponse,
  CalendarEventModifyRequest,
  CalendarEventPreparePayload,
  CalendarEventTimeInput,
  CalendarEventView,
  ContactCreateExecuteResponse,
  ContactCreatePrepareResponse,
  ContactCreateRequest,
  ContactDeleteExecuteResponse,
  ContactDeletePrepareResponse,
  ContactDeleteRequest,
  ContactModifyExecuteResponse,
  ContactModifyPrepareResponse,
  ContactModifyRequest,
  ContactView,
  DocsDocumentModifyExecuteResponse,
  DocsDocumentModifyPrepareResponse,
  DocsDocumentModifyRequest,
  DriveFileCreateExecuteResponse,
  DriveFileCreatePrepareResponse,
  DriveFileCreateRequest,
  DriveFileDeleteExecuteResponse,
  DriveFileDeletePrepareResponse,
  DriveFileDeleteRequest,
  DriveFileMoveExecuteResponse,
  DriveFileMovePrepareResponse,
  DriveFileMoveRequest,
  DriveFileRenameExecuteResponse,
  DriveFileRenamePrepareResponse,
  DriveFileRenameRequest,
  DriveFileUpdateContentExecuteResponse,
  DriveFileUpdateContentPrepareResponse,
  DriveFileUpdateContentRequest,
  DrivePermissionDiff,
  DrivePermissionModifyExecuteResponse,
  DrivePermissionModifyPrepareResponse,
  DrivePermissionModifyRequest,
  GmailDraftCreateRequest,
  GmailDraftExecuteResponse,
  GmailDraftPrepareResponse,
  GmailLabelModifyExecuteResponse,
  GmailLabelModifyPrepareResponse,
  GmailLabelModifyRequest,
  GmailMessageDeleteExecuteResponse,
  GmailMessageDeletePrepareResponse,
  GmailMessageDeleteRequest,
  GmailMessageTrashExecuteResponse,
  GmailMessageTrashPrepareResponse,
  GmailMessageTrashRequest,
  GoogleMutationExecuteEnvelope,
  GoogleMutationPrepareEnvelope,
  Reversibility,
  RiskClass,
} from "@waz/contracts";

import {
  ApprovalRequiredError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  UpstreamError,
  ValidationError,
} from "../../errors.js";
import {
  CalendarClient,
  ContactsClient,
  DocsClient,
  DriveClient,
  GmailClient,
  GoogleOAuthClient,
  OAuthUpstreamError,
  hasCalendarWriteAccess,
  hasContactsWriteAccess,
  hasDocsWriteAccess,
  hasDriveWriteAccess,
  hasGmailWriteAccess,
  type CalendarAttendeeInput,
  type CalendarEventInput,
  type CalendarEventModification,
  type CalendarEventResource,
  type ContactInput,
  type ContactResource,
  type DriveFileResource,
  type DrivePermissionInput,
  type DrivePermissionRecord,
  type StoredTokens,
  type TokenStore,
} from "../../providers/google/index.js";

import type { ApprovalsService } from "../approvals.js";
import type { AuditLog } from "../audit.js";
import type { AttachmentStageService } from "./attachment-stage.js";
import { authorize, describeAction } from "../permissions.js";

/**
 * Google mutation service — ADR-0009 §2.
 *
 * Every public method follows the same shape (mirrors gmail-send.ts):
 *
 *   1. `allow(actionClass)` — risk-classify per services/permissions.
 *   2. Load tokens, check the appropriate write scope.
 *   3. Read the current upstream resource when the approval card
 *      needs a before/after diff.
 *   4. Compute structural change summary + content hashes (never
 *      raw diff text in the audit log — ADR-0009 §5).
 *   5. `approvals.create(...)` with a content-rich payload preview;
 *      the operator sees the real mutation in the approval card.
 *   6. Append `<action>.prepare` audit entry; return a prepared
 *      envelope carrying `prepareId` + `approvalId`.
 *
 * On execute:
 *
 *   1. Look up the prepared envelope by id (in-memory map).
 *   2. Refuse if the approval id doesn't match or is non-grant.
 *   3. Mark the prepared envelope consumed BEFORE the upstream
 *      call so a failure cannot be retried against the same
 *      approval (high-risk: one approval, one attempt).
 *   4. Call the surface client; emit `<action>.execute` audit entry
 *      with the redacted detail set documented in ADR-0009 §5.
 *
 * Hard rules (ADR-0009 §6 / docs/security/audit-logging.md):
 *   - Bodies, attendee emails, file content bytes, contact PII, and
 *     full diff text are NEVER persisted to the audit log.
 *   - Persisted: SHA-256 hashes of canonicalized before/after
 *     payloads, structural change summaries, action class, target,
 *     outcome, provider ids.
 *   - Drive permission-modify is the exception in §5: principal
 *     email addresses for ACL grants are recorded (because the ACL
 *     records them anyway). Principals removed are recorded by their
 *     permission id or hash, not their email.
 */

const PREPARE_TTL_MS = 30 * 60_000; // 30 minutes

interface InternalPrepare<TPayload> {
  prepareId: string;
  actionClass: string;
  riskClass: RiskClass;
  reversibility: Reversibility;
  approvalId: string;
  preparedAt: number;
  preparedAtIso: string;
  preparedAuditId: string;
  lastTransitionAuditId: string;
  /** Surface-specific snapshot used by execute to do the actual write. */
  inflight: TPayload;
  /** Public-facing payload returned in prepare response. */
  publicPayload: unknown;
  state: "prepared" | "approval-denied" | "executed" | "failed";
  providerResourceId: string | null;
  failureReason: string | null;
  consumedAt: string | null;
  /** Action-target string used for audit entries. */
  target: string;
  /** Optional pre-computed hashes for audit detail. */
  beforeHash?: string;
  afterHash?: string;
  /** Optional structural summary persisted to audit on execute. */
  structuralSummary?: string;
}

export interface GoogleMutationsDependencies {
  oauth: GoogleOAuthClient | null;
  tokenStore: TokenStore;
  gmail: GmailClient;
  calendar: CalendarClient;
  drive: DriveClient;
  docs: DocsClient;
  contacts: ContactsClient;
  approvals: ApprovalsService;
  audit: AuditLog;
  /** Resolves the connected account's primary email (Wasif identity pin). */
  resolveSenderEmail: () => Promise<string | null>;
  /** ADR-0030 — attachment staging service. Null when not wired. */
  attachmentStage: AttachmentStageService | null;
  /** ADR-0030 — true iff `WAZ_GMAIL_ATTACHMENTS_LIVE=true`. */
  attachmentsLive: boolean;
}

export class GoogleMutationsBase {
  protected readonly prepares = new Map<string, InternalPrepare<unknown>>();

  constructor(protected readonly deps: GoogleMutationsDependencies) {}

  // =========================================================================
  // Gmail draft create
  // =========================================================================

  protected allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);
    if (outcome.decision === "deny") {
      throw new ForbiddenError(`Action "${actionClass}" denied: ${outcome.reason}`);
    }
    // 'require-approval' is fine; the prepare flow issues the approval explicitly.
  }

  protected async ensureWriteToken(
    actionClass: string,
    scopeCheck: (scopes: string[]) => boolean,
  ): Promise<StoredTokens> {
    if (!this.deps.oauth) {
      throw new ServiceUnavailableError(
        "Google OAuth is not configured. Set GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET.",
      );
    }
    const tokens = await this.deps.oauth.getAccessToken().catch(() => null);
    if (!tokens) {
      throw new ServiceUnavailableError(
        "Google is not connected. Visit /api/google/auth/url to start consent.",
      );
    }
    const scopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!scopeCheck(scopes)) {
      throw new ServiceUnavailableError(
        `Stored token is missing the write scope required by ${actionClass} (ADR-0009 §1). Re-run consent.`,
      );
    }
    return tokens;
  }

  protected async refreshAccessToken(): Promise<string> {
    if (!this.deps.oauth) {
      throw new ServiceUnavailableError("Google OAuth is not configured.");
    }
    const tokens = await this.deps.oauth.getAccessToken().catch(() => null);
    if (!tokens) {
      throw new ServiceUnavailableError("Google is not connected.");
    }
    return tokens.accessToken;
  }

  protected async requireSender(): Promise<string> {
    const from = await this.deps.resolveSenderEmail();
    if (!from) {
      throw new ServiceUnavailableError(
        "Could not resolve the connected Google account's email address. Check /api/google/status.",
      );
    }
    return from;
  }

  /**
   * Record the prepare envelope, append the prepare audit entry,
   * and build the public response.
   */
  protected recordPrepare<TResponse, TInflight>(args: {
    actionClass: string;
    riskClass: RiskClass;
    reversibility: Reversibility;
    target: string;
    approvalId: string;
    auditDetail: Record<string, unknown>;
    inflight: TInflight;
    publicPayload: unknown;
    beforeHash?: string;
    afterHash?: string;
    structuralSummary?: string;
    build: (envelope: GoogleMutationPrepareEnvelope) => TResponse;
  }): TResponse {
    const prepareId = `gprep-${randomUUID()}`;
    const preparedAt = Date.now();
    const preparedAtIso = new Date(preparedAt).toISOString();
    const entry = this.deps.audit.append({
      actor: `backend.services.google.${actorSurface(args.actionClass)}`,
      actionClass: `${args.actionClass}.prepare`,
      riskClass: args.riskClass,
      reversibility: args.reversibility,
      target: args.target,
      outcome: "success",
      approvalId: args.approvalId,
      detail: {
        prepareId,
        ...args.auditDetail,
      },
    });
    const envelope: GoogleMutationPrepareEnvelope = {
      prepareId,
      state: "prepared",
      approvalId: args.approvalId,
      preparedAt: preparedAtIso,
      updatedAt: preparedAtIso,
      preparedAuditId: entry.id,
      lastTransitionAuditId: entry.id,
      providerResourceId: null,
      failureReason: null,
    };
    const stored: InternalPrepare<TInflight> = {
      prepareId,
      actionClass: args.actionClass,
      riskClass: args.riskClass,
      reversibility: args.reversibility,
      approvalId: args.approvalId,
      preparedAt,
      preparedAtIso,
      preparedAuditId: entry.id,
      lastTransitionAuditId: entry.id,
      inflight: args.inflight,
      publicPayload: args.publicPayload,
      state: "prepared",
      providerResourceId: null,
      failureReason: null,
      consumedAt: null,
      target: args.target,
      beforeHash: args.beforeHash,
      afterHash: args.afterHash,
      structuralSummary: args.structuralSummary,
    };
    this.prepares.set(prepareId, stored as InternalPrepare<unknown>);
    return args.build(envelope);
  }

  /**
   * Shared execute path: validates the prepare/approval pair, runs
   * `perform`, and emits the execute-side audit entry.
   */
  protected async executeMedHighAction<TInflight, TResult>(args: {
    prepareId: string;
    approvalId: string;
    actionClass: string;
    riskClass: RiskClass;
    reversibility: Reversibility;
    perform: (
      inflight: TInflight,
      ctx: { beforeHash?: string; afterHash?: string; structuralSummary?: string },
    ) => Promise<{
      providerResourceId: string | null;
      auditDetail: Record<string, unknown>;
      result: TResult;
    }>;
  }): Promise<GoogleMutationExecuteEnvelope<TResult>> {
    const prepare = this.prepares.get(args.prepareId) as InternalPrepare<TInflight> | undefined;
    if (!prepare) throw new NotFoundError(`prepare "${args.prepareId}" not found`);
    if (prepare.actionClass !== args.actionClass) {
      throw new ForbiddenError(
        `prepare "${args.prepareId}" does not gate ${args.actionClass}.`,
      );
    }
    if (prepare.state === "executed") {
      // Idempotency.
      const envelope = toEnvelope(prepare);
      return {
        prepare: envelope,
        executed: true,
        auditId: prepare.lastTransitionAuditId,
        reason: "prepare was already executed.",
        result: null,
      };
    }
    if (prepare.consumedAt) {
      throw new ForbiddenError("prepare approval has already been consumed.");
    }
    if (prepare.approvalId !== args.approvalId) {
      throw new ForbiddenError(
        "approvalId does not match the prepare. Prepare a new envelope if the approval is stale.",
      );
    }
    if (Date.now() - prepare.preparedAt > PREPARE_TTL_MS) {
      throw new ForbiddenError("prepare envelope expired; prepare a new one.");
    }
    const approval = this.deps.approvals.get(args.approvalId);
    if (!approval) throw new NotFoundError(`Approval "${args.approvalId}" not found.`);
    if (approval.actionClass !== args.actionClass) {
      throw new ForbiddenError(`Approval does not gate ${args.actionClass}.`);
    }
    if (approval.state === "pending") {
      throw new ApprovalRequiredError(
        approval.id,
        "Approval is still pending. Grant it at the approval surface, then retry.",
      );
    }
    if (approval.state === "denied" || approval.state === "expired") {
      const entry = this.deps.audit.append({
        actor: `backend.services.google.${actorSurface(args.actionClass)}`,
        actionClass: `${args.actionClass}.execute`,
        riskClass: args.riskClass,
        reversibility: args.reversibility,
        target: prepare.target,
        outcome: approval.state === "denied" ? "denied" : "timed-out",
        approvalId: args.approvalId,
        detail: { prepareId: args.prepareId, approvalState: approval.state },
      });
      prepare.state = "approval-denied";
      prepare.lastTransitionAuditId = entry.id;
      prepare.consumedAt = new Date().toISOString();
      return {
        prepare: toEnvelope(prepare),
        executed: false,
        auditId: entry.id,
        reason:
          approval.state === "denied"
            ? "Operator denied the action at the approval surface."
            : "Approval expired without a decision.",
        result: null,
      };
    }

    // Mark consumed before the call so a failure cannot retry.
    prepare.consumedAt = new Date().toISOString();

    // First, log the attempt — ADR-0009 §5: prepare → issued → granted → attempt → outcome.
    this.deps.audit.append({
      actor: `backend.services.google.${actorSurface(args.actionClass)}`,
      actionClass: `${args.actionClass}.execute`,
      riskClass: args.riskClass,
      reversibility: args.reversibility,
      target: prepare.target,
      outcome: "partial",
      approvalId: args.approvalId,
      detail: { prepareId: args.prepareId, phase: "attempt" },
    });

    try {
      const outcome = await args.perform(prepare.inflight, {
        beforeHash: prepare.beforeHash,
        afterHash: prepare.afterHash,
        structuralSummary: prepare.structuralSummary,
      });
      const entry = this.deps.audit.append({
        actor: `backend.services.google.${actorSurface(args.actionClass)}`,
        actionClass: `${args.actionClass}.execute`,
        riskClass: args.riskClass,
        reversibility: args.reversibility,
        target: prepare.target,
        outcome: "success",
        approvalId: args.approvalId,
        detail: {
          prepareId: args.prepareId,
          phase: "outcome",
          providerResourceId: outcome.providerResourceId,
          ...outcome.auditDetail,
        },
      });
      prepare.state = "executed";
      prepare.providerResourceId = outcome.providerResourceId;
      prepare.lastTransitionAuditId = entry.id;
      return {
        prepare: toEnvelope(prepare),
        executed: true,
        auditId: entry.id,
        reason: `Executed ${args.actionClass}.`,
        result: outcome.result,
      };
    } catch (err) {
      const summary = errorSummary(err);
      const entry = this.deps.audit.append({
        actor: `backend.services.google.${actorSurface(args.actionClass)}`,
        actionClass: `${args.actionClass}.execute`,
        riskClass: args.riskClass,
        reversibility: args.reversibility,
        target: prepare.target,
        outcome: "failure",
        approvalId: args.approvalId,
        detail: {
          prepareId: args.prepareId,
          phase: "outcome",
          error: summary,
        },
      });
      prepare.state = "failed";
      prepare.failureReason = summary;
      prepare.lastTransitionAuditId = entry.id;
      if (err instanceof OAuthUpstreamError) {
        throw new UpstreamError(`Google API error (${err.status}).`);
      }
      throw err;
    }
  }
}

// =========================================================================
// Helpers
// =========================================================================
export function toEnvelope<T>(p: InternalPrepare<T>): GoogleMutationPrepareEnvelope {
  return {
    prepareId: p.prepareId,
    state: p.state,
    approvalId: p.approvalId,
    preparedAt: p.preparedAtIso,
    updatedAt: new Date().toISOString(),
    preparedAuditId: p.preparedAuditId,
    lastTransitionAuditId: p.lastTransitionAuditId,
    providerResourceId: p.providerResourceId,
    failureReason: p.failureReason,
  };
}

export function actorSurface(actionClass: string): string {
  if (actionClass.startsWith("google.gmail.")) return "gmail";
  if (actionClass.startsWith("google.calendar.")) return "calendar";
  if (actionClass.startsWith("google.drive.")) return "drive";
  if (actionClass.startsWith("google.docs.")) return "docs";
  if (actionClass.startsWith("google.contacts.")) return "contacts";
  return "mutations";
}

export function stringOr(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function sanitizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim())
    .filter(Boolean);
}

export function isLikelyEmail(value: string): boolean {
  return /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(value);
}

export function normalizeAttendee(
  a: CalendarAttendeeContract | CalendarAttendeeInput,
  selfEmail: string | null,
): CalendarAttendeeInput {
  const email = stringOr((a as { email?: unknown }).email).trim();
  const displayName = (a as { displayName?: string }).displayName;
  const explicitSelf = Boolean((a as { self?: boolean }).self);
  const matchSelf = selfEmail && email.toLowerCase() === selfEmail;
  return {
    email,
    displayName,
    self: explicitSelf || Boolean(matchSelf),
  };
}

/**
 * Pure classifier for calendar.event.modify attendee-tier split.
 * Returns the high-tier action class iff the resulting attendee set
 * contains any address other than `selfEmail`. Empty attendee sets
 * (self-only by definition) stay on the self-only tier.
 *
 * Inputs are the proposed FINAL attendee set after the modify is
 * applied (not the diff). Comparison is case-insensitive on the
 * local-part-trimmed address.
 *
 * NOTE: ADR-0009 §2 also escalates a modify to the shared tier when
 * the *pre-existing* event already has non-Wasif attendees, even if
 * the modify removes them all — external invitees still see the
 * change (e.g., cancellation notices). This helper covers ONE side
 * of that OR (the post-modify set). Callers that need the full
 * ADR-correct semantics must OR this result with the same
 * classification applied to the current attendee set; see
 * `preparePrepareCalendarEventModify` for the call-site logic.
 */
export function classifyCalendarModifyAction(
  proposedAttendees: readonly string[],
  selfEmail: string,
): "google.calendar.event.modify" | "google.calendar.event.modify.shared" {
  const self = selfEmail.trim().toLowerCase();
  const hasNonSelf = proposedAttendees.some((raw) => {
    const addr = (raw ?? "").trim().toLowerCase();
    if (!addr) return false;
    return addr !== self;
  });
  return hasNonSelf
    ? "google.calendar.event.modify.shared"
    : "google.calendar.event.modify";
}

export function calendarToView(
  e: CalendarEventResource,
  selfEmail: string | null,
): CalendarEventView {
  return {
    summary: e.summary,
    description: e.description,
    location: e.location,
    start: e.start as CalendarEventTimeInput,
    end: e.end as CalendarEventTimeInput,
    attendees: e.attendees.map((a) => ({
      // ADR-0009 §5 + contracts/CalendarEventView.attendees docstring:
      // attendee emails are NEVER in the approval payload list — names
      // only. Substitute a structural placeholder when displayName is
      // missing rather than leaking the address. The self check still
      // consults email locally; only the rendered field is redacted.
      displayName: a.displayName ?? "(unnamed attendee)",
      self:
        Boolean(a.self) ||
        Boolean(selfEmail && a.email && a.email.toLowerCase() === selfEmail),
    })),
  };
}

export function summarizeCalendarChange(before: CalendarEventView, after: CalendarEventView): string {
  const parts: string[] = [];
  if (before.summary !== after.summary) parts.push("title changed");
  if (before.description !== after.description) parts.push("description changed");
  if (before.location !== after.location) parts.push("location changed");
  if (JSON.stringify(before.start) !== JSON.stringify(after.start)) parts.push("start changed");
  if (JSON.stringify(before.end) !== JSON.stringify(after.end)) parts.push("end changed");
  if (before.attendees.length !== after.attendees.length) {
    parts.push(
      after.attendees.length > before.attendees.length ? "attendees added" : "attendees removed",
    );
  }
  return parts.join("; ") || "no structural change";
}

export function renderCalendarPreview(payload: CalendarEventPreparePayload): string {
  const after = payload.after;
  const head = payload.before
    ? `Modify event (${payload.riskTier}): ${after.summary}`
    : `Create event: ${after.summary}`;
  return [
    head,
    `Start: ${after.start.dateTime ?? after.start.date ?? "(unknown)"}`,
    `End:   ${after.end.dateTime ?? after.end.date ?? "(unknown)"}`,
    `Location: ${after.location ?? "(none)"}`,
    `Attendees: ${after.attendees.length}${payload.hasExternalAttendees ? " (includes non-Wasif)" : ""}`,
    `Structural: ${payload.structuralChangeSummary}`,
  ].join("\n");
}

export function renderEmailPreview(args: {
  from: string;
  to: string;
  subject: string;
  body: string;
  bodyLength: number;
}): string {
  const bodyPreview =
    args.body.length > 800 ? `${args.body.slice(0, 800)}\n…(${args.body.length - 800} more chars)` : args.body;
  return [
    `From: ${args.from}`,
    `To: ${args.to}`,
    `Subject: ${args.subject}`,
    "",
    bodyPreview,
  ].join("\n");
}

export function renderPermissionPreview(fileName: string, diff: DrivePermissionDiff): string {
  const lines: string[] = [`File: ${fileName}`];
  if (diff.added.length > 0) {
    lines.push("Adding:");
    for (const a of diff.added) lines.push(`  + ${a.role} → ${a.principal}`);
  }
  if (diff.removed.length > 0) {
    lines.push("Removing:");
    for (const r of diff.removed) lines.push(`  - ${r.role} → ${r.principal}`);
  }
  if (diff.roleChanges.length > 0) {
    lines.push("Role changes:");
    for (const r of diff.roleChanges) {
      lines.push(`  ${r.principal}: ${r.fromRole} → ${r.toRole}`);
    }
  }
  if (diff.linkShareTransition && diff.linkShareTransition !== "none") {
    lines.push(`Link-share: ${diff.linkShareTransition}`);
  }
  return lines.join("\n");
}

// Allowed enum values for Drive ACL fields. TypeScript enforces these at
// compile time but the route (`routes/google.ts`) parses untyped JSON, so
// a malformed request could submit `type: "admin"` or `role: "owner"` and
// rely on Google to reject. Defense-in-depth: throw a ValidationError at
// our boundary before the audit + approval chain even fires.
export const DRIVE_PERMISSION_TYPES = new Set<DrivePermissionInput["type"]>([
  "user",
  "group",
  "domain",
  "anyone",
]);
export const DRIVE_PERMISSION_ROLES = new Set<DrivePermissionInput["role"]>([
  "owner",
  "organizer",
  "fileOrganizer",
  "writer",
  "commenter",
  "reader",
]);

export function sanitizePermission(p: DrivePermissionInput): DrivePermissionInput {
  // Surface trusts inputs after this guard; the route parses untyped JSON
  // so we re-verify the enums here at the boundary.
  if (!DRIVE_PERMISSION_TYPES.has(p.type)) {
    throw new ValidationError(
      `Invalid Drive permission type "${String(p.type)}"; must be one of user|group|domain|anyone.`,
    );
  }
  if (!DRIVE_PERMISSION_ROLES.has(p.role)) {
    throw new ValidationError(
      `Invalid Drive permission role "${String(p.role)}"; must be one of owner|organizer|fileOrganizer|writer|commenter|reader.`,
    );
  }
  return {
    type: p.type,
    role: p.role,
    emailAddress: p.emailAddress?.trim(),
    domain: p.domain?.trim(),
    allowFileDiscovery: p.allowFileDiscovery,
    sendNotificationEmail: p.sendNotificationEmail,
  };
}

export function computeLinkShareTransition(
  current: DrivePermissionRecord[],
  add: DrivePermissionInput[],
  remove: string[],
): DrivePermissionDiff["linkShareTransition"] {
  const currentAnyone = current.find((p) => p.type === "anyone");
  const addingAnyone = add.find((p) => p.type === "anyone");
  const removingAnyone = currentAnyone && remove.includes(currentAnyone.id);
  if (addingAnyone && !currentAnyone) {
    return addingAnyone.allowFileDiscovery ? "enable-discoverable" : "enable-restricted";
  }
  if (removingAnyone) return "disable";
  if (!currentAnyone && !addingAnyone) return "none";
  return null;
}

export function summarizeDocsRequests(requests: Array<Record<string, unknown>>): string {
  // Coarse structural summary — ADR-0009 §5 forbids logging the
  // full diff text. We tag each request by its top-level key.
  const counts = new Map<string, number>();
  for (const r of requests) {
    const key = Object.keys(r)[0] ?? "unknown";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([k, v]) => `${v} ${k}`)
    .join(", ");
}

export function sanitizeContactEmails(input: ContactCreateRequest["emails"]): ContactView["emails"] {
  if (!Array.isArray(input)) return [];
  return input
    .map((e) => ({ value: stringOr(e?.value).trim(), type: e?.type }))
    .filter((e) => e.value.length > 0);
}
export function sanitizeContactPhones(input: ContactCreateRequest["phoneNumbers"]): ContactView["phoneNumbers"] {
  if (!Array.isArray(input)) return [];
  return input
    .map((p) => ({ value: stringOr(p?.value).trim(), type: p?.type }))
    .filter((p) => p.value.length > 0);
}
export function sanitizeContactOrgs(input: ContactCreateRequest["organizations"]): ContactView["organizations"] {
  if (!Array.isArray(input)) return [];
  return input
    .map((o) => ({ name: o?.name?.trim(), title: o?.title?.trim() }))
    .filter((o) => o.name || o.title);
}

export function contactToView(c: ContactResource): ContactView {
  const [givenName = "", familyName = ""] = c.displayName.split(/\s+/, 2);
  return {
    resourceName: c.resourceName,
    givenName,
    familyName,
    emails: c.emails.map((e) => ({ value: e.value, type: e.type ?? undefined })),
    phoneNumbers: c.phoneNumbers.map((p) => ({ value: p.value, type: p.type ?? undefined })),
    organizations: c.organizations.map((o) => ({
      name: o.name ?? undefined,
      title: o.title ?? undefined,
    })),
    notes: null,
  };
}

export function diffContactFields(before: ContactView, after: ContactView): string[] {
  const fields: string[] = [];
  if (before.givenName !== after.givenName || before.familyName !== after.familyName) {
    fields.push("name");
  }
  if (JSON.stringify(before.emails) !== JSON.stringify(after.emails)) fields.push("emails");
  if (JSON.stringify(before.phoneNumbers) !== JSON.stringify(after.phoneNumbers))
    fields.push("phoneNumbers");
  if (JSON.stringify(before.organizations) !== JSON.stringify(after.organizations))
    fields.push("organizations");
  if (before.notes !== after.notes) fields.push("notes");
  return fields;
}

export function renderContactPreview(
  before: ContactView | null,
  after: ContactView | null,
  banner?: string,
): string {
  const lines: string[] = [];
  if (banner) lines.push(banner);
  if (before) {
    lines.push("Before:");
    lines.push(`  Name: ${[before.givenName, before.familyName].filter(Boolean).join(" ")}`);
    if (before.emails.length > 0) lines.push(`  Emails: ${before.emails.map((e) => e.value).join(", ")}`);
    if (before.phoneNumbers.length > 0)
      lines.push(`  Phones: ${before.phoneNumbers.map((p) => p.value).join(", ")}`);
  }
  if (after) {
    lines.push("After:");
    lines.push(`  Name: ${[after.givenName, after.familyName].filter(Boolean).join(" ")}`);
    if (after.emails.length > 0) lines.push(`  Emails: ${after.emails.map((e) => e.value).join(", ")}`);
    if (after.phoneNumbers.length > 0)
      lines.push(`  Phones: ${after.phoneNumbers.map((p) => p.value).join(", ")}`);
  }
  return lines.join("\n");
}

export function decodeBody(
  text: string | undefined,
  bytesBase64: string | undefined,
  mimeType: string,
): { bytes: Buffer | null; contentPreview: string; size: number } {
  if (bytesBase64) {
    const buf = Buffer.from(bytesBase64, "base64");
    return { bytes: buf, contentPreview: "", size: buf.byteLength };
  }
  if (text !== undefined) {
    const buf = Buffer.from(text, "utf8");
    const preview = text.length > 800 ? `${text.slice(0, 800)}\n…(${text.length - 800} more chars)` : text;
    return { bytes: buf, contentPreview: mimeType.startsWith("text/") ? preview : "", size: buf.byteLength };
  }
  return { bytes: null, contentPreview: "", size: 0 };
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
export function sha256HexBytes(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`).join(",")}}`;
}

export function errorSummary(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message.slice(0, 200)}`;
  return "unknown error";
}
