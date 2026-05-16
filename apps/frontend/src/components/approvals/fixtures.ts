// Fixture approvals for the ADR-0009 approval cards.
//
// EVERYTHING IN THIS FILE IS INVENTED. Per the root CLAUDE.md §6
// anti-invention rules, these are not real names, real email
// addresses, real files, or real events. They are clearly-labeled
// placeholders ("Example Person", "example.test", "[FIXTURE]") for
// the operator to exercise the destructive emphasis, attendee-tier
// indicator, ACL diff treatment, and hold-to-confirm behaviour in a
// real browser without engaging the backend.
//
// The dev-only inbox query parameter `?devApprovals=1` opts into
// these fixtures. They never load in normal app operation.
//
// Payload shapes mirror the canonical `*PreparePayload` types from
// `@waz/contracts` exactly — no local stub.

import type { Adr0009ApprovalView } from "./approvalRegistry";

const NOW = new Date();
const ONE_HOUR_FROM_NOW = new Date(NOW.getTime() + 60 * 60 * 1000).toISOString();

function id(suffix: string): string {
  return `fixture-${suffix}-${NOW.getTime()}`;
}

const TOMORROW = new Date(NOW.getTime() + 86400000);
const NEXT_WEEK = new Date(NOW.getTime() + 7 * 86400000);

