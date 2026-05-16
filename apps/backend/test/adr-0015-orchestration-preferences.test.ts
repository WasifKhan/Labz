import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";

import { buildServer } from "../src/server.js";
import type { AppConfig } from "../src/config.js";
import { describeAction } from "../src/services/permissions.js";
import {
  buildDraftSystemPrompt,
  summarizePreferencesForPrompt,
} from "../src/services/gmail-draft.system-prompt.js";
import {
  buildChatSystemPrompt,
  describeChatPromptContext,
} from "../src/services/chat.system-prompt.js";
import { GmailDraftSuggestService } from "../src/services/gmail-draft.js";
import { InMemoryAuditLog } from "../src/services/audit.js";
import { SqlitePreferencesService } from "../src/services/preferences.js";
import { PersonalContextService } from "../src/services/personal-context.js";
import { GoogleService } from "../src/services/google.js";
import { InMemoryApprovalsService } from "../src/services/approvals.js";
import {
  GoogleOAuthClient,
  GmailClient,
  InMemoryTokenStore,
} from "../src/providers/google/index.js";
import type { LlmProvider } from "../src/providers/openai.js";
import { openDatabase, type DatabaseHandle } from "../src/db/index.js";

/**
 * Tests for ADR-0015 (active-widget orchestration + durable user
 * preferences):
 *
 *   - Permissions catalog has preferences.read / .write / .delete.
 *   - Preferences service round-trip; audit entries record key + type
 *     metadata but NEVER the value.
 *   - HTTP CRUD round-trip via /api/preferences.
 *   - Draft system prompt switches into modify-mode when currentDraft
 *     is supplied; preferences are injected verbatim.
 *   - GmailDraftSuggestService passes currentDraft into the LLM
 *     prompt and records mode + currentDraftLength + preferenceCount
 *     in the audit entry without recording the body.
 *   - Chat system prompt embeds the standing-preferences section
 *     when listPreferences() returns rows.
 */

function baseConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const dir = mkdtempSync(join(tmpdir(), "waz-adr0015-"));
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

// ---------------- Catalog -------------------------------------------------

describe("ADR-0015 — permissions catalog entries", () => {
  it("preferences.read is low-risk + no fresh approval", () => {
    const a = describeAction("preferences.read");
    assert.equal(a.riskClass, "low");
    assert.equal(a.requiresFreshApproval, false);
  });
  it("preferences.write is low-risk + no fresh approval", () => {
    const a = describeAction("preferences.write");
    assert.equal(a.riskClass, "low");
    assert.equal(a.requiresFreshApproval, false);
  });
  it("preferences.delete is low-risk + no fresh approval", () => {
    const a = describeAction("preferences.delete");
    assert.equal(a.riskClass, "low");
    assert.equal(a.requiresFreshApproval, false);
  });
});

// ---------------- Service tier -------------------------------------------

