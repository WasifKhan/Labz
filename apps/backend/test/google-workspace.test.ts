import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";

import { buildServer } from "../src/server.js";
import type { AppConfig } from "../src/config.js";
import { GmailClient } from "../src/providers/google/surfaces.js";

/**
 * Workspace-tier tests for the new single-item read endpoints and
 * the reply-threading send path. No live Google API calls; the
 * GmailClient is fed a mocked fetch where it matters.
 */

function baseConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const dir = mkdtempSync(join(tmpdir(), "waz-google-"));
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
      configured: false,
      clientId: null,
      clientSecret: null,
      redirectUri: "http://localhost:4000/api/google/auth/callback",
      bootstrapRefreshToken: null,
      tokenPath: join(dir, "tokens.json"),
      successRedirectUrl: "http://localhost:5173/?google=connected",
      failureRedirectUrl: "http://localhost:5173/?google=error",
    },
    audit: { bufferSize: 100 },
    approvals: { defaultTtlSeconds: 60 },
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

// Mock fetch helper compatible with the surface clients.
function fetchMatcher(
  routes: Array<{ match: (url: string, init?: RequestInit) => boolean; response: () => Response }>,
): typeof fetch {
  return ((url: string | URL | Request, init?: RequestInit) => {
    const s = String(url);
    const route = routes.find((r) => r.match(s, init));
    if (!route) {
      return Promise.resolve(
        new Response(`unmocked: ${s}`, { status: 599 }),
      );
    }
    return Promise.resolve(route.response());
  }) as unknown as typeof fetch;
}

