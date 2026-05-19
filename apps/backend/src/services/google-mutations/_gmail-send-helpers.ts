import type {
  GmailAttachmentPreviewEntry,
  GmailPrepareSendRequest,
} from "@labz/contracts";

import { isLikelyEmail } from "./_shared-helpers.js";

/**
 * Static helpers (pure formatting / validation) extracted from
 * `gmail-send.ts` per the locked decomposition plan. No state, no
 * audit, no authorize — these are pure functions invoked by the
 * shell class.
 *
 * The constants below mirror the values used by `prepareSend` and
 * `validatePrepareSendInput`. They are duplicated rather than
 * imported back to avoid a circular import: the gmail-send shell
 * needs the constants for its rate-limit guard, and this helper
 * file needs them for the validator.
 */

export const MAX_RECIPIENT_LENGTH = 254;
export const MAX_SUBJECT_LENGTH = 256;
export const MAX_BODY_LENGTH = 16_000;

export function validatePrepareSendInput(input: GmailPrepareSendRequest): {
  errors: string[];
  warnings: string[];
  to: string;
  subject: string;
  text: string;
} {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!input || typeof input !== "object") {
    return { errors: ["request body must be a JSON object"], warnings, to: "", subject: "", text: "" };
  }
  const to = typeof input.to === "string" ? input.to.trim() : "";
  const subject = typeof input.subject === "string" ? input.subject.trim() : "";
  const text = typeof input.text === "string" ? input.text : "";

  if (!to) errors.push("to is required");
  else if (to.length > MAX_RECIPIENT_LENGTH) errors.push("to is too long");
  else if (!isLikelyEmail(to)) errors.push("to must be a valid email address");
  if (/[\r\n]/.test(to)) errors.push("to must not contain newline characters");

  if (subject.length > MAX_SUBJECT_LENGTH) {
    errors.push(`subject must be <= ${MAX_SUBJECT_LENGTH} characters`);
  }
  if (/[\r\n]/.test(subject)) {
    errors.push("subject must not contain newline characters");
  }

  if (text.length === 0) {
    errors.push("text is required (plain-text body)");
  } else if (text.length > MAX_BODY_LENGTH) {
    errors.push(`text must be <= ${MAX_BODY_LENGTH} characters`);
  }
  return { errors, warnings, to, subject, text };
}

export function buildSendApprovalPreview(args: {
  from: string;
  to: string;
  subject: string;
  text: string;
  replyThreadId?: string | null;
  attachments?: GmailAttachmentPreviewEntry[];
}): string {
  const bodyPreview = args.text.length > 800
    ? `${args.text.slice(0, 800)}\n…(${args.text.length - 800} more chars)`
    : args.text;
  const lines = [
    `From: ${args.from}`,
    `To: ${args.to}`,
    `Subject: ${args.subject}`,
  ];
  if (args.replyThreadId) lines.push(`In-Thread: ${args.replyThreadId}`);
  if (args.attachments && args.attachments.length > 0) {
    lines.push("", `Attachments (${args.attachments.length}):`);
    for (const a of args.attachments) {
      lines.push(`  ${a.filename} · ${a.contentType} · ${a.size} B · sha256:${a.sha256Prefix}`);
    }
  }
  lines.push("", bodyPreview);
  return lines.join("\n");
}

export function renderEmailPreviewWithAttachments(args: {
  from: string;
  to: string;
  subject: string;
  body: string;
  bodyLength: number;
  attachments: GmailAttachmentPreviewEntry[];
}): string {
  const bodyPreview =
    args.body.length > 800
      ? `${args.body.slice(0, 800)}\n…(${args.body.length - 800} more chars)`
      : args.body;
  const lines = [`From: ${args.from}`, `To: ${args.to}`, `Subject: ${args.subject}`];
  if (args.attachments.length > 0) {
    lines.push("", `Attachments (${args.attachments.length}):`);
    for (const a of args.attachments) {
      lines.push(`  ${a.filename} · ${a.contentType} · ${a.size} B · sha256:${a.sha256Prefix}`);
    }
  }
  lines.push("", bodyPreview);
  return lines.join("\n");
}

export function errorSummary(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message.slice(0, 200)}`;
  return "unknown error";
}
