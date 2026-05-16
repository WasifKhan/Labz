import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { AuditEntry } from "@waz/contracts";

import { buildServer } from "../src/server.js";
import type { AppConfig } from "../src/config.js";

/**
 * ADR-0030 integration coverage: the attachment-bearing send + draft
 * create flows, plus the kill-switch rollback property.
 */

function freshTokenDir(): string {
  return mkdtempSync(join(tmpdir(), "waz-attach-"));
}

function baseConfig(tokenPath: string, attachmentsLive: boolean): AppConfig {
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
    } as AppConfig["llm"],
    google: {
      configured: true,
      clientId: "test-client.apps.googleusercontent.com",
      clientSecret: "test-secret",
      redirectUri: "http://localhost:4000/api/google/auth/callback",
      bootstrapRefreshToken: null,
      tokenPath,
      successRedirectUrl: "http://localhost:5173/?google=connected",
      failureRedirectUrl: "http://localhost:5173/?google=error",
      attachmentsLive,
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
    } as AppConfig["jobs"],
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
      firstName: "Wasif",
      lastName: "K",
      email: "wasif.test@example.invalid",
      phone: null,
      location: null,
      linkedinUrl: null,
      portfolioUrl: null,
      githubUrl: null,
      resumeNameHint: "resume",
    },
  } as AppConfig;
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
        "openid email profile https://www.googleapis.com/auth/gmail.modify",
      tokenType: "Bearer",
      savedAt: Date.now(),
      bootstrappedFromEnv: false,
    }),
    { mode: 0o600 },
  );
  return { dir, tokenPath };
}

interface RecordedSend {
  base64Body: string;
  threadId: string | null;
}