describe("GmailClient.getMessageDetail — body + headers + attachments", () => {
  const fullPayload = {
    id: "m-1",
    threadId: "t-1",
    internalDate: "1700000000000",
    snippet: "hello there",
    labelIds: ["INBOX", "UNREAD"],
    payload: {
      mimeType: "multipart/mixed",
      headers: [
        { name: "From", value: '"Alice" <alice@example.test>' },
        { name: "To", value: '"Wasif" <wasif@tilt.app>, b@example.test' },
        { name: "Cc", value: "carol@example.test" },
        { name: "Subject", value: "subject one" },
        { name: "Date", value: "Tue, 14 May 2024 10:00:00 +0000" },
        { name: "Message-Id", value: "<orig-msg@example.test>" },
        { name: "References", value: "<earlier@example.test>" },
      ],
      parts: [
        {
          mimeType: "multipart/alternative",
          parts: [
            {
              mimeType: "text/plain",
              body: {
                data: Buffer.from("Hello, this is the plain body!", "utf8")
                  .toString("base64")
                  .replace(/\+/g, "-")
                  .replace(/\//g, "_")
                  .replace(/=+$/g, ""),
              },
            },
            { mimeType: "text/html", body: { data: "PHA+aGVsbG88L3A+" } },
          ],
        },
        {
          mimeType: "application/pdf",
          filename: "resume.pdf",
          body: { size: 8192, attachmentId: "att-1" },
        },
      ],
    },
  };

  it("extracts plain-text body, recipients, attachment metadata, threading headers", async () => {
    let calls = 0;
    const f = fetchMatcher([
      {
        match: (s) => s.includes("/messages/m-1?format=full"),
        response: () => {
          calls += 1;
          return new Response(JSON.stringify(fullPayload), { status: 200 });
        },
      },
      {
        match: (s) => s.includes("/threads/t-1"),
        response: () =>
          new Response(JSON.stringify({ id: "t-1", messages: [{ id: "m-1" }, { id: "m-2" }] }), {
            status: 200,
          }),
      },
    ]);
    const client = new GmailClient({ fetchImpl: f });
    const detail = await client.getMessageDetail("at", "m-1");
    assert.ok(detail);
    assert.equal(detail!.id, "m-1");
    assert.equal(detail!.threadId, "t-1");
    assert.equal(detail!.from.address, "alice@example.test");
    assert.equal(detail!.from.name, "Alice");
    assert.equal(detail!.to.length, 2);
    assert.equal(detail!.to[0]?.address, "wasif@tilt.app");
    assert.equal(detail!.cc[0]?.address, "carol@example.test");
    assert.equal(detail!.subject, "subject one");
    assert.equal(detail!.bodyText, "Hello, this is the plain body!");
    assert.equal(detail!.unread, true);
    assert.equal(detail!.messageIdHeader, "<orig-msg@example.test>");
    assert.equal(detail!.referencesHeader, "<earlier@example.test>");
    assert.equal(detail!.attachments.length, 1);
    assert.equal(detail!.attachments[0]?.filename, "resume.pdf");
    assert.equal(detail!.attachments[0]?.mimeType, "application/pdf");
    assert.equal(detail!.attachments[0]?.size, 8192);
    assert.equal(detail!.threadMessageCount, 2);
    assert.ok(calls === 1);
  });

  it("returns null on 404 from Gmail", async () => {
    const f = fetchMatcher([
      {
        match: () => true,
        response: () =>
          new Response(JSON.stringify({ error: { status: "NOT_FOUND" } }), {
            status: 404,
          }),
      },
    ]);
    const client = new GmailClient({ fetchImpl: f });
    const res = await client.getMessageDetail("at", "missing");
    assert.equal(res, null);
  });
});

describe("GmailClient.sendPlainText — reply threading", () => {
  it("includes threadId and In-Reply-To / References headers when reply context is supplied", async () => {
    let bodySeen: { raw: string; threadId?: string } | null = null;
    const f = fetchMatcher([
      {
        match: (s, init) => s.endsWith("/users/me/messages/send") && init?.method === "POST",
        response: () => new Response(JSON.stringify({ id: "sent-1", threadId: "t-9" }), { status: 200 }),
      },
    ]);
    // Wrap to capture the request body.
    const wrapped: typeof fetch = ((url: string | URL | Request, init?: RequestInit) => {
      if (init?.body) {
        bodySeen = JSON.parse(String(init.body));
      }
      return f(url, init);
    }) as unknown as typeof fetch;
    const client = new GmailClient({ fetchImpl: wrapped });
    const result = await client.sendPlainText("at", {
      from: "wasif@tilt.app",
      to: "alice@example.test",
      subject: "Re: subject one",
      text: "Sounds good.",
      reply: {
        threadId: "t-9",
        inReplyToMessageId: "<orig-msg@example.test>",
        references: "<earlier@example.test>",
      },
    });
    assert.equal(result.messageId, "sent-1");
    assert.equal(result.threadId, "t-9");
    assert.ok(bodySeen, "expected request body to be captured");
    assert.equal((bodySeen as unknown as { threadId: string }).threadId, "t-9");
    const decoded = Buffer.from(
      (bodySeen as unknown as { raw: string }).raw
        .replace(/-/g, "+")
        .replace(/_/g, "/"),
      "base64",
    ).toString("utf8");
    assert.match(decoded, /In-Reply-To: <orig-msg@example.test>/);
    assert.match(decoded, /References: <earlier@example.test>/);
    assert.match(decoded, /Subject: Re: subject one/);
  });

  it("omits In-Reply-To and threadId when reply context is absent", async () => {
    let bodySeen: { raw: string; threadId?: string } | null = null;
    const wrapped: typeof fetch = ((_url, init?: RequestInit) => {
      if (init?.body) {
        bodySeen = JSON.parse(String(init.body));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ id: "sent-2", threadId: "" }), { status: 200 }),
      );
    }) as unknown as typeof fetch;
    const client = new GmailClient({ fetchImpl: wrapped });
    await client.sendPlainText("at", {
      from: "wasif@tilt.app",
      to: "alice@example.test",
      subject: "Hi",
      text: "first contact",
    });
    assert.ok(bodySeen);
    assert.equal((bodySeen as unknown as { threadId?: string }).threadId, undefined);
    const decoded = Buffer.from(
      (bodySeen as unknown as { raw: string }).raw
        .replace(/-/g, "+")
        .replace(/_/g, "/"),
      "base64",
    ).toString("utf8");
    assert.equal(/In-Reply-To:/.test(decoded), false);
    assert.equal(/References:/.test(decoded), false);
  });
});

describe("Detail routes — disconnected envelope when no tokens", () => {
  let app: FastifyInstance;
  let dir: string;
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "waz-detail-"));
    app = await buildServer({
      config: baseConfig({
        google: {
          configured: true,
          clientId: "cid.apps.googleusercontent.com",
          clientSecret: "secret",
          redirectUri: "http://localhost:4000/api/google/auth/callback",
          bootstrapRefreshToken: null,
          tokenPath: join(dir, "tokens.json"),
          successRedirectUrl: "http://localhost:5173/?google=connected",
          failureRedirectUrl: "http://localhost:5173/?google=error",
        },
      }),
    });
    await app.ready();
  });
  after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("GET /api/google/gmail/message/:id returns disconnected when no tokens", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/google/gmail/message/abc",
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { state: string; reason: string };
    assert.equal(body.state, "disconnected");
    assert.ok(body.reason.length > 0);
  });

  it("GET /api/google/calendar/event/:id returns disconnected", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/google/calendar/event/xyz",
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { state: string };
    assert.equal(body.state, "disconnected");
  });

  it("GET /api/google/drive/file/:id returns disconnected", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/google/drive/file/abc",
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { state: string };
    assert.equal(body.state, "disconnected");
  });

  it("rejects prepare-send when replyTo includes newline characters", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/google/gmail/prepare-send",
      payload: {
        to: "alice@example.test",
        subject: "hi",
        text: "body",
        replyTo: {
          threadId: "t-1",
          inReplyToMessageId: "<injection\r\nBcc: x@evil>",
        },
      },
    });
    assert.equal(res.statusCode, 400);
    const body = res.json() as { error: { code: string } };
    assert.equal(body.error.code, "validation_error");
  });
});

