import type { ComponentType } from "react";
import type {
  ApprovalRequest,
  CalendarEventDeletePreparePayload,
  CalendarEventPreparePayload,
  ContactCreatePreparePayload,
  ContactDeletePreparePayload,
  ContactModifyPreparePayload,
  DocsDocumentModifyPreparePayload,
  DriveFileCreatePreparePayload,
  DriveFileDeletePreparePayload,
  DriveFileMovePreparePayload,
  DriveFileRenamePreparePayload,
  DriveFileUpdateContentPreparePayload,
  DrivePermissionModifyPreparePayload,
  GmailDraftPreparePayload,
  GmailLabelModifyPreparePayload,
  GmailMessageDeletePreparePayload,
  GmailMessageTrashPreparePayload,
} from "@waz/contracts";

import {
  GmailDraftCreateCard,
  GmailLabelModifyCard,
  GmailMessageDeleteCard,
  GmailMessageTrashCard,
} from "./GmailCards";
import {
  CalendarEventCreateCard,
  CalendarEventDeleteCard,
  CalendarEventModifyCard,
  CalendarEventModifySharedCard,
} from "./CalendarCards";
import {
  DriveFileCreateCard,
  DriveFileDeleteCard,
  DriveFileMoveCard,
  DriveFileRenameCard,
  DriveFileUpdateContentCard,
  DrivePermissionModifyCard,
} from "./DriveCards";
import { DocsDocumentModifyCard } from "./DocsCards";
import {
  ContactsContactCreateCard,
  ContactsContactDeleteCard,
  ContactsContactModifyCard,
} from "./ContactsCards";

/**
 * Stable identifier for every ADR-0009 mutation surface the inbox
 * renders a card for. `google.gmail.send.execute` is driven directly
 * from the GoogleWorkspace reply panel (ADR-0006 prepare→grant→send
 * pipeline) and is intentionally not in the inbox registry — see
 * `ApprovalInbox.adaptServerApproval`.
 */
export type Adr0009ActionClass =
  | "google.gmail.draft.create"
  | "google.gmail.message.modify-labels"
  | "google.gmail.message.trash"
  | "google.gmail.message.delete"
  | "google.calendar.event.create"
  | "google.calendar.event.modify"
  | "google.calendar.event.modify.shared"
  | "google.calendar.event.delete"
  | "google.drive.file.create"
  | "google.drive.file.update-content"
  | "google.drive.file.rename"
  | "google.drive.file.move"
  | "google.drive.file.delete"
  | "google.drive.permission.modify"
  | "google.docs.document.modify"
  | "google.contacts.contact.create"
  | "google.contacts.contact.modify"
  | "google.contacts.contact.delete";

/**
 * Per-action map from action class to its canonical approval-payload
 * type. Action class is the discriminator: the canonical contracts
 * deliberately do not carry a redundant `kind` field on the payload.
 */
export interface Adr0009PayloadByActionClass {
  "google.gmail.draft.create": GmailDraftPreparePayload;
  "google.gmail.message.modify-labels": GmailLabelModifyPreparePayload;
  "google.gmail.message.trash": GmailMessageTrashPreparePayload;
  "google.gmail.message.delete": GmailMessageDeletePreparePayload;
  "google.calendar.event.create": CalendarEventPreparePayload;
  "google.calendar.event.modify": CalendarEventPreparePayload;
  "google.calendar.event.modify.shared": CalendarEventPreparePayload;
  "google.calendar.event.delete": CalendarEventDeletePreparePayload;
  "google.drive.file.create": DriveFileCreatePreparePayload;
  "google.drive.file.update-content": DriveFileUpdateContentPreparePayload;
  "google.drive.file.rename": DriveFileRenamePreparePayload;
  "google.drive.file.move": DriveFileMovePreparePayload;
  "google.drive.file.delete": DriveFileDeletePreparePayload;
  "google.drive.permission.modify": DrivePermissionModifyPreparePayload;
  "google.docs.document.modify": DocsDocumentModifyPreparePayload;
  "google.contacts.contact.create": ContactCreatePreparePayload;
  "google.contacts.contact.modify": ContactModifyPreparePayload;
  "google.contacts.contact.delete": ContactDeletePreparePayload;
}

