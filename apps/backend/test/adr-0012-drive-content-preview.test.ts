import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";

import { buildServer } from "../src/server.js";
import type { AppConfig } from "../src/config.js";
import {
  DriveClient,
  isContentStreamSupported,
  pickContentExportMimeType,
} from "../src/providers/google/surfaces.js";
import { describeAction } from "../src/services/permissions.js";

/**
 * Tests for ADR-0012 (Drive content preview — images + PDF).
 *
 * Discipline for this suite:
 *   - No live Google API call. The `DriveClient` is fed a mocked
 *     `fetch` for the direct-client checks.
 *   - Route-level checks run through `buildServer` with the Google
 *     OAuth client unconfigured, so we exercise the disconnected /
 *     unsupported / too-large envelopes without touching the network.
 */

function baseConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const dir = mkdtempSync(join(tmpdir(), "waz-adr0012-"));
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
      firstName: "Wasif",
      lastName: "Tester",
      email: "wasif@tilt.app",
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

describe("Action catalogue — ADR-0012 entry", () => {
  it("registers google.drive.file.content.stream as low / no-approval", () => {
    const a = describeAction("google.drive.file.content.stream");
    assert.equal(a.riskClass, "low");
    assert.equal(a.requiresFreshApproval, false);
  });
});

describe("Drive content MIME helpers", () => {
  it("isContentStreamSupported accepts the inline-safe image / PDF / Google-app set", () => {
    assert.equal(isContentStreamSupported("application/pdf"), true);
    assert.equal(isContentStreamSupported("image/png"), true);
    assert.equal(isContentStreamSupported("image/jpeg"), true);
    assert.equal(isContentStreamSupported("image/gif"), true);
    assert.equal(isContentStreamSupported("image/webp"), true);
    assert.equal(
      isContentStreamSupported("application/vnd.google-apps.document"),
      true,
    );
    assert.equal(
      isContentStreamSupported("application/vnd.google-apps.spreadsheet"),
      true,
    );
    assert.equal(
      isContentStreamSupported("application/vnd.google-apps.presentation"),
      true,
    );
  });

  it("isContentStreamSupported refuses XSS-prone and unknown types", () => {
    // SVG can carry JS — must NOT be in the inline allow-list.
    assert.equal(isContentStreamSupported("image/svg+xml"), false);
    // HTML must never be served inline as text/html.
    assert.equal(isContentStreamSupported("text/html"), false);
    // Audio / video are not in scope for ADR-0012.
    assert.equal(isContentStreamSupported("audio/mp3"), false);
    assert.equal(isContentStreamSupported("video/mp4"), false);
    // Empty / unknown.
    assert.equal(isContentStreamSupported(""), false);
    assert.equal(isContentStreamSupported("application/x-thing"), false);
  });

  it("pickContentExportMimeType returns application/pdf for Google-app types only", () => {
    assert.equal(
      pickContentExportMimeType("application/vnd.google-apps.document"),
      "application/pdf",
    );
    assert.equal(
      pickContentExportMimeType("application/vnd.google-apps.spreadsheet"),
      "application/pdf",
    );
    assert.equal(
      pickContentExportMimeType("application/vnd.google-apps.presentation"),
      "application/pdf",
    );
    assert.equal(
      pickContentExportMimeType("application/vnd.google-apps.drawing"),
      "application/pdf",
    );
    assert.equal(pickContentExportMimeType("application/pdf"), null);
    assert.equal(pickContentExportMimeType("image/png"), null);
    assert.equal(pickContentExportMimeType("text/plain"), null);
  });
});

describe("DriveClient.fetchContentBytes — mocked fetch", () => {
  function mockFetch(impl: (url: string, init?: RequestInit) => Response) {
    return ((url: string | URL | Request, init?: RequestInit) =>
      Promise.resolve(impl(String(url), init))) as unknown as typeof fetch;
  }

  it("uses ?alt=media for non-Google MIMEs and returns the bytes", async () => {
    const seen: string[] = [];
    const f = mockFetch((url) => {
      seen.push(url);
      return new Response(Buffer.from("png-bytes"), {
        status: 200,
        headers: { "content-type": "image/png", "content-length": "9" },
      });
    });
    const client = new DriveClient({ fetchImpl: f });
    const res = await client.fetchContentBytes("at", "f-1", {
      mimeType: "image/png",
      maxBytes: 1024,
    });
    assert.ok(res);
    assert.equal(res!.byteSize, 9);
    assert.equal(res!.via, "alt-media");
    assert.equal(res!.servedMimeType, "image/png");
    assert.ok(seen[0]?.endsWith("/files/f-1?alt=media"));
  });

  it("uses /export?mimeType=application/pdf for Google Docs", async () => {
    const seen: string[] = [];
    const f = mockFetch((url) => {
      seen.push(url);
      return new Response(Buffer.from("%PDF-1.7\n…"), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      });
    });
    const client = new DriveClient({ fetchImpl: f });
    const res = await client.fetchContentBytes("at", "doc-1", {
      mimeType: "application/vnd.google-apps.document",
      maxBytes: 1024,
    });
    assert.ok(res);
    assert.equal(res!.via, "export-pdf");
    assert.equal(res!.servedMimeType, "application/pdf");
    assert.ok(seen[0]?.includes("/export?mimeType=application%2Fpdf"));
  });

  it("refuses up-front when upstream Content-Length exceeds the cap", async () => {
    const f = mockFetch(
      () =>
        new Response("never read", {
          status: 200,
          headers: { "content-length": String(50 * 1024 * 1024) },
        }),
    );
    const client = new DriveClient({ fetchImpl: f });
    await assert.rejects(
      () =>
        client.fetchContentBytes("at", "big", {
          mimeType: "image/png",
          maxBytes: 1024,
        }),
      /preview cap|content_too_large/i,
    );
  });

  it("refuses after-the-fact when the body itself exceeds the cap", async () => {
    // No Content-Length advertised; body is still over-cap.
    const big = Buffer.alloc(2048, 0x41);
    const f = mockFetch(
      () => new Response(big, { status: 200, headers: {} }),
    );
    const client = new DriveClient({ fetchImpl: f });
    await assert.rejects(
      () =>
        client.fetchContentBytes("at", "mid", {
          mimeType: "image/png",
          maxBytes: 1024,
        }),
      /preview cap|content_too_large/i,
    );
  });

  it("returns null on a 404 from Drive", async () => {
    const f = mockFetch(
      () =>
        new Response(JSON.stringify({ error: { status: "NOT_FOUND" } }), {
          status: 404,
        }),
    );
    const client = new DriveClient({ fetchImpl: f });
    const res = await client.fetchContentBytes("at", "missing", {
      mimeType: "image/png",
      maxBytes: 1024,
    });
    assert.equal(res, null);
  });
});

describe("Drive content route — disconnected / shape envelopes", () => {
  let app: FastifyInstance;
  let dir: string;
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "waz-content-"));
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

  it("returns 503 service_unavailable when no tokens are stored", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/google/drive/file/abc/content",
    });
    assert.equal(res.statusCode, 503);
    const body = res.json() as { error: { code: string } };
    assert.equal(body.error.code, "service_unavailable");
  });

  it("accepts the disposition query parameter without throwing", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/google/drive/file/abc/content?disposition=download",
    });
    // Still 503 (no tokens), but the route accepted the query string.
    assert.equal(res.statusCode, 503);
  });
});