describe("SqlitePreferencesService — round-trip + audit redaction", () => {
  let db: DatabaseHandle;
  let audit: InMemoryAuditLog;
  let svc: SqlitePreferencesService;

  before(() => {
    db = openDatabase(":memory:");
    audit = new InMemoryAuditLog(100);
    svc = new SqlitePreferencesService(db, audit);
  });
  after(() => {
    db.close();
  });

  it("set + list round-trips a structured preference", () => {
    const { preference, auditId } = svc.set({
      key: "jobs.compensation.floor",
      value: { amount: 250_000, currency: "CAD", basis: "annual" },
      source: "user",
      note: "Only roles paying >= 250K CAD annually.",
    });
    assert.equal(preference.key, "jobs.compensation.floor");
    assert.equal(preference.source, "user");
    assert.deepEqual(preference.value, {
      amount: 250_000,
      currency: "CAD",
      basis: "annual",
    });
    assert.ok(auditId.length > 0);

    const all = svc.list();
    assert.equal(all.length, 1);
    assert.equal(all[0]!.key, "jobs.compensation.floor");
  });

  it("upserts on the same key (last write wins)", () => {
    svc.set({
      key: "jobs.compensation.floor",
      value: { amount: 300_000, currency: "USD", basis: "annual" },
      source: "user",
      note: "Bumped to 300K USD.",
    });
    const got = svc.get("jobs.compensation.floor");
    assert.ok(got);
    assert.deepEqual(got!.value, {
      amount: 300_000,
      currency: "USD",
      basis: "annual",
    });
  });

  it("delete is idempotent and reports actual removal", () => {
    const first = svc.delete("jobs.compensation.floor");
    assert.equal(first.deleted, true);
    const second = svc.delete("jobs.compensation.floor");
    assert.equal(second.deleted, false);
  });

  it("audit entries record key + value-type metadata but NOT the value", () => {
    audit = new InMemoryAuditLog(100);
    svc = new SqlitePreferencesService(db, audit);
    svc.set({
      key: "email.signoff",
      value: "Cheers, Wasif",
      source: "user",
      note: "Personal email signoff.",
    });
    const { entries } = audit.list({ limit: 50 });
    const e = entries.find(
      (x) =>
        x.actionClass === "preferences.write" && x.target === "preferences:email.signoff",
    );
    assert.ok(e, "expected a preferences.write audit entry");
    assert.equal(e!.detail!.op, "set");
    assert.equal(e!.detail!.source, "user");
    assert.equal(e!.detail!.valueType, "string");
    assert.equal(typeof e!.detail!.valueBytes, "number");
    // The value text MUST NOT appear in the audit detail.
    assert.equal(
      Object.keys(e!.detail ?? {}).includes("value"),
      false,
      "audit MUST NOT include the preference value",
    );
    // And the actual string content must not be embedded anywhere in
    // the detail blob.
    const serialised = JSON.stringify(e!.detail ?? {});
    assert.equal(serialised.includes("Cheers, Wasif"), false);
  });

  it("rejects malformed keys", () => {
    assert.throws(() => svc.set({ key: "Bad Key", value: 1 }));
    assert.throws(() => svc.set({ key: "1.bad", value: 1 }));
    assert.throws(() => svc.set({ key: "", value: 1 }));
  });

  it("rejects oversized values", () => {
    const huge = "x".repeat(10_000);
    assert.throws(() => svc.set({ key: "test.huge", value: huge }));
  });

  it("rejects non-finite numbers", () => {
    assert.throws(() => svc.set({ key: "test.nan", value: NaN }));
    assert.throws(() => svc.set({ key: "test.inf", value: Infinity }));
  });
});

// ---------------- HTTP -------------------------------------------------

describe("/api/preferences — HTTP round-trip", () => {
  let app: FastifyInstance;
  before(async () => {
    app = await buildServer({ config: baseConfig() });
    await app.ready();
  });
  after(async () => {
    await app.close();
  });

  it("PUT then GET round-trips the preference", async () => {
    const put = await app.inject({
      method: "PUT",
      url: "/api/preferences/jobs.compensation.floor",
      payload: {
        value: { amount: 250_000, currency: "CAD", basis: "annual" },
        source: "user",
        note: "≥ 250K CAD annually.",
      },
    });
    assert.equal(put.statusCode, 200);
    const putBody = put.json() as { preference: { key: string } };
    assert.equal(putBody.preference.key, "jobs.compensation.floor");

    const get = await app.inject({
      method: "GET",
      url: "/api/preferences",
    });
    assert.equal(get.statusCode, 200);
    const list = get.json() as { preferences: Array<{ key: string }> };
    assert.ok(list.preferences.some((p) => p.key === "jobs.compensation.floor"));
  });

  it("PUT rejects an empty body", async () => {
    const r = await app.inject({
      method: "PUT",
      url: "/api/preferences/jobs.compensation.floor",
      payload: null,
    });
    assert.equal(r.statusCode, 400);
  });

  it("DELETE returns 404 when nothing was deleted", async () => {
    const r = await app.inject({
      method: "DELETE",
      url: "/api/preferences/does.not.exist",
    });
    assert.equal(r.statusCode, 404);
  });

  it("DELETE removes a present row", async () => {
    await app.inject({
      method: "PUT",
      url: "/api/preferences/test.ephemeral",
      payload: { value: true },
    });
    const del = await app.inject({
      method: "DELETE",
      url: "/api/preferences/test.ephemeral",
    });
    assert.equal(del.statusCode, 200);
    const body = del.json() as { deleted: boolean };
    assert.equal(body.deleted, true);
  });
});

// ---------------- System prompt: modify-mode + preferences ----------------

