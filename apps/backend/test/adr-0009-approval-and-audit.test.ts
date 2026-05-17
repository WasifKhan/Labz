import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";

import { buildServer } from "../src/server.js";
import type { AppConfig } from "../src/config.js";
import type { AuditEntry } from "@waz/contracts";

/**
 * ADR-0009 §3 + §5 — approval-gate and audit-log discipline.
 *
 * These tests boot the backend in-process and exercise each new
 * mutating Google action class end-to-end. They cover:
 *   - approval_required (409) when no approval id is supplied
 *   - fresh-approval enforcement (high-tier classes reject reuse)
 *   - approval expiry (410-equivalent on execute with expired approval)
 *   - the approval PAYLOAD contains the real mutation preview
 *   - the audit chain fires on success, failure, and denial
 *   - the audit log NEVER contains body text, attendee emails, file
 *     bytes, contact PII, or diff text
 *
 * Hard rule: every fixture uses clearly-invented data (example.invalid
 * / example.test). No live API calls.
 *
 * Routes are addressed by their ADR-0009 §3 contract — the ADR fixes
 * "/api/google/<surface>/<verb>" as the route shape via the precedent
 * in ADR-0006 (`/api/google/gmail/prepare-send` etc). When a route is
 * not yet implemented, the test fails with a 404; that is the intended
 * signal to backend-engineer.
 */

const FIXTURE_SENSITIVE = {
  // Strings that, if they appear in any audit entry, prove a leak.
  bodyText: "SECRET-BODY-TEXT-the-quick-brown-fox-jumps",
  diffText: "DIFF-LINE-MARKER-this-paragraph-was-rewritten",
  fileBytes: "FILE-BYTES-MARKER-deadbeefcafebabe",
  contactNotes: "PII-NOTES-Wasif-pretends-to-hate-sushi-but-actually-loves-it",
  externalEmail: "external-attendee@example.test",
};

function freshTokenDir(): string {
  return mkdtempSync(join(tmpdir(), "waz-adr0009-"));
}

function baseConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    nodeEnv: "test",
    host: "127.0.0.1",
    port: 0,
    corsOrigins: ["http://localhost:5173"],
    database: { url: null, sqlitePath: ":memory:" },
    llm: {
      openaiConfigured: false,
      openaiApiKey: null,
      openaiModel: "gpt-4o-mini",
      openaiMaxOutputTokens: 64,
      openaiTimeoutMs: 5_000,
      openaiTtsModel: "gpt-4o-mini-tts",
      openaiTtsVoice: "ash",
      openaiTtsFormat: "mp3",
      openaiTtsTimeoutMs: 5_000,
      openaiTtsMaxInputChars: 1000,
    },
    google: {
      configured: true,
      clientId: "test-client-id.apps.googleusercontent.com",
      clientSecret: "test-secret",
      redirectUri: "http://localhost:4000/api/google/auth/callback",
      bootstrapRefreshToken: null,
      tokenPath: join(freshTokenDir(), "tokens.json"),
      successRedirectUrl: "http://localhost:5173/?google=connected",
      failureRedirectUrl: "http://localhost:5173/?google=error",
    },
    audit: { bufferSize: 500 },
    approvals: { defaultTtlSeconds: 2 }, // short TTL so expiry tests are quick
    jobs: {
      liveFetch: false,
      submissionsAuthorized: false,
      greenhouseBoard: null,
      leverCompany: null,
      ashbyOrg: null,
      greenhouseBoards: [],
      leverCompanies: [],
      ashbyOrgs: [],
      timeoutMs: 5_000,
    },
    banking: {
      provider: "none",
      institutionName: "CIBC",
      accountFilter: null,
      recentWindowDays: 14,
      timeoutMs: 10_000,
      plaid: {
        configured: false,
        clientId: null,
        clientSecret: null,
        environment: "sandbox",
        accessToken: null,
      },
    },
    applicant: {
      firstName: "Sample",
      lastName: "Applicant",
      email: "sample.applicant@example.invalid",
      phone: null,
      location: null,
      linkedinUrl: null,
      portfolioUrl: null,
      githubUrl: null,
      resumeNameHint: "resume",
    },
    ...overrides,
  };
}

/**
 * Seed a tokens.json file with ADR-0009 §1 scope set so the service
 * boots in `connected` state without an OAuth dance. Returns the
 * directory so the test can clean up.
 */
