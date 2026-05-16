import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";

import { buildServer } from "../src/server.js";
import type { AppConfig } from "../src/config.js";
import { GmailDraftSuggestService } from "../src/services/gmail-draft.js";
import {
  isTextLikeMimeType,
  pickExportMimeType,
} from "../src/providers/google/surfaces.js";
import {
  buildDraftSystemPrompt,
  DRAFT_SUGGEST_SYSTEM_PROMPT_ID,
} from "../src/services/gmail-draft.system-prompt.js";
import { describeAction } from "../src/services/permissions.js";

/**
 * Tests for ADR-0011 (LLM-powered Gmail draft suggestions) and the
 * Drive preview surface that landed alongside it.
 *
 * Hard rule for this suite: no live LLM call. The `LlmProvider` is
 * always mocked. The Gmail surface client is also mocked so we never
 * touch Google.
 */

function baseConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const dir = mkdtempSync(join(tmpdir(), "waz-adr0011-"));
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

describe("Action catalogue — ADR-0011 entries", () => {
  it("registers google.gmail.draft.suggest as low / no-approval", () => {
    const a = describeAction("google.gmail.draft.suggest");
    assert.equal(a.riskClass, "low");
    assert.equal(a.requiresFreshApproval, false);
  });

  it("registers google.drive.file.preview as low / no-approval", () => {
    const a = describeAction("google.drive.file.preview");
    assert.equal(a.riskClass, "low");
    assert.equal(a.requiresFreshApproval, false);
  });
});

describe("Draft system prompt (gmail-draft.system-prompt)", () => {
  it("addresses the user by display name and includes the original body", () => {
    const prompt = buildDraftSystemPrompt({
      displayName: "Wasif",
      primaryEmail: "wasif@tilt.app",
      senderName: "Alice",
      senderAddress: "alice@example.test",
      subject: "Lunch?",
      originalBody: "Want to grab lunch on Friday?",
      userHint: "",
    });
    assert.match(prompt, /You are Waz — AI Wasif/);
    assert.match(prompt, /real Wasif will review before sending/);
    assert.match(prompt, /Subject: Lunch\?/);
    assert.match(prompt, /lunch on Friday/);
    assert.match(prompt, /placeholder/i);
    assert.match(prompt, /plain text/i);
  });

  it("includes the user hint when provided", () => {
    const prompt = buildDraftSystemPrompt({
      displayName: "Wasif",
      primaryEmail: null,
      senderName: "Bob",
      senderAddress: "bob@x.test",
      subject: "Q3 plan",
      originalBody: "Thoughts on the plan?",
      userHint: "Push back on the timeline",
    });
    assert.match(prompt, /Push back on the timeline/);
  });

  it("exposes a stable prompt id", () => {
    assert.equal(typeof DRAFT_SUGGEST_SYSTEM_PROMPT_ID, "string");
    assert.ok(DRAFT_SUGGEST_SYSTEM_PROMPT_ID.length > 0);
  });
});

describe("Drive preview MIME helpers", () => {
  it("isTextLikeMimeType accepts text/* and JSON/YAML/CSV", () => {
    assert.equal(isTextLikeMimeType("text/plain"), true);
    assert.equal(isTextLikeMimeType("text/markdown"), true);
    assert.equal(isTextLikeMimeType("text/x-python"), true);
    assert.equal(isTextLikeMimeType("application/json"), true);
    assert.equal(isTextLikeMimeType("application/x-yaml"), true);
    assert.equal(isTextLikeMimeType("application/x-ndjson"), true);
  });

  it("isTextLikeMimeType rejects binary / Google MIME types", () => {
    assert.equal(isTextLikeMimeType("application/pdf"), false);
    assert.equal(isTextLikeMimeType("image/png"), false);
    assert.equal(isTextLikeMimeType("application/vnd.google-apps.document"), false);
    assert.equal(isTextLikeMimeType(""), false);
  });

  it("pickExportMimeType maps Google MIME types to plain text / csv", () => {
    assert.equal(
      pickExportMimeType("application/vnd.google-apps.document"),
      "text/plain",
    );
    assert.equal(
      pickExportMimeType("application/vnd.google-apps.spreadsheet"),
      "text/csv",
    );
    assert.equal(
      pickExportMimeType("application/vnd.google-apps.presentation"),
      "text/plain",
    );
    assert.equal(pickExportMimeType("text/plain"), null);
    assert.equal(pickExportMimeType("application/pdf"), null);
  });
});

describe("Draft-suggest route — disconnected / unconfigured paths", () => {
  let app: FastifyInstance;
  let dir: string;
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "waz-suggest-"));
    app = await buildServer({
      config: baseConfig({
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
      }),
    });
    await app.ready();
  });
  after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("returns 503 when Google is not configured", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/google/gmail/draft-suggest",
      payload: { messageId: "m-1" },
    });
    assert.equal(res.statusCode, 503);
    const body = res.json() as { error: { code: string; message: string } };
    assert.equal(body.error.code, "service_unavailable");
    assert.match(body.error.message, /Google OAuth/i);
  });

  it("returns 400 when messageId is missing", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/google/gmail/draft-suggest",
      payload: {},
    });
    assert.equal(res.statusCode, 400);
  });
});

