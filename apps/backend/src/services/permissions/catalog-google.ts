import type { ActionDescriptor } from "./_types.js";

export const GOOGLE_CATALOG: Record<string, ActionDescriptor> = {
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
  // unread tab updates. Low-risk + reversible (Labeeb can mark unread
  // again from Gmail). Inherits the gmail.modify scope already granted
  // for the send. Not a standalone surface — invoked only by
  // GmailSendService.send after `users.messages.send` returns 200.
  "google.gmail.message.mark-read": {
    actionClass: "google.gmail.message.mark-read",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Remove the UNREAD label from a Gmail message Labeeb just replied to. " +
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
  // non-Labeeb attendee is present. The catalogue cannot encode the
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
      "Modify an event with attendees other than Labeeb. External invitees see the edit.",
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
};