describe("buildDraftSystemPrompt — modify-mode + preferences (ADR-0015)", () => {
  it("emits a draft-from-scratch prompt when currentDraft is empty", () => {
    const prompt = buildDraftSystemPrompt({
      displayName: "Wasif",
      primaryEmail: null,
      senderName: "Alice",
      senderAddress: "alice@example.test",
      subject: "Hello",
      originalBody: "Hi there!",
      userHint: "",
    });
    assert.match(prompt, /drafting a plain-text email reply/);
    assert.doesNotMatch(prompt, /Modify-mode/);
    assert.doesNotMatch(prompt, /current draft \(this is what you are revising\)/);
  });

  it("switches into modify-mode when currentDraft is non-empty", () => {
    const prompt = buildDraftSystemPrompt({
      displayName: "Wasif",
      primaryEmail: null,
      senderName: "Alice",
      senderAddress: "alice@example.test",
      subject: "Hello",
      originalBody: "Hi there!",
      userHint: "make it shorter",
      currentDraft: "Hi Alice, thanks for reaching out about the role…",
    });
    assert.match(prompt, /revising a plain-text email reply/);
    assert.match(prompt, /Modify-mode/);
    assert.match(prompt, /current draft \(this is what you are revising\)/);
    assert.match(prompt, /thanks for reaching out about the role/);
    assert.match(prompt, /steering hint for this revision/);
    assert.match(prompt, /make it shorter/);
  });

  it("renders standing preferences as compact prompt-side lines", () => {
    const prompt = buildDraftSystemPrompt({
      displayName: "Wasif",
      primaryEmail: null,
      senderName: "Alice",
      senderAddress: "a@x.test",
      subject: "Role",
      originalBody: "We have a role at $180K…",
      userHint: "",
      preferences: [
        {
          key: "jobs.compensation.floor",
          description: "Only interested in roles paying >= 250K CAD annually.",
        },
      ],
    });
    assert.match(prompt, /standing preferences \(apply silently/);
    assert.match(prompt, /jobs\.compensation\.floor: Only interested/);
  });
});

describe("summarizePreferencesForPrompt — packing", () => {
  it("uses the human note when present", () => {
    const out = summarizePreferencesForPrompt([
      {
        key: "x.y",
        value: { a: 1 },
        note: "Friendly description.",
      },
    ]);
    assert.equal(out.length, 1);
    assert.equal(out[0]!.description, "Friendly description.");
  });
  it("falls back to JSON-stringified value when note is empty", () => {
    const out = summarizePreferencesForPrompt([
      { key: "x.y", value: { amount: 1 }, note: "" },
    ]);
    assert.equal(out[0]!.description, JSON.stringify({ amount: 1 }));
  });
  it("caps at 16 entries", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      key: `k${i}`,
      value: i,
      note: "",
    }));
    const out = summarizePreferencesForPrompt(many);
    assert.equal(out.length, 16);
  });
});

// ---------------- Chat prompt + preferences -------------------------------