describe("Drive preview route — disconnected envelope", () => {
  let app: FastifyInstance;
  let dir: string;
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "waz-preview-"));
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

  it("returns disconnected when no tokens are stored", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/google/drive/file/abc123/preview",
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { state: string };
    assert.equal(body.state, "disconnected");
  });
});

// ---------- Unit-tier: service with mocked deps -----------------------

import { InMemoryAuditLog } from "../src/services/audit.js";
import { PersonalContextService } from "../src/services/personal-context.js";
import { GoogleService } from "../src/services/google.js";
import { InMemoryApprovalsService } from "../src/services/approvals.js";
import {
  GoogleOAuthClient,
  InMemoryTokenStore,
  GmailClient,
} from "../src/providers/google/index.js";
import type { LlmProvider } from "../src/providers/openai.js";

async function fakeOAuthClient(
  accessToken: string,
  scope: string,
): Promise<GoogleOAuthClient> {
  const store = new InMemoryTokenStore();
  await store.save({
    accessToken,
    refreshToken: "rt",
    // Live well past the 60s refresh leeway so getAccessToken returns
    // the stored token instead of triggering a refresh.
    accessTokenExpiresAt: Date.now() + 60 * 60 * 1000,
    scope,
    tokenType: "Bearer",
    savedAt: Date.now(),
    bootstrappedFromEnv: false,
  });
  return new GoogleOAuthClient(
    {
      clientId: "cid",
      clientSecret: "csec",
      redirectUri: "https://example.test/cb",
    },
    store,
    (((_url: string | URL | Request) =>
      Promise.resolve(new Response("{}", { status: 200 }))) as unknown) as typeof fetch,
  );
}

function fakeGmailClient(messageDetailFn: typeof fetch): GmailClient {
  return new GmailClient({ fetchImpl: messageDetailFn });
}

class MockLlmProvider implements LlmProvider {
  readonly id = "mock-llm";
  configured: boolean;
  lastCall: { systemPrompt: string; userPrompt: string } | null = null;
  fixedResponse: string;
  shouldThrow: Error | null;
  constructor(opts: { configured: boolean; response: string; throws?: Error | null } = { configured: true, response: "" }) {
    this.configured = opts.configured;
    this.fixedResponse = opts.response;
    this.shouldThrow = opts.throws ?? null;
  }
  isConfigured(): boolean {
    return this.configured;
  }
  async complete(input: { systemPrompt: string; userPrompt: string; model: string; maxOutputTokens: number; timeoutMs: number }) {
    this.lastCall = {
      systemPrompt: input.systemPrompt,
      userPrompt: input.userPrompt,
    };
    if (this.shouldThrow) throw this.shouldThrow;
    return {
      content: this.fixedResponse,
      model: input.model,
      usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
    };
  }
}