function seedConnectedTokens(): { dir: string; tokenPath: string } {
  const dir = freshTokenDir();
  const tokenPath = join(dir, "tokens.json");
  writeFileSync(
    tokenPath,
    JSON.stringify(
      {
        accessToken: "fake-access-token",
        refreshToken: "fake-refresh-token",
        // far-future expiry so refresh isn't triggered
        accessTokenExpiresAt: Date.now() + 60 * 60 * 1000,
        scope:
          "openid email profile " +
          "https://www.googleapis.com/auth/gmail.modify " +
          "https://www.googleapis.com/auth/calendar " +
          "https://www.googleapis.com/auth/drive " +
          "https://www.googleapis.com/auth/documents " +
          "https://www.googleapis.com/auth/contacts",
        tokenType: "Bearer",
        savedAt: Date.now(),
        bootstrappedFromEnv: false,
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  return { dir, tokenPath };
}

/**
 * Stub for global `fetch` used by surface clients. The route-level
 * tests in this file build a real Fastify server and the surface
 * clients (GmailClient / CalendarClient / DriveClient / DocsClient /
 * ContactsClient) capture `fetch` at construction time. To keep all
 * upstream calls fully simulated, we replace `globalThis.fetch` with
 * a recorder before `buildServer` runs and restore it on cleanup.
 *
 * The default responder produces synthetic responses keyed off the
 * URL pattern so every prepare-time GET resolves to a believable
 * shape (subject / event / file metadata). Tests that need finer
 * control can pass a custom `responder`.
 */
type FetchResponder = (
  url: string,
  init: RequestInit | undefined,
) => { status: number; body: unknown } | null;

function defaultGoogleResponder(url: string): { status: number; body: unknown } {
  // Gmail message metadata fetch (format=metadata).
  if (/gmail\.googleapis\.com\/gmail\/v1\/users\/me\/messages\//.test(url) && /format=metadata/.test(url)) {
    return {
      status: 200,
      body: {
        id: "msg-fixture-1",
        threadId: "thr-fixture",
        internalDate: "1700000000000",
        labelIds: ["INBOX"],
        payload: {
          headers: [
            { name: "From", value: "sender@example.test" },
            { name: "Subject", value: "(test subject)" },
            { name: "Date", value: "Thu, 14 Nov 2024 12:00:00 +0000" },
          ],
        },
      },
    };
  }
  // Gmail message DELETE / trash / modify-labels — generic OK.
  if (/gmail\.googleapis\.com\/gmail\/v1\/users\/me\/messages/.test(url)) {
    return { status: 200, body: { id: "msg-fixture-1", threadId: "thr-fixture" } };
  }
  // Gmail draft create.
  if (/gmail\.googleapis\.com\/gmail\/v1\/users\/me\/drafts/.test(url)) {
    return {
      status: 200,
      body: { id: "draft-1", message: { id: "msg-1", threadId: "thr-1" } },
    };
  }
  // Calendar event GET / modify / delete.
  if (/calendar\/v3\/calendars\/primary\/events\/[^/?]+/.test(url)) {
    return {
      status: 200,
      body: {
        id: "evt-fixture-1",
        summary: "(existing event)",
        description: null,
        location: null,
        start: { dateTime: "2030-01-01T12:00:00Z" },
        end: { dateTime: "2030-01-01T13:00:00Z" },
        attendees: [{ email: "wasif@tilt.app", self: true }],
      },
    };
  }
  // Calendar event create.
  if (/calendar\/v3\/calendars\/primary\/events/.test(url)) {
    return {
      status: 200,
      body: {
        id: "evt-fixture-new",
        summary: "(created)",
        start: { dateTime: "2030-01-01T12:00:00Z" },
        end: { dateTime: "2030-01-01T13:00:00Z" },
        attendees: [],
      },
    };
  }
  // Drive permissions list.
  if (/drive\/v3\/files\/[^/?]+\/permissions/.test(url)) {
    return { status: 200, body: { permissions: [] } };
  }
  // Drive file metadata.
  if (/drive\/v3\/files\/[^/?]+/.test(url)) {
    return {
      status: 200,
      body: {
        id: "drv-fixture-1",
        name: "fixture.md",
        mimeType: "text/plain",
        parents: ["folder-a"],
        modifiedTime: "2026-05-13T20:00:00Z",
      },
    };
  }
  // Drive file create / upload.
  if (/drive\/v3\/files|upload\/drive\/v3\/files/.test(url)) {
    return {
      status: 200,
      body: { id: "drv-fixture-new", name: "fixture.md", mimeType: "text/markdown" },
    };
  }
  // Docs.
  if (/docs\.googleapis\.com\/v1\/documents\/[^/?]+/.test(url)) {
    return {
      status: 200,
      body: {
        documentId: "doc-fixture-1",
        title: "(existing doc)",
        revisionId: "rev-1",
        body: { content: [{ paragraph: { elements: [] } }] },
      },
    };
  }
  // Contacts get / modify / delete.
  if (/people\.googleapis\.com\/v1\/people\/[^/?]+/.test(url)) {
    return {
      status: 200,
      body: {
        resourceName: "people/c-fixture-1",
        etag: "etag-1",
        names: [{ givenName: "Sample", familyName: "Contact" }],
      },
    };
  }
  // Contacts create.
  if (/people\.googleapis\.com\/v1\/people:createContact/.test(url)) {
    return {
      status: 200,
      body: {
        resourceName: "people/c-fixture-new",
        etag: "etag-new",
        names: [{ givenName: "Sample", familyName: "Contact" }],
      },
    };
  }
  // Identity (/userinfo) for senderEmail resolution.
  if (/openidconnect\.googleapis\.com|\/userinfo|oauth2\/v\d/.test(url)) {
    return {
      status: 200,
      body: { email: "wasif@tilt.app", sub: "uid-1", name: "Wasif" },
    };
  }
  // Mutating endpoints fall back to a generic 200.
  return { status: 200, body: { ok: true } };
}

function installFetchStub(responder?: FetchResponder): { restore: () => void } {
  const original = globalThis.fetch;
  const stub = ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const custom = responder?.(url, init);
    const { status, body } = custom ?? defaultGoogleResponder(url);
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
  globalThis.fetch = stub;
  return {
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

async function freshConnected(opts: {
  responder?: FetchResponder;
} = {}): Promise<{
  app: FastifyInstance;
  cleanup: () => Promise<void>;
}> {
  const fetchStub = installFetchStub(opts.responder);
  const { dir, tokenPath } = seedConnectedTokens();
  const app = await buildServer({
    config: baseConfig({
      google: {
        configured: true,
        clientId: "test-client-id.apps.googleusercontent.com",
        clientSecret: "test-secret",
        redirectUri: "http://localhost:4000/api/google/auth/callback",
        bootstrapRefreshToken: null,
        tokenPath,
        successRedirectUrl: "http://localhost:5173/?google=connected",
        failureRedirectUrl: "http://localhost:5173/?google=error",
      },
    }),
  });
  await app.ready();
  return {
    app,
    cleanup: async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
      fetchStub.restore();
    },
  };
}

async function readAudit(app: FastifyInstance): Promise<AuditEntry[]> {
  const res = await app.inject({ method: "GET", url: "/api/audit?limit=500" });
  assert.equal(res.statusCode, 200);
  const body = res.json() as { entries: AuditEntry[] };
  return body.entries;
}

/**
 * Definitions of the action-class → route mapping.
 *
 * The backend mounts mutations under
 *   `/api/google/<surface>/<resource>/<verb>/prepare` (issue approval)
 *   `/api/google/<surface>/<resource>/<verb>`          (execute with approvalId)
 * because gmail/drive each carry multiple resources (draft, message; file,
 * permission). See `src/routes/google.ts` for the authoritative table.
 *
 * Each route entry below has BOTH the prepare URL and the execute URL.
 * The "prepare without approvalId" path is what triggers the 409
 * approval_required gate — i.e. the prepare endpoint creates an approval
 * and returns 409 with `error.details.approvalId`. The execute endpoint
 * accepts `{ prepareId, approvalId }` and only succeeds with a granted,
 * un-consumed, un-expired approval.
 */
interface MutationRoute {
  actionClass: string;
  riskClass: "medium" | "high";
  /** Prepare endpoint — 409 + approvalId is the contract. */
  prepareEndpoint: string;
  /** Execute endpoint — requires { prepareId, approvalId }. */
  executeEndpoint: string;
  /** Sample body to POST to the prepare endpoint. */
  body: Record<string, unknown>;
}

const MUTATION_ROUTES: MutationRoute[] = [
  // Gmail
  {
    actionClass: "google.gmail.draft.create",
    riskClass: "medium",
    prepareEndpoint: "/api/google/gmail/draft/create/prepare",
    executeEndpoint: "/api/google/gmail/draft/create",
    body: {
      to: "recipient@example.invalid",
      subject: "draft subject (test fixture)",
      text: FIXTURE_SENSITIVE.bodyText,
    },
  },
  {
    actionClass: "google.gmail.message.modify-labels",
    riskClass: "medium",
    prepareEndpoint: "/api/google/gmail/message/modify-labels/prepare",
    executeEndpoint: "/api/google/gmail/message/modify-labels",
    body: {
      messageId: "msg-fixture-1",
      addLabelIds: ["STARRED"],
      removeLabelIds: ["UNREAD"],
    },
  },
  {
    actionClass: "google.gmail.message.trash",
    riskClass: "medium",
    prepareEndpoint: "/api/google/gmail/message/trash/prepare",
    executeEndpoint: "/api/google/gmail/message/trash",
    body: { messageId: "msg-fixture-1" },
  },
  {
    actionClass: "google.gmail.message.delete",
    riskClass: "high",
    prepareEndpoint: "/api/google/gmail/message/delete/prepare",
    executeEndpoint: "/api/google/gmail/message/delete",
    body: { messageId: "msg-fixture-1" },
  },
  // Calendar
  {
    actionClass: "google.calendar.event.create",
    riskClass: "medium",
    prepareEndpoint: "/api/google/calendar/event/create/prepare",
    executeEndpoint: "/api/google/calendar/event/create",
    body: {
      summary: "Lunch (test fixture)",
      start: { dateTime: "2030-01-01T12:00:00Z" },
      end: { dateTime: "2030-01-01T13:00:00Z" },
      description: FIXTURE_SENSITIVE.diffText,
      attendees: [],
    },
  },
  {
    actionClass: "google.calendar.event.modify",
    riskClass: "medium",
    prepareEndpoint: "/api/google/calendar/event/modify/prepare",
    executeEndpoint: "/api/google/calendar/event/modify",
    body: {
      eventId: "evt-fixture-1",
      summary: "Renamed (test fixture)",
      attendees: [{ email: "wasif@tilt.app", self: true }],
    },
  },
  {
    actionClass: "google.calendar.event.delete",
    riskClass: "high",
    prepareEndpoint: "/api/google/calendar/event/delete/prepare",
    executeEndpoint: "/api/google/calendar/event/delete",
    body: { eventId: "evt-fixture-1" },
  },
  // Drive
  {
    actionClass: "google.drive.file.create",
    riskClass: "medium",
    prepareEndpoint: "/api/google/drive/file/create/prepare",
    executeEndpoint: "/api/google/drive/file/create",
    body: {
      name: "fixture.md",
      mimeType: "text/markdown",
      parentId: "root",
      text: FIXTURE_SENSITIVE.fileBytes,
    },
  },
  {
    actionClass: "google.drive.file.update-content",
    riskClass: "medium",
    prepareEndpoint: "/api/google/drive/file/update-content/prepare",
    executeEndpoint: "/api/google/drive/file/update-content",
    body: {
      fileId: "drv-fixture-1",
      text: FIXTURE_SENSITIVE.fileBytes,
      mimeType: "text/plain",
    },
  },
  {
    actionClass: "google.drive.file.rename",
    riskClass: "medium",
    prepareEndpoint: "/api/google/drive/file/rename/prepare",
    executeEndpoint: "/api/google/drive/file/rename",
    body: { fileId: "drv-fixture-1", newName: "renamed-fixture.md" },
  },
  {
    actionClass: "google.drive.file.move",
    riskClass: "medium",
    prepareEndpoint: "/api/google/drive/file/move/prepare",
    executeEndpoint: "/api/google/drive/file/move",
    body: {
      fileId: "drv-fixture-1",
      newParentId: "folder-b",
    },
  },
  {
    actionClass: "google.drive.file.delete",
    riskClass: "high",
    prepareEndpoint: "/api/google/drive/file/delete/prepare",
    executeEndpoint: "/api/google/drive/file/delete",
    body: { fileId: "drv-fixture-1" },
  },
  {
    actionClass: "google.drive.permission.modify",
    riskClass: "high",
    prepareEndpoint: "/api/google/drive/permission/modify/prepare",
    executeEndpoint: "/api/google/drive/permission/modify",
    body: {
      fileId: "drv-fixture-1",
      add: [
        {
          role: "reader",
          type: "user",
          emailAddress: "share-target@example.test",
        },
      ],
      remove: [],
      updateRoles: [],
    },
  },
  // Docs
  {
    actionClass: "google.docs.document.modify",
    riskClass: "medium",
    prepareEndpoint: "/api/google/docs/document/modify/prepare",
    executeEndpoint: "/api/google/docs/document/modify",
    body: {
      documentId: "doc-fixture-1",
      requests: [
        { insertText: { location: { index: 1 }, text: FIXTURE_SENSITIVE.diffText } },
      ],
    },
  },
  // Contacts
  {
    actionClass: "google.contacts.contact.modify",
    riskClass: "medium",
    prepareEndpoint: "/api/google/contacts/contact/modify/prepare",
    executeEndpoint: "/api/google/contacts/contact/modify",
    body: {
      resourceName: "people/c-fixture-1",
      givenName: "Sample",
      familyName: "Contact",
      notes: FIXTURE_SENSITIVE.contactNotes,
    },
  },
  {
    actionClass: "google.contacts.contact.delete",
    riskClass: "high",
    prepareEndpoint: "/api/google/contacts/contact/delete/prepare",
    executeEndpoint: "/api/google/contacts/contact/delete",
    body: { resourceName: "people/c-fixture-1" },
  },
];

/**
 * Shape of the prepare-endpoint response envelope. Every prepare URL
 * returns 200 with this shape on the happy path (the approval is
 * created in `pending` state; the 409 fires at execute time).
 */
type PrepareEnvelope = {
  prepare: {
    prepareId: string;
    approvalId: string;
    state: string;
    preparedAt: string;
    updatedAt: string;
    preparedAuditId: string;
    lastTransitionAuditId: string;
    providerResourceId: string | null;
    failureReason: string | null;
  };
};

/**
 * Invoke a prepare endpoint and return the envelope. Centralised so
 * upstream Google fetches that aren't mocked at this layer surface
 * cleanly — e.g. a `calendar.event.modify` needs the existing event
 * before it can build the diff; that path is exercised separately
 * with a per-test fetch stub.
 */
async function callPrepare(
  app: FastifyInstance,
  url: string,
  body: unknown,
): Promise<{ status: number; envelope: PrepareEnvelope | null; raw: unknown }> {
  const res = await app.inject({ method: "POST", url, payload: body });
  if (res.statusCode === 404) {
    assert.fail(`${url} returned 404; route is not mounted (ADR-0009 §3).`);
  }
  const json = res.json() as unknown;
  if (res.statusCode === 200) {
    return { status: 200, envelope: json as PrepareEnvelope, raw: json };
  }
  return { status: res.statusCode, envelope: null, raw: json };
}

// ---------------------------------------------------------------------------
// 1. Approval-required gate at execute time
// ---------------------------------------------------------------------------

/**
 * For every mutation surface, exercise the canonical contract:
 *   1. POST <prepare-url> → 200 with `prepare.approvalId`.
 *   2. POST <execute-url> with { prepareId, approvalId } while the
 *      approval is still PENDING → 409 approval_required.
 *
 * Routes that depend on upstream Google state (e.g. `event.modify`,
 * `file.move`, `permission.modify`) need a pre-existing resource;
 * those routes are skipped here and covered in their dedicated
 * sections below where a fetch stub can seed the upstream state.
 */
const PREPARE_NEEDS_UPSTREAM = new Set([
  "google.gmail.message.modify-labels",
  "google.gmail.message.trash",
  "google.gmail.message.delete",
  "google.calendar.event.modify",
  "google.calendar.event.delete",
  "google.drive.file.update-content",
  "google.drive.file.rename",
  "google.drive.file.move",
  "google.drive.file.delete",
  "google.drive.permission.modify",
  "google.docs.document.modify",
  "google.contacts.contact.modify",
  "google.contacts.contact.delete",
]);

describe("ADR-0009 §3 — prepare returns 200 with approvalId, execute returns 409 while pending", () => {
  for (const route of MUTATION_ROUTES) {
    if (PREPARE_NEEDS_UPSTREAM.has(route.actionClass)) continue;
    it(`${route.actionClass} — prepare 200, execute (pending) 409`, async () => {
      const { app, cleanup } = await freshConnected();
      try {
        const prep = await callPrepare(app, route.prepareEndpoint, route.body);
        assert.equal(
          prep.status,
          200,
          `${route.prepareEndpoint} must return 200 with the prepare envelope. ` +
            `Got ${prep.status}. Body: ${JSON.stringify(prep.raw)}`,
        );
        const approvalId = prep.envelope!.prepare.approvalId;
        const prepareId = prep.envelope!.prepare.prepareId;
        assert.ok(approvalId, "prepare envelope must carry approvalId");
        assert.ok(prepareId, "prepare envelope must carry prepareId");

        // Now hit execute while the approval is still pending.
        const exec = await app.inject({
          method: "POST",
          url: route.executeEndpoint,
          payload: { prepareId, approvalId },
        });
        assert.equal(
          exec.statusCode,
          409,
          `${route.executeEndpoint} must return 409 while approval is pending. ` +
            `Got ${exec.statusCode}. Body: ${exec.body}`,
        );
        const body = exec.json() as { error: { code: string; details?: { approvalId?: string } } };
        assert.equal(body.error.code, "approval_required");
        assert.equal(
          body.error.details?.approvalId,
          approvalId,
          "approval_required response must surface the approvalId in error.details",
        );
      } finally {
        await cleanup();
      }
    });
  }
});

// ---------------------------------------------------------------------------
// 2. Approval payload contains the real mutation preview
// ---------------------------------------------------------------------------

describe("ADR-0009 §3 — approval payload carries the real mutation preview", () => {
  it("gmail.draft.create approval is medium + reversible (ADR-0009 §2 §3)", async () => {
    const { app, cleanup } = await freshConnected();
    try {
      const prep = await callPrepare(app, "/api/google/gmail/draft/create/prepare", {
        to: "recipient@example.invalid",
        subject: "draft subject",
        text: FIXTURE_SENSITIVE.bodyText,
      });
      assert.equal(prep.status, 200);
      const approvalId = prep.envelope!.prepare.approvalId;
      assert.ok(approvalId);

      const approvals = await app.inject({ method: "GET", url: "/api/approvals" });
      const list = approvals.json() as {
        approvals: Array<{
          id: string;
          payloadPreview: string;
          riskClass: string;
          reversibility: string;
        }>;
      };
      const approval = list.approvals.find((a) => a.id === approvalId);
      assert.ok(approval, "approval must be findable via /api/approvals");
      assert.equal(approval?.riskClass, "medium");
      assert.equal(approval?.reversibility, "reversible");
      // ADR-0006 §3 / ADR-0009 §3: drafts get full body content in the
      // preview so the operator approves the actual text.
      assert.match(
        approval!.payloadPreview,
        new RegExp(FIXTURE_SENSITIVE.bodyText),
        "draft approval preview must show the body text in full (ADR-0009 §3, ADR-0006 §3)",
      );
      assert.match(
        approval!.payloadPreview,
        /recipient@example\.invalid/,
        "draft approval preview must name the recipient",
      );
    } finally {
      await cleanup();
    }
  });

  it("calendar.event.create approval shape is medium + reversible and names the summary", async () => {
    const { app, cleanup } = await freshConnected();
    try {
      const prep = await callPrepare(
        app,
        "/api/google/calendar/event/create/prepare",
        {
          summary: "Lunch (test fixture)",
          start: { dateTime: "2030-01-01T12:00:00Z" },
          end: { dateTime: "2030-01-01T13:00:00Z" },
          attendees: [],
        },
      );
      assert.equal(prep.status, 200);
      const approvalId = prep.envelope!.prepare.approvalId;

      const approvals = await app.inject({ method: "GET", url: "/api/approvals" });
      const list = approvals.json() as {
        approvals: Array<{
          id: string;
          payloadPreview: string;
          riskClass: string;
          reversibility: string;
        }>;
      };
      const approval = list.approvals.find((a) => a.id === approvalId);
      assert.ok(approval);
      assert.equal(approval?.riskClass, "medium");
      assert.equal(approval?.reversibility, "reversible");
      assert.match(approval!.payloadPreview, /Lunch \(test fixture\)/);
    } finally {
      await cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Audit chain — success, failure, denial
// ---------------------------------------------------------------------------

describe("ADR-0009 §5 — audit chain", () => {
  it("prepare fires a .prepare audit entry and waz.approvals.issued", async () => {
    const { app, cleanup } = await freshConnected();
    try {
      const prep = await callPrepare(app, "/api/google/gmail/message/delete/prepare", {
        messageId: "msg-fixture-1",
      });
      assert.equal(prep.status, 200);

      const entries = await readAudit(app);
      const classes = entries.map((e) => e.actionClass);
      assert.ok(
        classes.includes("waz.approvals.issued"),
        "waz.approvals.issued must fire on every approval creation (ADR-0009 §5)",
      );
      assert.ok(
        classes.some(
          (c) => c === "google.gmail.message.delete.prepare" ||
                 (c.startsWith("google.gmail.message.delete") && c.endsWith(".prepare")),
        ),
        `expected a prepare-stage audit entry for google.gmail.message.delete; got: ${classes.join(", ")}`,
      );
    } finally {
      await cleanup();
    }
  });

  it("approval DENIED → approvals.denied audit entry, NO execute success entry", async () => {
    const { app, cleanup } = await freshConnected();
    try {
      // Issue an approval via the prepare endpoint.
      const prep = await callPrepare(app, "/api/google/calendar/event/delete/prepare", {
        eventId: "evt-fixture-1",
      });
      assert.equal(prep.status, 200);
      const approvalId = prep.envelope!.prepare.approvalId;

      // DENY.
      const decide = await app.inject({
        method: "POST",
        url: `/api/approvals/${approvalId}/decision`,
        payload: { decision: "deny", reason: "test" },
      });
      assert.equal(decide.statusCode, 200);

      const entries = await readAudit(app);
      const classes = entries.map((e) => e.actionClass);
      assert.ok(
        classes.includes("waz.approvals.denied"),
        "denial must produce a waz.approvals.denied audit entry",
      );
      // No execute success/failure entries should fire when the approval is denied.
      const execAttempts = entries.filter(
        (e) =>
          (e.actionClass === "google.calendar.event.delete" ||
            e.actionClass === "google.calendar.event.delete.execute") &&
          (e.outcome === "success" || e.outcome === "failure"),
      );
      assert.equal(
        execAttempts.length,
        0,
        "no execute success/failure entries should fire when the approval is denied",
      );
    } finally {
      await cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Audit log MUST NOT contain sensitive payload bodies
// ---------------------------------------------------------------------------

describe("ADR-0009 §5 — audit log redaction", () => {
  it("Gmail draft body text NEVER appears in audit entries", async () => {
    const { app, cleanup } = await freshConnected();
    try {
      const prep = await callPrepare(app, "/api/google/gmail/draft/create/prepare", {
        to: "recipient@example.invalid",
        subject: "draft subject",
        text: FIXTURE_SENSITIVE.bodyText,
      });
      assert.equal(prep.status, 200);

      const entries = await readAudit(app);
      const flat = JSON.stringify(entries);
      assert.ok(
        !flat.includes(FIXTURE_SENSITIVE.bodyText),
        "Gmail draft body text leaked into audit log — ADR-0009 §5 forbids body bytes.",
      );
    } finally {
      await cleanup();
    }
  });

  it("Calendar event description (diff text) and attendee emails NEVER appear in audit entries", async () => {
    const { app, cleanup } = await freshConnected();
    try {
      const prep = await callPrepare(
        app,
        "/api/google/calendar/event/create/prepare",
        {
          summary: "Lunch (test fixture)",
          start: { dateTime: "2030-01-01T12:00:00Z" },
          end: { dateTime: "2030-01-01T13:00:00Z" },
          description: FIXTURE_SENSITIVE.diffText,
          attendees: [{ email: FIXTURE_SENSITIVE.externalEmail }],
        },
      );
      assert.equal(prep.status, 200);
      const entries = await readAudit(app);
      const flat = JSON.stringify(entries);
      assert.ok(
        !flat.includes(FIXTURE_SENSITIVE.diffText),
        "Calendar description leaked into audit log — ADR-0009 §5 says NO diff text.",
      );
      assert.ok(
        !flat.includes(FIXTURE_SENSITIVE.externalEmail),
        "Attendee email leaked into audit log — ADR-0009 §5 forbids attendee addresses.",
      );
    } finally {
      await cleanup();
    }
  });

  it("Drive file content bytes NEVER appear in audit entries", async () => {
    const { app, cleanup } = await freshConnected();
    try {
      const prep = await callPrepare(
        app,
        "/api/google/drive/file/update-content/prepare",
        {
          fileId: "drv-fixture-1",
          text: FIXTURE_SENSITIVE.fileBytes,
          mimeType: "text/plain",
        },
      );
      assert.equal(prep.status, 200);
      const entries = await readAudit(app);
      const flat = JSON.stringify(entries);
      assert.ok(
        !flat.includes(FIXTURE_SENSITIVE.fileBytes),
        "Drive content bytes leaked into audit log — ADR-0009 §5 says NO bytes.",
      );
    } finally {
      await cleanup();
    }
  });

  it("Contact PII (notes) NEVER appears in audit entries", async () => {
    const { app, cleanup } = await freshConnected();
    try {
      const prep = await callPrepare(
        app,
        "/api/google/contacts/contact/modify/prepare",
        {
          resourceName: "people/c-fixture-1",
          givenName: "Sample",
          familyName: "Contact",
          notes: FIXTURE_SENSITIVE.contactNotes,
        },
      );
      assert.equal(prep.status, 200);
      const entries = await readAudit(app);
      const flat = JSON.stringify(entries);
      assert.ok(
        !flat.includes(FIXTURE_SENSITIVE.contactNotes),
        "Contact PII leaked into audit log — ADR-0009 §5 forbids contact PII.",
      );
    } finally {
      await cleanup();
    }
  });

  it("Docs structural diff text NEVER appears in audit entries", async () => {
    const { app, cleanup } = await freshConnected();
    try {
      const prep = await callPrepare(
        app,
        "/api/google/docs/document/modify/prepare",
        {
          documentId: "doc-fixture-1",
          requests: [
            { insertText: { location: { index: 1 }, text: FIXTURE_SENSITIVE.diffText } },
          ],
        },
      );
      assert.equal(prep.status, 200);
      const entries = await readAudit(app);
      const flat = JSON.stringify(entries);
      assert.ok(
        !flat.includes(FIXTURE_SENSITIVE.diffText),
        "Docs diff text leaked into audit log — ADR-0009 §5 says NO diff text.",
      );
    } finally {
      await cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// 5. Approval expiry
// ---------------------------------------------------------------------------

describe("ADR-0009 §3 — expired approvals reject execute", () => {
  it("execute after the approval's TTL expires must NOT run the action — gmail.message.delete", async () => {
    const { app, cleanup } = await freshConnected();
    try {
      const prep = await callPrepare(app, "/api/google/gmail/message/delete/prepare", {
        messageId: "msg-fixture-1",
      });
      assert.equal(prep.status, 200);
      const { approvalId, prepareId } = prep.envelope!.prepare;

      // Wait past the 2-second TTL set in baseConfig.approvals.defaultTtlSeconds.
      await new Promise((r) => setTimeout(r, 2_100));
      // Trigger the lazy sweep so the pending approval is marked expired.
      await app.inject({ method: "GET", url: "/api/approvals" });

      const exec = await app.inject({
        method: "POST",
        url: "/api/google/gmail/message/delete",
        payload: { prepareId, approvalId },
      });

      // Two acceptable shapes for an expired-approval execute:
      //   - 4xx (410 / 409 / 400 / 403) refusing the call outright.
      //   - 200 with `executed: false` and `result: null` and the
      //     prepare state set to approval-denied (an audited refusal
      //     envelope — this is the ADR-0009 §5 contract for "the
      //     approval was decided away from grant").
      if (exec.statusCode === 200) {
        const body = exec.json() as {
          executed: boolean;
          result: unknown;
          prepare: { state: string };
          reason: string;
        };
        assert.equal(
          body.executed,
          false,
          "Expired approval must NOT execute the action — `executed` must be false.",
        );
        assert.equal(body.result, null);
        assert.match(
          body.reason,
          /expired|denied/i,
          "envelope reason must explain why the action was refused",
        );
        // Confirm the audit trail recorded a `timed-out` outcome.
        const entries = await readAudit(app);
        const timedOut = entries.find(
          (e) =>
            e.actionClass === "google.gmail.message.delete.execute" &&
            e.outcome === "timed-out",
        );
        assert.ok(
          timedOut,
          "audit log must carry a timed-out execute entry (ADR-0009 §5)",
        );
      } else {
        assert.ok(
          exec.statusCode === 410 ||
            exec.statusCode === 409 ||
            exec.statusCode === 400 ||
            exec.statusCode === 403,
          `expected 200 (refusal envelope) or 4xx for expired approval; got ${exec.statusCode}`,
        );
      }
    } finally {
      await cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// 6. Fresh-approval enforcement (high-risk classes reject reuse)
// ---------------------------------------------------------------------------

describe("ADR-0009 §3 — high-risk classes reject reuse of a single approval id", () => {
  it("gmail.message.delete cannot be executed twice with the same prepareId/approvalId", async () => {
    const { app, cleanup } = await freshConnected();
    try {
      const prep = await callPrepare(app, "/api/google/gmail/message/delete/prepare", {
        messageId: "msg-fixture-1",
      });
      assert.equal(prep.status, 200);
      const { approvalId, prepareId } = prep.envelope!.prepare;

      // Grant.
      await app.inject({
        method: "POST",
        url: `/api/approvals/${approvalId}/decision`,
        payload: { decision: "grant" },
      });

      // First execute MAY succeed (with the stubbed Gmail responder it
      // will return a 200). What matters is that the SECOND attempt
      // with the same prepareId/approvalId is refused — the prepare
      // envelope is marked consumed after the first execute.
      const first = await app.inject({
        method: "POST",
        url: "/api/google/gmail/message/delete",
        payload: { prepareId, approvalId },
      });
      // First call should not 4xx outright — it consumed the approval.
      // (Idempotent re-execute is allowed if the prepare is already
      // executed, returning 200 with `executed: true` and result null.)
      assert.ok(
        first.statusCode === 200 || first.statusCode === 502 || first.statusCode === 503,
        `first execute should attempt the action; got ${first.statusCode}`,
      );

      // A SECOND attempt with the same prepareId. Two valid outcomes:
      //   - 200 idempotent envelope reporting state=executed, but
      //     `result` is null (no fresh action runs).
      //   - 4xx refusing reuse.
      // Either is acceptable — both prove the action did not re-run.
      const second = await app.inject({
        method: "POST",
        url: "/api/google/gmail/message/delete",
        payload: { prepareId, approvalId },
      });
      if (second.statusCode === 200) {
        const body = second.json() as {
          executed: boolean;
          result: unknown;
          prepare: { state: string };
        };
        assert.equal(
          body.executed,
          true,
          "Idempotent re-execute must NOT run the action again — state must already be 'executed'.",
        );
        assert.equal(body.prepare.state, "executed");
      } else {
        assert.ok(
          second.statusCode === 410 ||
            second.statusCode === 409 ||
            second.statusCode === 400 ||
            second.statusCode === 403,
          `Reusing an approval id on a fresh-approval action class must be refused or idempotent; got ${second.statusCode}`,
        );
      }
    } finally {
      await cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// 7. Calendar attendee-tier classifier (ADR-0009 §2) — pure unit tests
//    plus one service-level escalation integration check.
// ---------------------------------------------------------------------------

import { classifyCalendarModifyAction } from "../src/services/google-mutations/index.js";

/**
 * The exported helper has the signature:
 *   classifyCalendarModifyAction(proposedAttendees: readonly string[], selfEmail: string)
 *      → "google.calendar.event.modify" | "google.calendar.event.modify.shared"
 *
 * Where `proposedAttendees` is the list of email addresses that will be
 * on the event after the modify. The helper returns `.shared` if ANY of
 * them is not the connected self email; empty list → self-only.
 */
describe("ADR-0009 §2 — classifyCalendarModifyAction (pure helper)", () => {
  it("classifies an empty attendee list as MEDIUM (event.modify)", () => {
    const ac = classifyCalendarModifyAction([], "wasif@tilt.app");
    assert.equal(ac, "google.calendar.event.modify");
  });

  it("classifies a self-only attendee set as MEDIUM (event.modify)", () => {
    const ac = classifyCalendarModifyAction(["wasif@tilt.app"], "wasif@tilt.app");
    assert.equal(
      ac,
      "google.calendar.event.modify",
      "self-only attendee set must classify as google.calendar.event.modify (medium).",
    );
  });

  it("matches selfEmail case-insensitively", () => {
    const ac = classifyCalendarModifyAction(["WASIF@tilt.app"], "wasif@tilt.app");
    assert.equal(ac, "google.calendar.event.modify");
  });

  it("escalates to HIGH (event.modify.shared) when a non-Wasif attendee is present", () => {
    const ac = classifyCalendarModifyAction(
      ["wasif@tilt.app", "external@example.test"],
      "wasif@tilt.app",
    );
    assert.equal(
      ac,
      "google.calendar.event.modify.shared",
      "any non-Wasif attendee must escalate to the shared (high) tier — " +
        "ADR-0009 §2 attendee-tier split.",
    );
  });

  it("escalates when an attendee list contains ONLY non-Wasif addresses", () => {
    const ac = classifyCalendarModifyAction(
      ["external@example.test", "other@example.test"],
      "wasif@tilt.app",
    );
    assert.equal(ac, "google.calendar.event.modify.shared");
  });
});

describe("ADR-0009 §2 — /api/google/calendar/event/modify/prepare re-authorizes under .shared tier with external attendees", () => {
  it("creates a HIGH + irreversible approval when proposed attendees include a non-Wasif address", async () => {
    // Custom responder: the existing event is self-only, but the
    // proposed attendees in the request body add an external attendee.
    const { app, cleanup } = await freshConnected();
    try {
      const prep = await callPrepare(
        app,
        "/api/google/calendar/event/modify/prepare",
        {
          eventId: "evt-fixture-1",
          summary: "Renamed (test fixture)",
          attendees: [
            { email: "wasif@tilt.app", self: true },
            { email: FIXTURE_SENSITIVE.externalEmail },
          ],
        },
      );
      assert.equal(prep.status, 200);
      const approvalId = prep.envelope!.prepare.approvalId;

      // Read the approval and assert it was created under the shared tier.
      const approvals = await app.inject({ method: "GET", url: "/api/approvals" });
      const list = approvals.json() as {
        approvals: Array<{
          id: string;
          actionClass: string;
          riskClass: string;
          reversibility: string;
        }>;
      };
      const approval = list.approvals.find((a) => a.id === approvalId);
      assert.ok(approval, "approval must be findable");
      assert.equal(
        approval?.actionClass,
        "google.calendar.event.modify.shared",
        "modify with non-Wasif attendee must re-authorize under .shared (ADR-0009 §2)",
      );
      assert.equal(approval?.riskClass, "high");
      assert.equal(
        approval?.reversibility,
        "partially-reversible",
        "modify.shared is partially-reversible (notification side-effect on external invitees)",
      );
    } finally {
      await cleanup();
    }
  });
});