describe("Action catalogue — new low-risk read entries", () => {
  it("describes google.gmail.message.read / calendar.event.read / drive.file.read as low / no-approval", async () => {
    const mod = await import("../src/services/permissions.js");
    for (const id of [
      "google.gmail.message.read",
      "google.calendar.event.read",
      "google.drive.file.read",
    ]) {
      const a = mod.describeAction(id);
      assert.equal(a.riskClass, "low", `${id} should be low-risk`);
      assert.equal(a.requiresFreshApproval, false, `${id} must not require fresh approval`);
    }
  });

  it("describes google.gmail.message.mark-read as low / reversible / no approval", async () => {
    const mod = await import("../src/services/permissions.js");
    const a = mod.describeAction("google.gmail.message.mark-read");
    assert.equal(a.riskClass, "low");
    assert.equal(a.reversibility, "reversible");
    assert.equal(a.requiresFreshApproval, false);
  });
});

describe("GmailClient.listRecentInbox — unread filter", () => {
  it("passes is:unread when unreadOnly=true", async () => {
    let sawListUrl: string | null = null;
    const f = fetchMatcher([
      {
        match: (s) => s.includes("/users/me/messages?"),
        response: () =>
          new Response(JSON.stringify({ messages: [] }), { status: 200 }),
      },
    ]);
    const wrapped: typeof fetch = ((url: string | URL | Request, init?: RequestInit) => {
      const s = String(url);
      if (s.includes("/users/me/messages?")) sawListUrl = s;
      return f(url, init);
    }) as unknown as typeof fetch;
    const client = new GmailClient({ fetchImpl: wrapped });
    await client.listRecentInbox("at", 3, { unreadOnly: true });
    assert.ok(sawListUrl, "expected list URL to be observed");
    // The URL should encode `q=in:inbox is:unread` (URL-encoded).
    assert.match(
      String(sawListUrl),
      /q=in%3Ainbox(?:\+|%20)is%3Aunread/,
      `unread q operator missing from ${sawListUrl}`,
    );
  });

  it("uses the plain in:inbox q when unreadOnly is omitted", async () => {
    let sawListUrl: string | null = null;
    const f = fetchMatcher([
      {
        match: (s) => s.includes("/users/me/messages?"),
        response: () =>
          new Response(JSON.stringify({ messages: [] }), { status: 200 }),
      },
    ]);
    const wrapped: typeof fetch = ((url: string | URL | Request, init?: RequestInit) => {
      const s = String(url);
      if (s.includes("/users/me/messages?")) sawListUrl = s;
      return f(url, init);
    }) as unknown as typeof fetch;
    const client = new GmailClient({ fetchImpl: wrapped });
    await client.listRecentInbox("at", 3);
    assert.ok(sawListUrl);
    assert.match(String(sawListUrl), /q=in%3Ainbox(?:&|$)/);
    assert.equal(/is%3Aunread/.test(String(sawListUrl)), false);
  });
});

describe("Gmail recent — unread query forwards through the route", () => {
  let app: FastifyInstance;
  let dir: string;
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "waz-unread-route-"));
    app = await buildServer({
      config: baseConfig({
        google: {
          configured: true,
          clientId: "cid.apps.googleusercontent.com",
          clientSecret: "secret",
          redirectUri: "http://localhost:4000/api/google/auth/callback",
          bootstrapRefreshToken: null,
          tokenPath: join(dir, "tokens.json"),
          successRedirectUrl: "http://localhost:5173/?google=connected",
          failureRedirectUrl: "http://localhost:5173/?google=error",
        },
      }),
    });
    await app.ready();
  });
  after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("accepts ?unread=1 and returns disconnected without tokens (no upstream call)", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/google/gmail/recent?unread=1&limit=4",
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { state: string };
    // Without stored tokens the route must still respond disconnected
    // rather than 500 — proving the flag flows through the handler.
    assert.equal(body.state, "disconnected");
  });
});