describe("GmailDraftSuggestService — service-tier", () => {
  function gmailMessageFetch(): typeof fetch {
    // Always returns a small, valid `format=full` payload plus a
    // single-message thread response.
    return ((url: string | URL | Request) => {
      const s = String(url);
      if (s.includes("/threads/")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ id: "t-1", messages: [{ id: "m-1" }] }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: "m-1",
            threadId: "t-1",
            internalDate: "1700000000000",
            snippet: "Want lunch?",
            labelIds: ["INBOX", "UNREAD"],
            payload: {
              mimeType: "text/plain",
              headers: [
                { name: "From", value: '"Alice" <alice@example.test>' },
                { name: "To", value: "wasif@tilt.app" },
                { name: "Subject", value: "Lunch?" },
                { name: "Date", value: "Tue, 14 May 2024 10:00:00 +0000" },
              ],
              body: {
                data: Buffer.from("Want to grab lunch on Friday?", "utf8")
                  .toString("base64")
                  .replace(/\+/g, "-")
                  .replace(/\//g, "_")
                  .replace(/=+$/g, ""),
              },
            },
          }),
          { status: 200 },
        ),
      );
    }) as unknown as typeof fetch;
  }

  async function build(provider: MockLlmProvider) {
    const config = baseConfig({
      google: {
        configured: true,
        clientId: "cid",
        clientSecret: "csec",
        redirectUri: "http://localhost:4000/api/google/auth/callback",
        bootstrapRefreshToken: null,
        tokenPath: join(mkdtempSync(join(tmpdir(), "waz-svc-")), "tokens.json"),
        successRedirectUrl: "http://localhost:5173/?google=connected",
        failureRedirectUrl: "http://localhost:5173/?google=error",
      },
    });
    const audit = new InMemoryAuditLog(50);
    const approvals = new InMemoryApprovalsService(60, audit);
    const oauth = await fakeOAuthClient(
      "at",
      "openid email https://www.googleapis.com/auth/gmail.modify",
    );
    const gmail = fakeGmailClient(gmailMessageFetch());
    const google = new GoogleService(config, audit, approvals, { oauth });
    const personalContext = new PersonalContextService(config, google);
    const svc = new GmailDraftSuggestService({
      config,
      provider,
      oauth,
      gmail,
      audit,
      personalContext,
    });
    return { svc, audit };
  }

  it("returns a generated body and records body length only in the audit entry", async () => {
    const provider = new MockLlmProvider({
      configured: true,
      response: "Sure — Friday works. [confirm time]\n\nThanks,\nWasif",
    });
    const { svc, audit } = await build(provider);
    const res = await svc.suggest({ messageId: "m-1" });
    assert.ok(res.body.length > 0);
    assert.match(res.body, /Friday works/);
    assert.equal(res.provider, "mock-llm");
    assert.ok(provider.lastCall);
    // System prompt must carry the original body.
    assert.match(provider.lastCall!.systemPrompt, /Want to grab lunch on Friday/);
    // Audit entry: NO body text, only lengths.
    const { entries } = audit.list({ limit: 50 });
    const success = entries.find(
      (e) =>
        e.actionClass === "google.gmail.draft.suggest" && e.outcome === "success",
    );
    assert.ok(success);
    assert.equal(success!.detail!.messageId, "m-1");
    assert.equal(typeof success!.detail!.originalBodyLength, "number");
    assert.equal(typeof success!.detail!.draftBodyLength, "number");
    assert.equal(
      Object.keys(success!.detail ?? {}).includes("originalBody"),
      false,
      "audit MUST NOT include the original body",
    );
    assert.equal(
      Object.keys(success!.detail ?? {}).includes("draftBody"),
      false,
      "audit MUST NOT include the generated body",
    );
  });

  it("propagates user hint into the system prompt without logging it", async () => {
    const provider = new MockLlmProvider({
      configured: true,
      response: "Pushing back on the timeline. [confirm date]",
    });
    const { svc, audit } = await build(provider);
    await svc.suggest({ messageId: "m-1", userHint: "Decline politely" });
    assert.match(provider.lastCall!.systemPrompt, /Decline politely/);
    const { entries } = audit.list({ limit: 50 });
    const success = entries.find(
      (e) =>
        e.actionClass === "google.gmail.draft.suggest" && e.outcome === "success",
    );
    // Hint length is recorded; hint body is NOT.
    assert.equal(typeof success!.detail!.userHintLength, "number");
    assert.ok((success!.detail!.userHintLength as number) > 0);
    assert.equal(
      Object.keys(success!.detail ?? {}).includes("userHint"),
      false,
      "audit MUST NOT include the user hint text",
    );
  });

  it("returns 503-equivalent when the LLM provider is unconfigured", async () => {
    const provider = new MockLlmProvider({ configured: false, response: "" });
    const { svc } = await build(provider);
    await assert.rejects(
      () => svc.suggest({ messageId: "m-1" }),
      /LLM provider not configured/,
    );
  });

  it("strips a header block the model might have prepended", async () => {
    const provider = new MockLlmProvider({
      configured: true,
      response:
        "Subject: Re: Lunch?\nTo: alice@example.test\n\nSure — Friday works.",
    });
    const { svc } = await build(provider);
    const res = await svc.suggest({ messageId: "m-1" });
    assert.equal(res.body.startsWith("Sure"), true, `got: ${JSON.stringify(res.body)}`);
    assert.equal(/^Subject:/m.test(res.body), false);
    assert.equal(/^To:/m.test(res.body), false);
  });

  it("audits a failure outcome and re-throws when the LLM call errors", async () => {
    const provider = new MockLlmProvider({
      configured: true,
      response: "",
      throws: new Error("upstream down"),
    });
    const { svc, audit } = await build(provider);
    await assert.rejects(() => svc.suggest({ messageId: "m-1" }));
    const { entries } = audit.list({ limit: 50 });
    const failure = entries.find(
      (e) =>
        e.actionClass === "google.gmail.draft.suggest" && e.outcome === "failure",
    );
    assert.ok(failure, "expected a failure audit entry");
    assert.equal(typeof failure!.detail!.errorMessage, "string");
  });

  it("enforces a per-process rate limit (10 / 60s)", async () => {
    const provider = new MockLlmProvider({ configured: true, response: "ok" });
    const { svc } = await build(provider);
    for (let i = 0; i < 10; i += 1) {
      await svc.suggest({ messageId: "m-1" });
    }
    await assert.rejects(
      () => svc.suggest({ messageId: "m-1" }),
      /Too many draft-suggest calls/,
    );
  });
});