describe("describeChatPromptContext / buildChatSystemPrompt + preferences", () => {
  function personalStatus() {
    return {
      name: "personal" as const,
      status: "ready" as const,
      notes: "",
      identityLoaded: true,
      displayName: "Wasif",
      primaryEmail: "wasif@example.invalid",
      sources: [],
    };
  }

  it("omits the preferences section when none are set", () => {
    const prompt = buildChatSystemPrompt(describeChatPromptContext(personalStatus()));
    assert.doesNotMatch(prompt, /standing preferences/);
  });

  it("includes durable preferences in the chat system prompt", () => {
    const prompt = buildChatSystemPrompt(
      describeChatPromptContext(personalStatus(), [
        {
          key: "jobs.compensation.floor",
          value: { amount: 250_000, currency: "CAD", basis: "annual" },
          source: "user",
          note: "Only roles paying >= 250K CAD annually.",
          updatedAt: "2026-05-14T00:00:00.000Z",
        },
      ]),
    );
    assert.match(prompt, /Wasif's standing preferences/);
    assert.match(prompt, /jobs\.compensation\.floor.*250K CAD/i);
  });
});

// ---------------- GmailDraftSuggestService with currentDraft --------------

class MockLlmProvider implements LlmProvider {
  readonly id = "mock-llm";
  configured = true;
  lastCall: { systemPrompt: string; userPrompt: string } | null = null;
  fixedResponse = "Rewritten draft body.";
  isConfigured() {
    return this.configured;
  }
  async complete(input: {
    systemPrompt: string;
    userPrompt: string;
    model: string;
    maxOutputTokens: number;
    timeoutMs: number;
  }) {
    this.lastCall = {
      systemPrompt: input.systemPrompt,
      userPrompt: input.userPrompt,
    };
    return {
      content: this.fixedResponse,
      model: input.model,
      usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
    };
  }
}

async function fakeOAuth(): Promise<GoogleOAuthClient> {
  const store = new InMemoryTokenStore();
  await store.save({
    accessToken: "at",
    refreshToken: "rt",
    accessTokenExpiresAt: Date.now() + 60 * 60 * 1000,
    scope: "openid email https://www.googleapis.com/auth/gmail.modify",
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

function gmailFetch(): typeof fetch {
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
          snippet: "We're hiring an ML engineer at $180K.",
          labelIds: ["INBOX", "UNREAD"],
          payload: {
            mimeType: "text/plain",
            headers: [
              { name: "From", value: '"Cheshta" <cheshta@example.test>' },
              { name: "To", value: "wasif@tilt.app" },
              { name: "Subject", value: "Job opportunity" },
              { name: "Date", value: "Tue, 14 May 2024 10:00:00 +0000" },
            ],
            body: {
              data: Buffer.from(
                "We're hiring an ML engineer at $180K.",
                "utf8",
              )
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

describe("GmailDraftSuggestService — modify-mode (ADR-0015)", () => {
  async function build() {
    const dir = mkdtempSync(join(tmpdir(), "waz-adr0015-svc-"));
    const config = baseConfig({
      google: {
        configured: true,
        clientId: "cid",
        clientSecret: "csec",
        redirectUri: "http://localhost:4000/api/google/auth/callback",
        bootstrapRefreshToken: null,
        tokenPath: join(dir, "tokens.json"),
        successRedirectUrl: "http://localhost:5173/?google=connected",
        failureRedirectUrl: "http://localhost:5173/?google=error",
      },
    });
    const audit = new InMemoryAuditLog(100);
    const approvals = new InMemoryApprovalsService(60, audit);
    const oauth = await fakeOAuth();
    const gmail = new GmailClient({ fetchImpl: gmailFetch() });
    const google = new GoogleService(config, audit, approvals, { oauth });
    const db = openDatabase(":memory:");
    const prefs = new SqlitePreferencesService(db, audit);
    prefs.set({
      key: "jobs.compensation.floor",
      value: { amount: 250_000, currency: "CAD", basis: "annual" },
      source: "user",
      note: "Only roles paying >= 250K CAD annually.",
    });
    const personalContext = new PersonalContextService(config, google, prefs);
    const provider = new MockLlmProvider();
    const svc = new GmailDraftSuggestService({
      config,
      provider,
      oauth,
      gmail,
      audit,
      personalContext,
    });
    return { svc, audit, provider, db };
  }

  it("passes currentDraft and userHint into the system prompt", async () => {
    const { svc, provider } = await build();
    await svc.suggest({
      messageId: "m-1",
      userHint: "say I'm only interested in roles above 250K CAD",
      currentDraft: "Thanks Cheshta — looking forward to hearing more.",
    });
    assert.ok(provider.lastCall);
    assert.match(
      provider.lastCall!.systemPrompt,
      /current draft \(this is what you are revising\)/,
    );
    assert.match(provider.lastCall!.systemPrompt, /Thanks Cheshta/);
    assert.match(provider.lastCall!.systemPrompt, /Modify-mode/);
    // Standing preferences also reach the prompt:
    assert.match(provider.lastCall!.systemPrompt, /jobs\.compensation\.floor/);
    assert.match(provider.lastCall!.systemPrompt, /250K CAD/i);
    // The user-prompt switches phrasing into "Revise":
    assert.match(provider.lastCall!.userPrompt, /^Revise the existing draft/);
  });

  it("records mode + lengths in the audit entry but not the bodies", async () => {
    const { svc, audit } = await build();
    await svc.suggest({
      messageId: "m-1",
      userHint: "be warmer",
      currentDraft: "Hi Cheshta, thanks for reaching out.",
    });
    const { entries } = audit.list({ limit: 50 });
    const success = entries.find(
      (e) =>
        e.actionClass === "google.gmail.draft.suggest" && e.outcome === "success",
    );
    assert.ok(success, "expected a success audit entry");
    assert.equal(success!.detail!.mode, "modify");
    assert.equal(typeof success!.detail!.currentDraftLength, "number");
    assert.equal(
      (success!.detail!.currentDraftLength as number) > 0,
      true,
    );
    assert.equal(typeof success!.detail!.preferenceCount, "number");
    // None of the body strings appear anywhere in the audit detail:
    const serialised = JSON.stringify(success!.detail ?? {});
    assert.equal(
      serialised.includes("Hi Cheshta"),
      false,
      "audit MUST NOT include the current draft body",
    );
    assert.equal(
      serialised.includes("be warmer"),
      false,
      "audit MUST NOT include the user hint",
    );
  });

  it("default mode is 'draft' when currentDraft is omitted", async () => {
    const { svc, audit } = await build();
    await svc.suggest({ messageId: "m-1" });
    const { entries } = audit.list({ limit: 50 });
    const success = entries.find(
      (e) =>
        e.actionClass === "google.gmail.draft.suggest" && e.outcome === "success",
    );
    assert.equal(success!.detail!.mode, "draft");
    assert.equal(success!.detail!.currentDraftLength, 0);
  });
});
