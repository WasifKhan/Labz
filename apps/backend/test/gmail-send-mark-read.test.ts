import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import type { AuditEntry } from "@waz/contracts";

import { buildServer } from "../src/server.js";
import type { AppConfig } from "../src/config.js";

/**
 * Mark-as-read side-effect after a confirmed Gmail send.
 *
 * Contract (root CLAUDE.md §12, ADR-0006,
 * services/google-mutations/gmail-send.ts):
 *   - When `replyTo.sourceMessageId` is supplied AND the send returns
 *     2xx upstream, the service removes the UNREAD label from the
 *     original message via `users.messages.modify`.
 *   - The mark-as-read step is best-effort. Its outcome is audited
 *     separately as `google.gmail.message.mark-read`. A failure here
 *     never reverses the send.
 *   - When `sourceMessageId` is absent, no modify call happens.
 *
 * These tests stub `globalThis.fetch` and record every URL+method so
 * we can prove the modify call only fires under the expected
 * conditions.
 */

function freshTokenDir(): string {
  return mkdtempSync(join(tmpdir(), "waz-mark-read-"));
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
}

function installFetchRecorder(opts: {
  modifyStatus?: number;
}): { calls: RecordedCall[]; restore: () => void } {
  const original = globalThis.fetch;
  const calls: RecordedCall[] = [];
  const modifyStatus = opts.modifyStatus ?? 200;
  const stub = ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });

    // Identity (sender email resolution).
    if (/openidconnect|userinfo|oauth2\/v\d/.test(url)) {
      return Promise.resolve(
        new Response(
          JSON.stringify({ email: "wasif@tilt.app", name: "Wasif", sub: "uid-1" }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    // Gmail send.
    if (/users\/me\/messages\/send/.test(url) && method === "POST") {
      return Promise.resolve(
        new Response(
          JSON.stringify({ id: "sent-1", threadId: "thr-1" }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    // Gmail modify labels — the mark-as-read call.
    if (/users\/me\/messages\/.+\/modify/.test(url) && method === "POST") {
      if (modifyStatus >= 200 && modifyStatus < 300) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ id: "orig-msg-1", labelIds: ["INBOX"] }),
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
    // Default fallback.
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

/**
 * Prepare → grant approval → send. Returns the executed send response
 * body and the recorded Google fetch calls.
 */
async function performReplySend(
  app: FastifyInstance,
  opts: { sourceMessageId?: string },
): Promise<{ sent: boolean; reason: string }> {
  const prepareBody: Record<string, unknown> = {
    to: "alice@example.test",
    subject: "Re: hello",
    text: "Sounds good. Thanks!",
    replyTo: {
      threadId: "thr-1",
      inReplyToMessageId: "<orig-msg@example.test>",
      ...(opts.sourceMessageId
        ? { sourceMessageId: opts.sourceMessageId }
        : {}),
    },
  };
  const prepareRes = await app.inject({
    method: "POST",
    url: "/api/google/gmail/prepare-send",
    payload: prepareBody,
  });
  assert.equal(prepareRes.statusCode, 200);
  const prepared = prepareRes.json() as {
    draft: { id: string; approvalId: string };
  };
  const grantRes = await app.inject({
    method: "POST",
    url: `/api/approvals/${prepared.draft.approvalId}/decision`,
    payload: { decision: "grant", reason: "test grant" },
  });
  assert.equal(grantRes.statusCode, 200);
  const sendRes = await app.inject({
    method: "POST",
    url: "/api/google/gmail/send",
    payload: {
      draftId: prepared.draft.id,
      approvalId: prepared.draft.approvalId,
    },
  });
  assert.equal(sendRes.statusCode, 200);
  const body = sendRes.json() as { sent: boolean; reason: string };
  return body;
}

describe("Gmail send — mark-as-read side effect", () => {
  let app: FastifyInstance;
  let dir: string;
  let recorder: { calls: RecordedCall[]; restore: () => void };
  before(async () => {
    recorder = installFetchRecorder({ modifyStatus: 200 });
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

  it("removes UNREAD from the original message after a successful reply send", async () => {
    const before = recorder.calls.length;
    const send = await performReplySend(app, { sourceMessageId: "orig-msg-1" });
    assert.equal(send.sent, true);
    assert.match(send.reason, /Sent to alice@example\.test/);
    const newCalls = recorder.calls.slice(before);
    const modify = newCalls.find(
      (c) => /users\/me\/messages\/orig-msg-1\/modify/.test(c.url) && c.method === "POST",
    );
    assert.ok(modify, "expected a POST to users/me/messages/orig-msg-1/modify");
    const audit = await readAudit(app);
    const markEntry = audit
      .reverse()
      .find((e) => e.actionClass === "google.gmail.message.mark-read");
    assert.ok(markEntry, "expected an audit entry for mark-read");
    assert.equal(markEntry!.outcome, "success");
    assert.equal(markEntry!.riskClass, "low");
    assert.equal(
      (markEntry!.detail as { messageId?: string }).messageId,
      "orig-msg-1",
    );
  });
});

describe("Gmail send — no mark-as-read without sourceMessageId", () => {
  let app: FastifyInstance;
  let dir: string;
  let recorder: { calls: RecordedCall[]; restore: () => void };
  before(async () => {
    recorder = installFetchRecorder({ modifyStatus: 200 });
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

  it("does not call modify when the reply context omits sourceMessageId", async () => {
    const before = recorder.calls.length;
    const send = await performReplySend(app, {});
    assert.equal(send.sent, true);
    const newCalls = recorder.calls.slice(before);
    const anyModify = newCalls.find(
      (c) => /\/modify/.test(c.url) && c.method === "POST",
    );
    assert.equal(
      anyModify,
      undefined,
      "expected no modify call when sourceMessageId is absent",
    );
    const audit = await readAudit(app);
    const markEntry = audit.find(
      (e) => e.actionClass === "google.gmail.message.mark-read",
    );
    assert.equal(
      markEntry,
      undefined,
      "expected no mark-read audit entry when sourceMessageId is absent",
    );
  });
});

describe("Gmail send — surfaces partial failure when mark-as-read fails", () => {
  let app: FastifyInstance;
  let dir: string;
  let recorder: { calls: RecordedCall[]; restore: () => void };
  before(async () => {
    recorder = installFetchRecorder({ modifyStatus: 500 });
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

  it("still reports sent=true but surfaces the mark-read failure in reason + audit", async () => {
    const send = await performReplySend(app, { sourceMessageId: "orig-msg-2" });
    assert.equal(send.sent, true);
    // Reason must call out the mark-read failure — silent partial
    // success is the bug we're guarding against.
    assert.match(send.reason, /Original could not be marked read/i);
    const audit = await readAudit(app);
    const markEntry = audit
      .reverse()
      .find((e) => e.actionClass === "google.gmail.message.mark-read");
    assert.ok(markEntry, "expected mark-read audit entry");
    assert.equal(markEntry!.outcome, "failure");
  });
});