function installFetchStub(): {
  sends: RecordedSend[];
  drafts: RecordedSend[];
  restore: () => void;
} {
  const original = globalThis.fetch;
  const sends: RecordedSend[] = [];
  const drafts: RecordedSend[] = [];
  const stub = ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method ?? "GET").toUpperCase();
    if (/openidconnect|userinfo|oauth2\/v\d/.test(url)) {
      return Promise.resolve(
        new Response(
          JSON.stringify({ email: "wasif.test@example.invalid", name: "Wasif", sub: "uid-1" }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    if (/users\/me\/messages\/send/.test(url) && method === "POST") {
      const body = JSON.parse((init?.body as string) ?? "{}") as {
        raw?: string;
        threadId?: string;
      };
      sends.push({ base64Body: body.raw ?? "", threadId: body.threadId ?? null });
      return Promise.resolve(
        new Response(
          JSON.stringify({ id: "sent-1", threadId: "thr-1" }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    if (/users\/me\/drafts(\?|$)/.test(url) && method === "POST") {
      const body = JSON.parse((init?.body as string) ?? "{}") as {
        message?: { raw?: string };
      };
      drafts.push({ base64Body: body.message?.raw ?? "", threadId: null });
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: "draft-1",
            message: { id: "msg-1", threadId: "thr-1" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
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
    sends,
    drafts,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

function pdfBytes(len = 1024): Buffer {
  const head = Buffer.from("%PDF-1.4\n", "ascii");
  return Buffer.concat([head, Buffer.alloc(Math.max(0, len - head.length), 0x20)]);
}

async function readAudit(app: FastifyInstance): Promise<AuditEntry[]> {
  const res = await app.inject({ method: "GET", url: "/api/audit?limit=500" });
  return (res.json() as { entries: AuditEntry[] }).entries;
}

async function uploadAttachment(
  app: FastifyInstance,
  filename: string,
  contentType: string,
  bytes: Buffer,
): Promise<{ handleId: string; sha256: string }> {
  const boundary = "----WazUploadBoundary";
  const part =
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
    `Content-Type: ${contentType}\r\n\r\n`;
  const payload = Buffer.concat([
    Buffer.from(part, "utf8"),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"),
  ]);
  const res = await app.inject({
    method: "POST",
    url: "/api/google/gmail/attachment/upload",
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "content-length": String(payload.length),
    },
    payload,
  });
  assert.equal(res.statusCode, 200, `upload failed: ${res.body}`);
  return res.json() as { handleId: string; sha256: string };
}

describe("ADR-0030 — attachments live path", () => {
  let app: FastifyInstance;
  let dir: string;
  let stub: ReturnType<typeof installFetchStub>;

  before(async () => {
    stub = installFetchStub();
    const seeded = seedConnectedTokens();
    dir = seeded.dir;
    app = await buildServer({ config: baseConfig(seeded.tokenPath, true) });
    await app.ready();
  });
  after(async () => {
    await app.close();
    stub.restore();
    rmSync(dir, { recursive: true, force: true });
  });

  it("uploads, prepares, grants, and sends a multipart message", async () => {
    const bytes = pdfBytes(2048);
    const expectedSha = createHash("sha256").update(bytes).digest("hex");
    const handle = await uploadAttachment(app, "report.pdf", "application/pdf", bytes);
    assert.equal(handle.sha256, expectedSha);

    const prepareRes = await app.inject({
      method: "POST",
      url: "/api/google/gmail/prepare-send",
      payload: {
        to: "alice@example.test",
        subject: "Quarterly",
        text: "Attached.",
        attachments: [handle.handleId],
      },
    });
    assert.equal(prepareRes.statusCode, 200);
    const prepared = prepareRes.json() as {
      draft: {
        id: string;
        approvalId: string;
        attachments: Array<{ filename: string; sha256Prefix: string; size: number }>;
      };
    };
    assert.equal(prepared.draft.attachments.length, 1);
    assert.equal(prepared.draft.attachments[0]!.filename, "report.pdf");
    assert.equal(prepared.draft.attachments[0]!.sha256Prefix, expectedSha.slice(0, 12));

    const grantRes = await app.inject({
      method: "POST",
      url: `/api/approvals/${prepared.draft.approvalId}/decision`,
      payload: { decision: "grant", reason: "test" },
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
    const sent = sendRes.json() as { sent: boolean };
    assert.equal(sent.sent, true);
    assert.equal(stub.sends.length, 1);
    const decoded = Buffer.from(
      stub.sends[0]!.base64Body.replace(/-/g, "+").replace(/_/g, "/"),
      "base64",
    ).toString("utf8");
    assert.ok(decoded.includes("multipart/mixed"));
    assert.ok(decoded.includes("Content-Type: application/pdf"));

    const audits = await readAudit(app);
    const stageRow = audits.find((e) => e.actionClass === "google.gmail.attachment.stage" && e.outcome === "success");
    assert.ok(stageRow, "stage success audit row should exist");
    assert.equal(stageRow!.detail.handleId, handle.handleId);
    assert.equal(stageRow!.detail.sha256, expectedSha);

    const prepareRow = audits.find((e) => e.actionClass === "google.gmail.send.prepare");
    assert.ok(prepareRow);
    const prepareAttachments = prepareRow!.detail.attachments as Array<{ handleId: string }>;
    assert.equal(prepareAttachments[0]!.handleId, handle.handleId);

    const executeRow = audits.find((e) => e.actionClass === "google.gmail.send.execute" && e.outcome === "success");
    assert.ok(executeRow);
    const executeAttachments = executeRow!.detail.attachments as Array<{ handleId: string; sha256: string }>;
    assert.equal(executeAttachments[0]!.handleId, handle.handleId);
    assert.equal(executeAttachments[0]!.sha256, expectedSha);
  });

  it("refuses unknown MIME types from the upload route", async () => {
    const boundary = "----WazUploadBoundary2";
    const part =
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="evil.sh"\r\n` +
      `Content-Type: application/x-sh\r\n\r\n#!/bin/sh\necho hi`;
    const payload = Buffer.concat([
      Buffer.from(part, "utf8"),
      Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"),
    ]);
    const res = await app.inject({
      method: "POST",
      url: "/api/google/gmail/attachment/upload",
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        "content-length": String(payload.length),
      },
      payload,
    });
    assert.equal(res.statusCode, 403);
    const body = res.json() as { error: { details?: { code?: string } } };
    assert.equal(body.error.details?.code, "mime-blocked");
  });
});

describe("ADR-0030 — kill-switch off (default rollback property)", () => {
  let app: FastifyInstance;
  let dir: string;
  let stub: ReturnType<typeof installFetchStub>;

  before(async () => {
    stub = installFetchStub();
    const seeded = seedConnectedTokens();
    dir = seeded.dir;
    app = await buildServer({ config: baseConfig(seeded.tokenPath, false) });
    await app.ready();
  });
  after(async () => {
    await app.close();
    stub.restore();
    rmSync(dir, { recursive: true, force: true });
  });

  it("rejects upload with 403 attachments_not_authorized", async () => {
    const boundary = "----WazBoundaryDis";
    const payload = Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="x.pdf"\r\n` +
        `Content-Type: application/pdf\r\n\r\n%PDF-1.4\n\r\n--${boundary}--\r\n`,
      "utf8",
    );
    const res = await app.inject({
      method: "POST",
      url: "/api/google/gmail/attachment/upload",
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        "content-length": String(payload.length),
      },
      payload,
    });
    assert.equal(res.statusCode, 403);
  });

  it("rejects prepare-send carrying attachments with 403", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/google/gmail/prepare-send",
      payload: {
        to: "alice@example.test",
        subject: "x",
        text: "hi",
        attachments: ["gma-fake"],
      },
    });
    assert.equal(res.statusCode, 403);
  });

  it("preserves the pre-ADR-0030 no-attachment flow", async () => {
    const prepare = await app.inject({
      method: "POST",
      url: "/api/google/gmail/prepare-send",
      payload: { to: "alice@example.test", subject: "x", text: "hello" },
    });
    assert.equal(prepare.statusCode, 200);
    const prepared = prepare.json() as { draft: { id: string; approvalId: string; attachments: unknown[] } };
    assert.deepEqual(prepared.draft.attachments, []);
    const grant = await app.inject({
      method: "POST",
      url: `/api/approvals/${prepared.draft.approvalId}/decision`,
      payload: { decision: "grant", reason: "test" },
    });
    assert.equal(grant.statusCode, 200);
    const send = await app.inject({
      method: "POST",
      url: "/api/google/gmail/send",
      payload: { draftId: prepared.draft.id, approvalId: prepared.draft.approvalId },
    });
    assert.equal(send.statusCode, 200);
    const body = send.json() as { sent: boolean };
    assert.equal(body.sent, true);
  });
});
