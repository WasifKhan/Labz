import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import type {
  AuditEntry,
  GmailMarkReadResponse,
} from "@waz/contracts";

import { buildServer } from "../src/server.js";
import type { AppConfig } from "../src/config.js";

/**
 * Direct mark-as-read endpoint — POST /api/google/gmail/message/:id/mark-read.
 *
 * Contract: low-risk + reversible (action class
 * google.gmail.message.mark-read). Inherits the gmail.modify scope
 * already granted for the inbox surface; no approval gate.
 *
 * The endpoint posts to Gmail's users.messages.modify with
 * removeLabelIds=["UNREAD"], records an audit entry, and surfaces a
 * structured response the rail / detail UIs use to update.
 */

function freshTokenDir(): string {
  return mkdtempSync(join(tmpdir(), "waz-mark-read-ep-"));
}

function baseConfig(tokenPath: string): AppConfig {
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
      tokenPath,
      successRedirectUrl: "http://localhost:5173/?google=connected",
      failureRedirectUrl: "http://localhost:5173/?google=error",
    },
    audit: { bufferSize: 500 },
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
  };
}

function seedConnectedTokens(): { dir: string; tokenPath: string } {
  const dir = freshTokenDir();
  const tokenPath = join(dir, "tokens.json");
  writeFileSync(
    tokenPath,
    JSON.stringify({
      accessToken: "fake-access-token",
      refreshToken: "fake-refresh-token",
      accessTokenExpiresAt: Date.now() + 60 * 60 * 1000,
      scope:
        "openid email profile " +
        "https://www.googleapis.com/auth/gmail.modify",
      tokenType: "Bearer",
      savedAt: Date.now(),
      bootstrappedFromEnv: false,
    }),
    { mode: 0o600 },
  );
  return { dir, tokenPath };
}

interface RecordedCall {
  url: string;
  method: string;
  body: unknown;
}

function installFetchRecorder(opts: {
  modifyResultLabels?: string[];
  modifyStatus?: number;
}): { calls: RecordedCall[]; restore: () => void } {
  const original = globalThis.fetch;
  const calls: RecordedCall[] = [];
  const resultLabels = opts.modifyResultLabels ?? ["INBOX"];
  const modifyStatus = opts.modifyStatus ?? 200;
  const stub = ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = null;
    if (init?.body && typeof init.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    calls.push({ url, method, body });
    if (/users\/me\/messages\/.+\/modify/.test(url) && method === "POST") {
      if (modifyStatus >= 200 && modifyStatus < 300) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ id: "msg-direct-1", labelIds: resultLabels }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({ error: { status: "INTERNAL" } }),
          { status: modifyStatus, headers: { "content-type": "application/json" } },
        ),
      );
    }
    return Promise.resolve(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  }) as unknown as typeof fetch;
  globalThis.fetch = stub;
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

async function readAudit(app: FastifyInstance): Promise<AuditEntry[]> {
  const res = await app.inject({ method: "GET", url: "/api/audit?limit=500" });
  assert.equal(res.statusCode, 200);
  const body = res.json() as { entries: AuditEntry[] };
  return body.entries;
}

describe("POST /api/google/gmail/message/:id/mark-read — happy path", () => {
  let app: FastifyInstance;
  let dir: string;
  let recorder: { calls: RecordedCall[]; restore: () => void };
  before(async () => {
    recorder = installFetchRecorder({ modifyResultLabels: ["INBOX"] });
    const seeded = seedConnectedTokens();
    dir = seeded.dir;
    app = await buildServer({ config: baseConfig(seeded.tokenPath) });
    await app.ready();
  });
  after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    recorder.restore();
  });

  it("calls Gmail modify with removeLabelIds=['UNREAD'] and reports state=connected", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/google/gmail/message/msg-direct-1/mark-read",
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as GmailMarkReadResponse;
    assert.equal(body.state, "connected");
    assert.equal(body.messageId, "msg-direct-1");
    assert.equal(body.stillUnread, false);
    assert.match(body.reason, /Marked as read/);
    assert.ok(body.auditId);
    // Confirm wire shape — exactly one modify call with the right body.
    const modify = recorder.calls.find(
      (c) => /users\/me\/messages\/msg-direct-1\/modify/.test(c.url) && c.method === "POST",
    );
    assert.ok(modify, "expected a POST to users/me/messages/msg-direct-1/modify");
    const b = modify!.body as { removeLabelIds?: string[]; addLabelIds?: string[] };
    assert.deepEqual(b.removeLabelIds, ["UNREAD"]);
    assert.deepEqual(b.addLabelIds, []);
    const audit = await readAudit(app);
    const entry = audit
      .reverse()
      .find((e) => e.actionClass === "google.gmail.message.mark-read");
    assert.ok(entry, "expected an audit entry for mark-read");
    assert.equal(entry!.outcome, "success");
    assert.equal(entry!.riskClass, "low");
    assert.equal(
      (entry!.detail as { messageId?: string }).messageId,
      "msg-direct-1",
    );
  });
});

describe("POST /api/google/gmail/message/:id/mark-read — UNREAD persisted (partial)", () => {
  let app: FastifyInstance;
  let dir: string;
  let recorder: { calls: RecordedCall[]; restore: () => void };
  before(async () => {
    // Gmail accepts the modify but returns labelIds still containing UNREAD.
    recorder = installFetchRecorder({
      modifyResultLabels: ["INBOX", "UNREAD"],
    });
    const seeded = seedConnectedTokens();
    dir = seeded.dir;
    app = await buildServer({ config: baseConfig(seeded.tokenPath) });
    await app.ready();
  });
  after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    recorder.restore();
  });

  it("flags stillUnread=true so the UI can roll back its optimistic update", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/google/gmail/message/msg-direct-2/mark-read",
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as GmailMarkReadResponse;
    assert.equal(body.state, "connected");
    assert.equal(body.stillUnread, true);
    assert.match(body.reason, /UNREAD persisted/i);
    const audit = await readAudit(app);
    const entry = audit
      .reverse()
      .find((e) => e.actionClass === "google.gmail.message.mark-read");
    assert.ok(entry);
    assert.equal(entry!.outcome, "partial");
  });
});

describe("POST /api/google/gmail/message/:id/mark-read — not connected", () => {
  let app: FastifyInstance;
  let dir: string;
  let recorder: { calls: RecordedCall[]; restore: () => void };
  before(async () => {
    // No token file → /mark-read reports disconnected.
    recorder = installFetchRecorder({});
    dir = freshTokenDir();
    app = await buildServer({
      config: baseConfig(join(dir, "tokens-missing.json")),
    });
    await app.ready();
  });
  after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    recorder.restore();
  });

  it("returns state=disconnected and never reaches the Gmail wire", async () => {
    const before = recorder.calls.length;
    const res = await app.inject({
      method: "POST",
      url: "/api/google/gmail/message/anything/mark-read",
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as GmailMarkReadResponse;
    assert.equal(body.state, "disconnected");
    const newCalls = recorder.calls.slice(before);
    const anyModify = newCalls.find((c) => /\/modify/.test(c.url));
    assert.equal(anyModify, undefined, "must not call Gmail when disconnected");
  });
});