export const FIXTURE_APPROVALS: Adr0009ApprovalView[] = [
  // gmail.draft.create -----------------------------------------------
  {
    id: id("gmail-draft"),
    actionClass: "google.gmail.draft.create",
    riskClass: "medium",
    reversibility: "reversible",
    requiresFreshApproval: false,
    intent: "[FIXTURE] Create a Gmail draft replying to a sample thread.",
    target: "gmail://drafts",
    createdAt: NOW.toISOString(),
    expiresAt: ONE_HOUR_FROM_NOW,
    payload: {
      from: "wasif@example.test",
      to: "example.person@example.test",
      subject: "[FIXTURE] Re: project sync",
      body: "Hi Example Person,\n\nFollowing up on the agenda we discussed.\n\nThanks,\nWasif",
      bodyLength: 88,
      attachments: [],
    },
  } satisfies Adr0009ApprovalView<"google.gmail.draft.create">,

  // gmail.message.modify-labels --------------------------------------
  {
    id: id("gmail-labels"),
    actionClass: "google.gmail.message.modify-labels",
    riskClass: "medium",
    reversibility: "reversible",
    requiresFreshApproval: false,
    intent: "[FIXTURE] Move a message out of the inbox and add a project label.",
    target: "gmail://messages/MSG_FIXTURE_1",
    createdAt: NOW.toISOString(),
    expiresAt: ONE_HOUR_FROM_NOW,
    payload: {
      messageId: "MSG_FIXTURE_1",
      currentLabelIds: ["INBOX", "UNREAD"],
      addLabelIds: ["Label_FIXTURE_reading_list"],
      removeLabelIds: ["INBOX", "UNREAD"],
      subject: "[FIXTURE] Weekly digest",
    },
  } satisfies Adr0009ApprovalView<"google.gmail.message.modify-labels">,

  // gmail.message.trash ----------------------------------------------
  {
    id: id("gmail-trash"),
    actionClass: "google.gmail.message.trash",
    riskClass: "medium",
    reversibility: "reversible",
    requiresFreshApproval: false,
    intent: "[FIXTURE] Move a promotional message to Gmail trash.",
    target: "gmail://messages/MSG_FIXTURE_2",
    createdAt: NOW.toISOString(),
    expiresAt: ONE_HOUR_FROM_NOW,
    payload: {
      messageId: "MSG_FIXTURE_2",
      subject: "[FIXTURE] Limited-time offer",
      fromAddress: "promo@example.test",
      receivedAt: NOW.toISOString(),
    },
  } satisfies Adr0009ApprovalView<"google.gmail.message.trash">,

  // gmail.message.delete (HIGH / IRREVERSIBLE) -----------------------
  {
    id: id("gmail-delete"),
    actionClass: "google.gmail.message.delete",
    riskClass: "high",
    reversibility: "irreversible",
    requiresFreshApproval: true,
    intent: "[FIXTURE] Permanently delete a phishing-like message, bypassing trash.",
    target: "gmail://messages/MSG_FIXTURE_3",
    createdAt: NOW.toISOString(),
    expiresAt: ONE_HOUR_FROM_NOW,
    payload: {
      messageId: "MSG_FIXTURE_3",
      subject: "[FIXTURE] urgent: verify your account!!!",
      fromAddress: "suspicious@phish.example.test",
      receivedAt: NOW.toISOString(),
      warning: "permanent-delete",
    },
  } satisfies Adr0009ApprovalView<"google.gmail.message.delete">,

  // calendar.event.create --------------------------------------------
  {
    id: id("cal-create"),
    actionClass: "google.calendar.event.create",
    riskClass: "medium",
    reversibility: "reversible",
    requiresFreshApproval: false,
    intent: "[FIXTURE] Create a 1:1 with Example Person next Tuesday.",
    target: "calendar://primary",
    createdAt: NOW.toISOString(),
    expiresAt: ONE_HOUR_FROM_NOW,
    payload: {
      before: null,
      after: {
        summary: "[FIXTURE] 1:1 with Example Person",
        description: "[FIXTURE] Catch up on roadmap.",
        location: "Zoom",
        start: { dateTime: TOMORROW.toISOString() },
        end: {
          dateTime: new Date(TOMORROW.getTime() + 1800000).toISOString(),
        },
        attendees: [
          { displayName: "Wasif", self: true },
          { displayName: "Example Person", self: false },
        ],
      },
      structuralChangeSummary: "new event created",
      hasExternalAttendees: true,
      riskTier: "shared",
    },
  } satisfies Adr0009ApprovalView<"google.calendar.event.create">,

  // calendar.event.modify (HIGH tier — external attendees) -----------
  {
    id: id("cal-modify-ext"),
    actionClass: "google.calendar.event.modify",
    riskClass: "high",
    reversibility: "reversible",
    requiresFreshApproval: true,
    intent: "[FIXTURE] Move a 3-person meeting one hour later.",
    target: "calendar://primary/EV_FIXTURE_1",
    createdAt: NOW.toISOString(),
    expiresAt: ONE_HOUR_FROM_NOW,
    payload: {
      before: {
        summary: "[FIXTURE] Quarterly review",
        description: null,
        location: "Room A",
        start: { dateTime: new Date(TOMORROW.getTime()).toISOString() },
        end: {
          dateTime: new Date(TOMORROW.getTime() + 3600000).toISOString(),
        },
        attendees: [
          { displayName: "Wasif", self: true },
          { displayName: "Alex Example", self: false },
          { displayName: "Sam Example", self: false },
        ],
      },
      after: {
        summary: "[FIXTURE] Quarterly review",
        description: "Moved to Zoom.",
        location: "Zoom",
        start: {
          dateTime: new Date(TOMORROW.getTime() + 3600000).toISOString(),
        },
        end: {
          dateTime: new Date(TOMORROW.getTime() + 7200000).toISOString(),
        },
        attendees: [
          { displayName: "Wasif", self: true },
          { displayName: "Alex Example", self: false },
          { displayName: "Sam Example", self: false },
        ],
      },
      structuralChangeSummary:
        "time shifted by 1h; location and description changed",
      hasExternalAttendees: true,
      riskTier: "shared",
    },
  } satisfies Adr0009ApprovalView<"google.calendar.event.modify">,

  // calendar.event.delete (HIGH / IRREVERSIBLE) ----------------------
  {
    id: id("cal-delete"),
    actionClass: "google.calendar.event.delete",
    riskClass: "high",
    reversibility: "irreversible",
    requiresFreshApproval: true,
    intent: "[FIXTURE] Cancel a recurring placeholder.",
    target: "calendar://primary/EV_FIXTURE_2",
    createdAt: NOW.toISOString(),
    expiresAt: ONE_HOUR_FROM_NOW,
    payload: {
      before: {
        summary: "[FIXTURE] Old planning slot",
        description: null,
        location: null,
        start: { dateTime: NEXT_WEEK.toISOString() },
        end: {
          dateTime: new Date(NEXT_WEEK.getTime() + 3600000).toISOString(),
        },
        attendees: [
          { displayName: "Wasif", self: true },
          { displayName: "Alex Example", self: false },
        ],
      },
      cancellationWarning:
        "A cancellation notice will be dispatched to all attendees.",
      hasExternalAttendees: true,
    },
  } satisfies Adr0009ApprovalView<"google.calendar.event.delete">,

  // drive.file.create ------------------------------------------------
  {
    id: id("drive-create"),
    actionClass: "google.drive.file.create",
    riskClass: "medium",
    reversibility: "reversible",
    requiresFreshApproval: false,
    intent: "[FIXTURE] Save a meeting note as a new Doc.",
    target: "drive://my-drive/Notes",
    createdAt: NOW.toISOString(),
    expiresAt: ONE_HOUR_FROM_NOW,
    payload: {
      name: "[FIXTURE] 2026-05-14 meeting notes.md",
      mimeType: "text/markdown",
      parentId: "FOLDER_FIXTURE_NOTES",
      size: 1234,
      contentPreview: "# [FIXTURE] meeting notes\n\n- Item A\n- Item B\n",
    },
  } satisfies Adr0009ApprovalView<"google.drive.file.create">,

  // drive.file.delete (HIGH / IRREVERSIBLE) --------------------------
  {
    id: id("drive-delete"),
    actionClass: "google.drive.file.delete",
    riskClass: "high",
    reversibility: "irreversible",
    requiresFreshApproval: true,
    intent: "[FIXTURE] Delete an outdated planning sheet.",
    target: "drive://my-drive/Old/FILE_FIXTURE_1",
    createdAt: NOW.toISOString(),
    expiresAt: ONE_HOUR_FROM_NOW,
    payload: {
      fileId: "FILE_FIXTURE_1",
      name: "[FIXTURE] 2024-Q1 planning.xlsx",
      parentIds: ["FOLDER_FIXTURE_OLD"],
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      size: 145000,
      ownerNote: "Owner: wasif@example.test",
      warning: "drive-trash-not-durable",
    },
  } satisfies Adr0009ApprovalView<"google.drive.file.delete">,

  // drive.permission.modify (EXTERNAL SHARE) -------------------------
  {
    id: id("drive-perm"),
    actionClass: "google.drive.permission.modify",
    riskClass: "high",
    reversibility: "irreversible",
    requiresFreshApproval: true,
    intent:
      "[FIXTURE] Share the public resume Doc with an external recruiter and create a link-share.",
    target: "drive://my-drive/Resumes/FILE_FIXTURE_2",
    createdAt: NOW.toISOString(),
    expiresAt: ONE_HOUR_FROM_NOW,
    payload: {
      fileId: "FILE_FIXTURE_2",
      fileName: "[FIXTURE] Resume.pdf",
      diff: {
        added: [
          {
            type: "user",
            role: "reader",
            principal: "recruiter@external.example.test",
          },
        ],
        removed: [],
        roleChanges: [],
        linkShareTransition: "enable-discoverable",
      },
    },
  } satisfies Adr0009ApprovalView<"google.drive.permission.modify">,

  // docs.document.modify ---------------------------------------------
  {
    id: id("docs-modify"),
    actionClass: "google.docs.document.modify",
    riskClass: "medium",
    reversibility: "reversible",
    requiresFreshApproval: false,
    intent: "[FIXTURE] Add a summary paragraph and tighten the opening.",
    target: "docs://DOC_FIXTURE_1",
    createdAt: NOW.toISOString(),
    expiresAt: ONE_HOUR_FROM_NOW,
    payload: {
      documentId: "DOC_FIXTURE_1",
      title: "[FIXTURE] Project brief",
      structuralChangeSummary: "1 paragraph added; 2 modified",
      requestCount: 3,
      beforeContentHash:
        "fixture0000000000000000000000000000000000000000000000000000000000",
    },
  } satisfies Adr0009ApprovalView<"google.docs.document.modify">,

  // contacts.contact.create -------------------------------------------
  {
    id: id("contacts-create"),
    actionClass: "google.contacts.contact.create",
    riskClass: "low",
    reversibility: "reversible",
    requiresFreshApproval: false,
    intent: "[FIXTURE] Save a new contact from a recent email exchange.",
    target: "contacts://contacts/NEW",
    createdAt: NOW.toISOString(),
    expiresAt: ONE_HOUR_FROM_NOW,
    payload: {
      after: {
        resourceName: null,
        givenName: "[FIXTURE] Example",
        familyName: "Person",
        emails: [{ value: "example.person@example.test" }],
        phoneNumbers: [],
        organizations: [{ name: "Example Co." }],
        notes: null,
      },
    },
  } satisfies Adr0009ApprovalView<"google.contacts.contact.create">,

  // contacts.contact.delete (HIGH / IRREVERSIBLE) --------------------
  {
    id: id("contacts-delete"),
    actionClass: "google.contacts.contact.delete",
    riskClass: "high",
    reversibility: "irreversible",
    requiresFreshApproval: true,
    intent: "[FIXTURE] Permanently delete an obsolete contact entry.",
    target: "contacts://contacts/OBSOLETE",
    createdAt: NOW.toISOString(),
    expiresAt: ONE_HOUR_FROM_NOW,
    payload: {
      resourceName: "people/c_fixture_obsolete",
      before: {
        resourceName: "people/c_fixture_obsolete",
        givenName: "[FIXTURE] Obsolete",
        familyName: "Entry",
        emails: [{ value: "obsolete@example.test" }],
        phoneNumbers: [{ value: "+1-555-0100" }],
        organizations: [],
        notes: null,
      },
      warning: "permanent-delete",
    },
  } satisfies Adr0009ApprovalView<"google.contacts.contact.delete">,
];
