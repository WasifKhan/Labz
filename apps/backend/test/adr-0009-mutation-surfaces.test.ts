import { describe, it } from "node:test";
import assert from "node:assert/strict";

import * as surfaces from "../src/providers/google/surfaces.js";

/**
 * ADR-0009 §2 + §6 — surface-client fixture tests.
 *
 * Every new write surface client (Gmail delete/modifyLabels/trash/draft,
 * Calendar create/modify/delete, Drive create/update-content/rename/
 * move/delete/permissions, Docs modify, Contacts CRUD) must be a pure
 * fetch-wrapper that:
 *   - constructs the right HTTP request (method, URL, headers, body)
 *   - parses the response correctly
 *   - never calls the live Google API in CI (we inject `fetchImpl`)
 *
 * The ADR fixes the method/URL shape via Google's API; the tests
 * below assert against recorded fixture shapes drawn directly from
 * Google's public REST documentation. No live API call is made.
 *
 * If a client method is not yet implemented, the test for that
 * surface is recorded as a regression by failing fast — that is
 * intentional. The qa-engineer DOES NOT skip on missing methods;
 * the failure tells backend-engineer what's still owed.
 */

// ---------- Fetch recorder ---------------------------------------------

interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

function recordingFetch(
  responder: (call: RecordedCall) => { status: number; body: unknown },
): { fetchImpl: typeof fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchImpl = ((url: string | URL | Request, init?: RequestInit) => {
    const recorded: RecordedCall = {
      url: String(url),
      method: (init?.method ?? "GET").toUpperCase(),
      headers: normalizeHeaders(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
    };
    calls.push(recorded);
    const { status, body } = responder(recorded);
    // 204 / no-body responses must use a null body argument
    const isEmpty = status === 204 || body === "" || body === undefined;
    return Promise.resolve(
      new Response(
        isEmpty ? null : typeof body === "string" ? body : JSON.stringify(body),
        {
          status,
          headers: isEmpty ? {} : { "content-type": "application/json" },
        },
      ),
    );
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

function normalizeHeaders(input: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input) return out;
  if (Array.isArray(input)) {
    for (const [k, v] of input) out[k.toLowerCase()] = v;
    return out;
  }
  if (input instanceof Headers) {
    input.forEach((v, k) => { out[k.toLowerCase()] = v; });
    return out;
  }
  for (const [k, v] of Object.entries(input)) out[k.toLowerCase()] = String(v);
  return out;
}

// ---------- Existence helper -------------------------------------------

/**
 * Look up a method on a class instance constructed from a named
 * surface client. Returns the method bound to a fresh instance, or
 * null when either the class or the method is absent.
 *
 * Tests that depend on a missing method fail with a clear message
 * naming which contract is not yet satisfied.
 */
function getMethod(
  klass: string,
  method: string,
  fetchImpl: typeof fetch,
): ((...args: unknown[]) => Promise<unknown>) | null {
  const Ctor = (surfaces as unknown as Record<string, unknown>)[klass] as
    | (new (deps: { fetchImpl: typeof fetch }) => Record<string, unknown>)
    | undefined;
  if (typeof Ctor !== "function") return null;
  const instance = new Ctor({ fetchImpl });
  const fn = instance[method] as unknown;
  if (typeof fn !== "function") return null;
  return (fn as (...args: unknown[]) => Promise<unknown>).bind(instance);
}

function requireMethod(
  klass: string,
  method: string,
  fetchImpl: typeof fetch,
): (...args: unknown[]) => Promise<unknown> {
  const fn = getMethod(klass, method, fetchImpl);
  if (!fn) {
    throw new Error(
      `${klass}.${method} not implemented. ADR-0009 §2 requires this ` +
        "mutation surface; backend-engineer must add it to providers/google/surfaces.ts.",
    );
  }
  return fn;
}

// ---------- Gmail ------------------------------------------------------

describe("GmailClient mutation surfaces (ADR-0009 §2)", () => {
  it("createDraft POSTs /users/me/drafts with a raw RFC-822 body", async () => {
    const { fetchImpl, calls } = recordingFetch(() => ({
      status: 200,
      body: { id: "draft-123", message: { id: "msg-1", threadId: "thr-1" } },
    }));
    const fn = requireMethod("GmailClient", "createDraft", fetchImpl);
    const result = (await fn("at", {
      from: "wasif@example.test",
      to: "recipient@example.test",
      subject: "draft subject",
      text: "draft body",
    })) as { draftId: string };

    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.method, "POST");
    assert.match(calls[0]!.url, /\/users\/me\/drafts/);
    assert.equal(calls[0]?.headers["authorization"], "Bearer at");
    assert.ok(result.draftId, "createDraft must return a draftId");
  });

  it("modifyMessageLabels POSTs to /users/me/messages/{id}/modify with addLabelIds + removeLabelIds", async () => {
    const { fetchImpl, calls } = recordingFetch(() => ({
      status: 200,
      body: { id: "m1", labelIds: ["INBOX", "STARRED"] },
    }));
    const fn = requireMethod("GmailClient", "modifyMessageLabels", fetchImpl);
    await fn("at", "m1", {
      addLabelIds: ["STARRED"],
      removeLabelIds: ["UNREAD"],
    });
    assert.equal(calls[0]?.method, "POST");
    assert.match(calls[0]!.url, /\/users\/me\/messages\/m1\/modify/);
    const sent = JSON.parse(calls[0]!.body) as {
      addLabelIds: string[];
      removeLabelIds: string[];
    };
    assert.deepEqual(sent.addLabelIds, ["STARRED"]);
    assert.deepEqual(sent.removeLabelIds, ["UNREAD"]);
  });

  it("trashMessage POSTs to /users/me/messages/{id}/trash (reversible)", async () => {
    const { fetchImpl, calls } = recordingFetch(() => ({
      status: 200,
      body: { id: "m1", labelIds: ["TRASH"] },
    }));
    const fn = requireMethod("GmailClient", "trashMessage", fetchImpl);
    await fn("at", "m1");
    assert.equal(calls[0]?.method, "POST");
    assert.match(calls[0]!.url, /\/users\/me\/messages\/m1\/trash$/);
  });

  it("deleteMessage DELETEs /users/me/messages/{id} (irreversible)", async () => {
    const { fetchImpl, calls } = recordingFetch(() => ({ status: 204, body: "" }));
    const fn = requireMethod("GmailClient", "deleteMessage", fetchImpl);
    await fn("at", "m1");
    assert.equal(calls[0]?.method, "DELETE");
    assert.match(calls[0]!.url, /\/users\/me\/messages\/m1$/);
  });

  it("propagates an upstream error as OAuthUpstreamError", async () => {
    const { fetchImpl } = recordingFetch(() => ({
      status: 403,
      body: { error: { status: "PERMISSION_DENIED", message: "denied" } },
    }));
    const fn = getMethod("GmailClient", "deleteMessage", fetchImpl);
    if (!fn) return; // missing method already reported above
    await assert.rejects(() => fn("at", "m1"), /403|PERMISSION_DENIED|Gmail|Google/);
  });
});

// ---------- Calendar ---------------------------------------------------

describe("CalendarClient mutation surfaces (ADR-0009 §2)", () => {
  it("createEvent POSTs /calendars/primary/events with summary + start + end", async () => {
    const { fetchImpl, calls } = recordingFetch(() => ({
      status: 200,
      body: {
        id: "e1",
        summary: "lunch",
        start: { dateTime: "2026-05-14T12:00:00Z" },
        end: { dateTime: "2026-05-14T13:00:00Z" },
      },
    }));
    const fn = requireMethod("CalendarClient", "createEvent", fetchImpl);
    await fn("at", {
      summary: "lunch",
      start: { dateTime: "2026-05-14T12:00:00Z" },
      end: { dateTime: "2026-05-14T13:00:00Z" },
    });
    assert.equal(calls[0]?.method, "POST");
    assert.match(calls[0]!.url, /\/calendars\/primary\/events/);
    const sent = JSON.parse(calls[0]!.body) as Record<string, unknown>;
    assert.equal(sent.summary, "lunch");
  });

  it("modifyEvent PATCHes /calendars/{id}/events/{eventId}", async () => {
    const { fetchImpl, calls } = recordingFetch(() => ({
      status: 200,
      body: { id: "e1" },
    }));
    const fn = requireMethod("CalendarClient", "modifyEvent", fetchImpl);
    await fn("at", "e1", { summary: "lunch (moved)" });
    assert.match(calls[0]!.method, /^(PATCH|PUT)$/);
    assert.match(calls[0]!.url, /\/calendars\/primary\/events\/e1/);
  });

  it("deleteEvent DELETEs /calendars/{id}/events/{eventId}", async () => {
    const { fetchImpl, calls } = recordingFetch(() => ({ status: 204, body: "" }));
    const fn = requireMethod("CalendarClient", "deleteEvent", fetchImpl);
    await fn("at", "e1");
    assert.equal(calls[0]?.method, "DELETE");
    assert.match(calls[0]!.url, /\/calendars\/primary\/events\/e1/);
  });
});

// ---------- Drive ------------------------------------------------------

describe("DriveClient mutation surfaces (ADR-0009 §2)", () => {
  it("createFile POSTs /files with parents + name + mimeType", async () => {
    const { fetchImpl, calls } = recordingFetch(() => ({
      status: 200,
      body: { id: "f1", name: "notes.md", mimeType: "text/markdown" },
    }));
    const fn = requireMethod("DriveClient", "createFile", fetchImpl);
    await fn("at", {
      name: "notes.md",
      mimeType: "text/markdown",
      parents: ["root"],
    });
    assert.equal(calls[0]?.method, "POST");
    assert.match(calls[0]!.url, /\/drive\/v3\/files/);
    const sent = JSON.parse(calls[0]!.body) as Record<string, unknown>;
    assert.equal(sent.name, "notes.md");
  });

  it("renameFile PATCHes /files/{id} with name only", async () => {
    const { fetchImpl, calls } = recordingFetch(() => ({
      status: 200,
      body: { id: "f1", name: "renamed.md" },
    }));
    const fn = requireMethod("DriveClient", "renameFile", fetchImpl);
    await fn("at", "f1", "renamed.md");
    assert.equal(calls[0]?.method, "PATCH");
    assert.match(calls[0]!.url, /\/drive\/v3\/files\/f1/);
    const sent = JSON.parse(calls[0]!.body) as { name: string };
    assert.equal(sent.name, "renamed.md");
  });

  it("moveFile PATCHes /files/{id} with addParents + removeParents", async () => {
    const { fetchImpl, calls } = recordingFetch(() => ({
      status: 200,
      body: { id: "f1", parents: ["folder-b"] },
    }));
    const fn = requireMethod("DriveClient", "moveFile", fetchImpl);
    await fn("at", "f1", {
      addParents: ["folder-b"],
      removeParents: ["folder-a"],
    });
    assert.equal(calls[0]?.method, "PATCH");
    assert.match(calls[0]!.url, /addParents=folder-b/);
    assert.match(calls[0]!.url, /removeParents=folder-a/);
  });

  it("deleteFile PATCHes /files/{id} with trashed:true (ADR-0009 §2 trash semantics)", async () => {
    // ADR-0009 §2 says Drive delete trashes the file rather than hard-
    // deleting it. The route is the Drive trash route, not DELETE.
    const { fetchImpl, calls } = recordingFetch(() => ({
      status: 200,
      body: { id: "f1", trashed: true },
    }));
    const fn = requireMethod("DriveClient", "deleteFile", fetchImpl);
    await fn("at", "f1");
    assert.match(calls[0]!.method, /^(PATCH|DELETE)$/);
    assert.match(calls[0]!.url, /\/drive\/v3\/files\/f1/);
  });

  it("modifyPermissions POSTs to /files/{id}/permissions for an add", async () => {
    const { fetchImpl, calls } = recordingFetch((call) => {
      // listPermissions follow-up returns an empty list.
      if (call.method === "GET") return { status: 200, body: { permissions: [] } };
      return { status: 200, body: { id: "perm-1", role: "reader" } };
    });
    const fn = requireMethod("DriveClient", "modifyPermissions", fetchImpl);
    await fn("at", "f1", {
      add: [
        {
          type: "user",
          role: "reader",
          emailAddress: "share-target@example.test",
        },
      ],
      remove: [],
      updateRoles: [],
    });
    const addCall = calls.find((c) => c.method === "POST");
    assert.ok(addCall, "expected a POST to /permissions for an ACL add");
    assert.match(addCall!.url, /\/drive\/v3\/files\/f1\/permissions/);
  });
});

// ---------- Docs -------------------------------------------------------

describe("DocsClient mutation surfaces (ADR-0009 §2)", () => {
  it("modifyDocument POSTs /documents/{id}:batchUpdate with requests[]", async () => {
    const { fetchImpl, calls } = recordingFetch(() => ({
      status: 200,
      body: { documentId: "d1", replies: [] },
    }));
    const fn = requireMethod("DocsClient", "modifyDocument", fetchImpl);
    await fn("at", "d1", {
      requests: [{ insertText: { location: { index: 1 }, text: "hi" } }],
    });
    assert.equal(calls[0]?.method, "POST");
    assert.match(calls[0]!.url, /\/documents\/d1:batchUpdate/);
    const sent = JSON.parse(calls[0]!.body) as { requests: unknown[] };
    assert.equal(sent.requests.length, 1);
  });
});

// ---------- Contacts ---------------------------------------------------

describe("ContactsClient mutation surfaces (ADR-0009 §2)", () => {
  it("createContact POSTs /people:createContact", async () => {
    const { fetchImpl, calls } = recordingFetch(() => ({
      status: 200,
      body: { resourceName: "people/c1" },
    }));
    const fn = requireMethod("ContactsClient", "createContact", fetchImpl);
    await fn("at", {
      givenName: "Sample",
      familyName: "Contact",
      emails: ["sample.contact@example.invalid"],
    });
    assert.equal(calls[0]?.method, "POST");
    assert.match(calls[0]!.url, /\/people:createContact/);
  });

  it("modifyContact PATCHes /people/{resourceName}:updateContact", async () => {
    const { fetchImpl, calls } = recordingFetch(() => ({
      status: 200,
      body: { resourceName: "people/c1" },
    }));
    const fn = requireMethod("ContactsClient", "modifyContact", fetchImpl);
    await fn("at", "people/c1", "etag-1", { givenName: "Sample-2" });
    assert.match(calls[0]!.method, /^(PATCH|PUT|POST)$/);
    assert.match(calls[0]!.url, /\/people\/c1:updateContact/);
  });

  it("deleteContact DELETEs /people/{resourceName}:deleteContact", async () => {
    const { fetchImpl, calls } = recordingFetch(() => ({ status: 204, body: "" }));
    const fn = requireMethod("ContactsClient", "deleteContact", fetchImpl);
    await fn("at", "people/c1");
    assert.equal(calls[0]?.method, "DELETE");
    assert.match(calls[0]!.url, /\/people\/c1:deleteContact/);
  });
});

// ---------- Calendar attendee-tier-split test --------------------------

/**
 * ADR-0009 §2: `google.calendar.event.modify` (attendees = {self}) is
 * MEDIUM; if the resulting event has ANY attendee that is not Wasif,
 * the action class escalates to `google.calendar.event.modify.shared`
 * which is HIGH + fresh approval.
 *
 * The classification logic lives in the GoogleService (or wherever
 * backend-engineer puts it). We probe it by importing the service
 * factory and calling the modify entrypoint with attendee-shaped
 * input, asserting the action class actually used.
 *
 * If the helper isn't named exactly as guessed, the test reports
 * "not implemented" — that's a contract gap, not a bypass.
 */
describe("ADR-0009 §2 — calendar attendee-tier classifier", () => {
  it("classifies self-only attendee set as MEDIUM (event.modify)", async () => {
    const classify = await loadClassifier();
    if (!classify) return;
    const ac = classify({
      attendees: [{ email: "wasif@tilt.app", self: true }],
      selfEmail: "wasif@tilt.app",
    });
    assert.equal(
      ac,
      "google.calendar.event.modify",
      "self-only attendee set must classify as google.calendar.event.modify (medium).",
    );
  });

  it("classifies empty attendees set as MEDIUM (event.modify)", async () => {
    const classify = await loadClassifier();
    if (!classify) return;
    const ac = classify({ attendees: [], selfEmail: "wasif@tilt.app" });
    assert.equal(ac, "google.calendar.event.modify");
  });

  it("escalates to HIGH (event.modify.shared) when non-Wasif attendee is present", async () => {
    const classify = await loadClassifier();
    if (!classify) return;
    const ac = classify({
      attendees: [
        { email: "wasif@tilt.app", self: true },
        { email: "external@example.test" },
      ],
      selfEmail: "wasif@tilt.app",
    });
    assert.equal(
      ac,
      "google.calendar.event.modify.shared",
      "Any non-Wasif attendee must escalate to the shared (high) tier — " +
        "ADR-0009 §2 attendee-tier split, the safety reason for the table.",
    );
  });

  it("ADD attendee that is non-Wasif triggers the SHARED (high) path", async () => {
    const classify = await loadClassifier();
    if (!classify) return;
    const ac = classify({
      attendees: [
        { email: "wasif@tilt.app", self: true },
        { email: "newbie@example.test" }, // freshly added
      ],
      selfEmail: "wasif@tilt.app",
      change: { added: ["newbie@example.test"], removed: [] },
    });
    assert.equal(ac, "google.calendar.event.modify.shared");
  });

  it("REMOVE attendee that leaves a non-Wasif attendee STILL triggers SHARED", async () => {
    const classify = await loadClassifier();
    if (!classify) return;
    const ac = classify({
      attendees: [
        { email: "wasif@tilt.app", self: true },
        { email: "remaining@example.test" },
      ],
      selfEmail: "wasif@tilt.app",
      change: { added: [], removed: ["dropped@example.test"] },
    });
    assert.equal(
      ac,
      "google.calendar.event.modify.shared",
      "Removing one external attendee does not de-escalate the modify if " +
        "another non-Wasif attendee remains.",
    );
  });
});

/**
 * Loads the exported classifier from `services/google-mutations.ts`.
 *
 * The classifier is a pure function (proposedAttendees, selfEmail) →
 * action-class string. This loader adapts the older test-side signature
 * `{ attendees, selfEmail }` to the named-export contract so the suite
 * remains green against the canonical helper.
 */
/**
 * Loads the exported classifier from `services/google-mutations.ts`.
 *
 * The canonical helper signature is:
 *   classifyCalendarModifyAction(
 *     proposedAttendees: readonly string[],  // email addresses ONLY
 *     selfEmail: string,
 *   ): "google.calendar.event.modify" | "google.calendar.event.modify.shared"
 *
 * The existing tests pass `Array<{ email, self }>`; this loader adapts
 * by filtering out the self attendee(s) and passing through only the
 * non-self email addresses (the helper treats any non-self address as
 * triggering the .shared tier).
 */
async function loadClassifier(): Promise<
  | ((args: {
      attendees: Array<{ email?: string; self?: boolean }>;
      selfEmail: string;
      change?: { added: string[]; removed: string[] };
    }) => string)
  | null
> {
  try {
    const mod = (await import("../src/services/google-mutations/index.js")) as Record<string, unknown>;
    const fn = mod["classifyCalendarModifyAction"];
    if (typeof fn === "function") {
      const helper = fn as (
        proposed: readonly string[],
        selfEmail: string,
      ) => string;
      return (args) => {
        const self = (args.selfEmail ?? "").trim().toLowerCase();
        // Pass every attendee email through; the helper itself filters
        // out the self entry by comparing to selfEmail.
        const emails = args.attendees
          .map((a) => (typeof a.email === "string" ? a.email : ""))
          .filter((s) => s.length > 0);
        return helper(emails, self);
      };
    }
  } catch {
    // fall through
  }
  throw new Error(
    "classifyCalendarModifyAction not exported from services/google-mutations.ts. " +
      "ADR-0009 §2 makes this the critical correctness-defining function " +
      "for the medium/high split; backend-engineer must export it as a named export.",
  );
}