/**
 * Row shape consumed by every approval card. Carries the canonical
 * `ApprovalRequest` envelope fields plus the typed canonical payload
 * the corresponding `/prepare` endpoint emitted. The inbox parses
 * `ApprovalRequest.payloadPreview` (still `string` for transport) and
 * casts to `Adr0009PayloadByActionClass[actionClass]`.
 *
 * `requiresFreshApproval` is a UI-derived flag. ADR-0009 §2 defines
 * the rule (every high-risk class is fresh / single-use). The
 * canonical contract does not carry a dedicated field for this —
 * see the GAP note in `ApprovalInbox.adaptServerApproval`.
 */
export interface Adr0009ApprovalView<
  C extends Adr0009ActionClass = Adr0009ActionClass,
> {
  id: string;
  actionClass: C;
  riskClass: ApprovalRequest["riskClass"];
  reversibility: ApprovalRequest["reversibility"];
  requiresFreshApproval: boolean;
  intent: string;
  target: string;
  payload: Adr0009PayloadByActionClass[C];
  createdAt: string;
  expiresAt: string;
}

export interface ApprovalCardProps<
  C extends Adr0009ActionClass = Adr0009ActionClass,
> {
  approval: Adr0009ApprovalView<C>;
  onGrant: (a: Adr0009ApprovalView) => void;
  onDeny: (a: Adr0009ApprovalView) => void;
  busy?: boolean;
}

/**
 * Routes an action class to the per-action approval card. Adding a
 * new mutation surface means: (1) extend `Adr0009ActionClass`,
 * (2) map it to a canonical payload type in
 * `Adr0009PayloadByActionClass`, (3) author a card, (4) register
 * here.
 *
 * `google.gmail.send.execute` is intentionally absent from this
 * registry — that surface is driven by the GoogleWorkspace reply
 * panel (ADR-0006 pipeline) and does not enter the unified approval
 * inbox.
 */
export const APPROVAL_CARD_REGISTRY: {
  [C in Adr0009ActionClass]: ComponentType<ApprovalCardProps<C>>;
} = {
  "google.gmail.draft.create": GmailDraftCreateCard,
  "google.gmail.message.modify-labels": GmailLabelModifyCard,
  "google.gmail.message.trash": GmailMessageTrashCard,
  "google.gmail.message.delete": GmailMessageDeleteCard,
  "google.calendar.event.create": CalendarEventCreateCard,
  "google.calendar.event.modify": CalendarEventModifyCard,
  "google.calendar.event.modify.shared": CalendarEventModifySharedCard,
  "google.calendar.event.delete": CalendarEventDeleteCard,
  "google.drive.file.create": DriveFileCreateCard,
  "google.drive.file.update-content": DriveFileUpdateContentCard,
  "google.drive.file.rename": DriveFileRenameCard,
  "google.drive.file.move": DriveFileMoveCard,
  "google.drive.file.delete": DriveFileDeleteCard,
  "google.drive.permission.modify": DrivePermissionModifyCard,
  "google.docs.document.modify": DocsDocumentModifyCard,
  "google.contacts.contact.create": ContactsContactCreateCard,
  "google.contacts.contact.modify": ContactsContactModifyCard,
  "google.contacts.contact.delete": ContactsContactDeleteCard,
};

const KNOWN_ACTION_CLASSES = new Set<Adr0009ActionClass>(
  Object.keys(APPROVAL_CARD_REGISTRY) as Adr0009ActionClass[],
);

export function isAdr0009ActionClass(s: string): s is Adr0009ActionClass {
  return KNOWN_ACTION_CLASSES.has(s as Adr0009ActionClass);
}

export function resolveApprovalCard(
  actionClass: Adr0009ActionClass,
): ComponentType<ApprovalCardProps> {
  // The registry is exhaustive over Adr0009ActionClass, so the lookup
  // always resolves. The cast widens the per-class component back to
  // the generic prop shape for the inbox's list render.
  return APPROVAL_CARD_REGISTRY[actionClass] as ComponentType<ApprovalCardProps>;
}
