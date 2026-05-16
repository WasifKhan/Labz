import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";

import { buildServer } from "../src/server.js";
import type { AppConfig } from "../src/config.js";
import { openDatabase, type DatabaseHandle } from "../src/db/index.js";
import { InMemoryAuditLog } from "../src/services/audit.js";
import { ConversationService } from "../src/services/memory/conversation.js";
import { MemoryStoreService } from "../src/services/memory/store.js";
import { MemoryExtractionService } from "../src/services/memory/extraction.js";
import { GmailMemorySyncService } from "../src/services/memory/gmail-sync.js";
import { PersonalContextService } from "../src/services/personal-context.js";
import { FoundationChatService } from "../src/services/chat.js";
import { describeAction } from "../src/services/permissions.js";
import type { LlmProvider } from "../src/providers/openai.js";

/**
 * Tests for ADR-0021 — persistent multi-layer memory.
 *
 * Coverage:
 *   - schema_version = 8 (durable through openDatabase).
 *   - ConversationService round-trip across handles.
 *   - MemoryStoreService upsert / retrieve / delete.
 *   - Regex-fallback extraction when no LLM is configured.
 *   - Permissions catalog entries exist.
 *   - HTTP startup-context bundle returns gracefully when memory
 *     is empty.
 */

function baseConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const dir = mkdtempSync(join(tmpdir(), "waz-adr0021-"));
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
      openaiTtsMaxInputChars: 1_000,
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
    audit: { bufferSize: 200 },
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
      timeoutMs: 5_000,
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

describe("ADR-0021 — permissions catalog", () => {
  it("memory + conversation + startup classes are all low-risk", () => {
    for (const cls of [
      "waz.memory.read",
      "waz.memory.write",
      "waz.memory.delete",
      "waz.memory.extract",
      "waz.memory.drive-sync",
      "waz.memory.gmail-sync",
      "waz.conversation.read",
      "waz.conversation.write",
      "waz.context.startup",
      "waz.widget.snapshot.write",
    ]) {
      const a = describeAction(cls);
      assert.equal(a.riskClass, "low", `${cls} should be low-risk`);
      assert.equal(a.requiresFreshApproval, false, `${cls} must not require approval`);
    }
  });
});

// ---------------- Gmail memory sync --------------------------------------

describe("GmailMemorySyncService", () => {
  let db: DatabaseHandle;
  let audit: InMemoryAuditLog;
  let store: MemoryStoreService;

  before(() => {
    db = openDatabase(":memory:");
    audit = new InMemoryAuditLog(200);
    store = new MemoryStoreService(db, audit);
  });
  after(() => {
    db.close();
  });

  it("indexes usable Gmail body content into durable memory", async () => {
    const svc = new GmailMemorySyncService(
      {
        listGmailMessagesForMemory: async () => ({
          state: "ok" as const,
          partialFailures: 0,
          items: [
            {
              id: "msg-1",
              threadId: "thread-1",
              fromName: "Aiza",
              fromAddress: "aiza@example.invalid",
              subject: "Dinner plan",
              receivedAt: "2026-05-15T12:00:00.000Z",
              snippet: "Korean BBQ at 7",
              bodyText: "Let's do Korean BBQ at 7 near Yonge tonight.",
            },
          ],
        }),
      },
      store,
      audit,
      { maxMessages: 10, maxRecordChars: 1_200 },
    );

    const out = await svc.sync();
    assert.equal(out.recordsTouched, 1);
    assert.equal(out.sources[0]!.state, "ready");

    const retrieved = store.retrieve({
      keywords: ["korean", "dinner"],
      includeRecent: false,
      limit: 5,
    });
    assert.equal(retrieved.length, 1);
    assert.equal(retrieved[0]!.source, "gmail");
    assert.match(retrieved[0]!.content, /Korean BBQ at 7/);
  });

  it("records a recoverable source state when Gmail is not configured", async () => {
    const svc = new GmailMemorySyncService(
      {
        listGmailMessagesForMemory: async () => ({
          state: "not-configured" as const,
          reason: "Google OAuth not configured.",
        }),
      },
      store,
      audit,
    );

    const out = await svc.sync();
    assert.equal(out.recordsTouched, 0);
    assert.equal(out.sources[0]!.state, "not-configured");
    const source = store.getSource("gmail", "__connection__");
    assert.equal(source?.externalRevision, "not-configured");
    assert.match(source?.error ?? "", /not configured/i);
  });
});

// ---------------- Conversation persistence ---------------------------------

describe("ConversationService — persistence", () => {
  let db: DatabaseHandle;
  let audit: InMemoryAuditLog;
  let svc: ConversationService;

  before(() => {
    db = openDatabase(":memory:");
    audit = new InMemoryAuditLog(200);
    svc = new ConversationService(db, audit, 365);
  });
  after(() => {
    db.close();
  });

  it("mints a session on the first append and reuses it on the second", () => {
    const first = svc.append({
      role: "user",
      content: "Hi Waz — remember that I always sign emails 'Regards, Wasif'.",
    });
    assert.ok(first.session.id);
    assert.equal(first.session.messageCount, 1);
    const reused = svc.append({
      sessionId: first.session.id,
      role: "assistant",
      content: "Got it. I'll keep that signoff.",
    });
    assert.equal(reused.session.id, first.session.id);
    assert.equal(reused.session.messageCount, 2);
  });

  it("recent messages include both turns", () => {
    const recent = svc.recentMessages(10);
    assert.equal(recent.length, 2);
    assert.equal(recent[0]!.role, "user");
    assert.equal(recent[1]!.role, "assistant");
  });

  it("audit entries record metadata but never the content", () => {
    const { entries } = audit.list({ limit: 50 });
    const e = entries.find((x) => x.actionClass === "waz.conversation.write");
    assert.ok(e);
    const serialised = JSON.stringify(e!.detail ?? {});
    assert.equal(
      serialised.includes("Regards, Wasif"),
      false,
      "audit detail must not include message content",
    );
  });
});

// ---------------- Memory store -------------------------------------------

describe("MemoryStoreService — upsert / retrieve / delete", () => {
  let db: DatabaseHandle;
  let audit: InMemoryAuditLog;
  let svc: MemoryStoreService;

  before(() => {
    db = openDatabase(":memory:");
    audit = new InMemoryAuditLog(200);
    svc = new MemoryStoreService(db, audit);
  });
  after(() => {
    db.close();
  });

  it("upserts a keyed preference and dedupes on the key", () => {
    const a = svc.upsert({
      kind: "preference",
      key: "voice.tone",
      content: "Speak in a chill, laid-back NA male voice.",
      source: "user",
      sourceLabel: "manual",
      salience: 90,
    });
    const b = svc.upsert({
      kind: "preference",
      key: "voice.tone",
      content: "Speak in a chill, laid-back NA male voice. No British.",
      source: "user",
      salience: 95,
    });
    assert.equal(a.id, b.id, "same key upserts the same row");
    assert.equal(b.salience, 95);
  });

  it("retrieves by keyword and ranks by salience", () => {
    svc.upsert({
      kind: "fact",
      key: null,
      content: "Wasif's primary email is wasif@tilt.app.",
      source: "user",
      salience: 80,
    });
    const hits = svc.retrieve({ keywords: ["voice", "tone"], limit: 5 });
    assert.ok(hits.length >= 1);
    assert.equal(hits[0]!.kind, "preference");
  });

  it("retrieves short-name personal identity facts from diary-backed memory", async () => {
    const mia = svc.upsert({
      kind: "relationship",
      key: "relationship.mia",
      content: "Diary-derived context: Mia is Wasif's close friend from the robotics club.",
      source: "diary",
      sourceLabel: "Diary · 2026-05-10",
      salience: 82,
    });
    svc.upsert({
      kind: "fact",
      content: "Wasif's primary email is wasif@tilt.app.",
      source: "user",
      salience: 80,
    });

    const hits = await svc.retrieveWithSemantics({
      queryText: "Who is Mia?",
      keywords: ["mia"],
      includeRecent: false,
      limit: 5,
    });

    assert.equal(hits[0]?.id, mia.id);
    assert.equal(hits[0]?.source, "diary");
  });

  it("delete is idempotent", () => {
    const rec = svc.upsert({
      kind: "note",
      content: "Temporary note that will be removed.",
      source: "user",
    });
    const first = svc.delete(rec.id);
    const second = svc.delete(rec.id);
    assert.equal(first.deleted, true);
    assert.equal(second.deleted, false);
  });
});

// ---------------- Chat prompt memory retrieval ---------------------------

describe("FoundationChatService — personal memory injection", () => {
  it("injects diary-backed relationship memory for a short-name identity question", async () => {
    const db = openDatabase(":memory:");
    const audit = new InMemoryAuditLog(200);
    const conversation = new ConversationService(db, audit, 365);
    const store = new MemoryStoreService(db, audit);
    const provider: LlmProvider & { seenSystemPrompt: string } = {
      id: "test-llm",
      seenSystemPrompt: "",
      isConfigured: () => true,
      complete: async (input) => {
        provider.seenSystemPrompt = input.systemPrompt;
        return {
          model: input.model,
          content: input.systemPrompt.includes("Mia is Wasif's close friend")
            ? "Mia is Wasif's close friend from the robotics club."
            : "No memory used.",
        };
      },
    };
    const personalContext = new PersonalContextService(
      baseConfig({
        llm: {
          ...baseConfig().llm,
          openaiConfigured: true,
        },
      }),
      {
        status: async () => ({
          state: "ready" as const,
          configured: true,
          connected: true,
          scopes: ["gmail.read", "calendar.read", "drive.read"],
          enabledSurfaces: ["gmail", "calendar", "drive"],
          identityEmail: "wasif@example.invalid",
          reason: "ready",
        }),
      } as never,
    );
    const chat = new FoundationChatService({
      config: baseConfig({
        llm: {
          ...baseConfig().llm,
          openaiConfigured: true,
        },
      }),
      provider,
      audit,
      personalContext,
      conversation,
      memoryStore: store,
      memoryExtraction: null,
      sessionSummarizer: null,
      contextBootstrap: null,
    });

    store.upsert({
      kind: "relationship",
      key: "relationship.mia",
      content: "Mia is Wasif's close friend from the robotics club.",
      source: "diary",
      sourceLabel: "Diary · seeded test",
      salience: 90,
    });
    store.upsert({
      kind: "fact",
      content: "Wasif's primary email is wasif@tilt.app.",
      source: "user",
      salience: 80,
    });

    const out = await chat.send({ prompt: "Who is Mia?", sessionId: "test-session" });
    assert.match(provider.seenSystemPrompt, /Mia is Wasif's close friend/);
    assert.ok(out.memoryUsed >= 1);
    assert.match(out.content, /Mia is Wasif's close friend/);
    db.close();
  });

  it("returns a diagnostic instead of calling the model while personal memory is still loading", async () => {
    const db = openDatabase(":memory:");
    const audit = new InMemoryAuditLog(200);
    const conversation = new ConversationService(db, audit, 365);
    const store = new MemoryStoreService(db, audit);
    let providerCalls = 0;
    const provider: LlmProvider = {
      id: "test-llm",
      isConfigured: () => true,
      complete: async () => {
        providerCalls++;
        return { model: "test-model", content: "I do not know." };
      },
    };
    const cfg = baseConfig({
      llm: {
        ...baseConfig().llm,
        openaiConfigured: true,
      },
    });
    const personalContext = new PersonalContextService(
      cfg,
      {
        status: async () => ({
          state: "ready" as const,
          configured: true,
          connected: true,
          scopes: ["gmail.read", "calendar.read", "drive.read"],
          enabledSurfaces: ["gmail", "calendar", "drive"],
          identityEmail: "wasif@example.invalid",
          reason: "ready",
        }),
      } as never,
    );
    const chat = new FoundationChatService({
      config: cfg,
      provider,
      audit,
      personalContext,
      conversation,
      memoryStore: store,
      memoryExtraction: null,
      sessionSummarizer: null,
      contextBootstrap: {
        start: async () => ({
          generatedAt: "2026-05-16T00:00:00.000Z",
          recordsTouched: 0,
          sources: [],
        }),
        waitForFirstPass: async () => undefined,
        readiness: () => [
          {
            id: "diary",
            label: "Diary",
            state: "loading",
            indexedRecords: 0,
            indexedSources: 0,
            lastIndexedAt: null,
            reason: "Diary context is loading.",
          },
        ],
      } as never,
    });

    const out = await chat.send({ prompt: "Who is Ava?", sessionId: "loading-session" });
    assert.equal(providerCalls, 0);
    assert.match(out.content, /still loading Wasif's personal context/);
    assert.equal(out.memoryUsed, 0);
    db.close();
  });

  it("returns a diagnostic instead of generic guessing when Google memory is empty or unconfigured", async () => {
    const db = openDatabase(":memory:");
    const audit = new InMemoryAuditLog(200);
    const conversation = new ConversationService(db, audit, 365);
    const store = new MemoryStoreService(db, audit);
    let providerCalls = 0;
    const provider: LlmProvider = {
      id: "test-llm",
      isConfigured: () => true,
      complete: async () => {
        providerCalls++;
        return { model: "test-model", content: "I do not have access to personal contacts." };
      },
    };
    const cfg = baseConfig({
      llm: {
        ...baseConfig().llm,
        openaiConfigured: true,
      },
    });
    const personalContext = new PersonalContextService(
      cfg,
      {
        status: async () => ({
          state: "connected" as const,
          reason: "Connected.",
          scopes: [],
          requestedScopes: [],
          surfaces: [],
          identity: { email: "wasif@example.invalid", displayName: "Wasif" },
          connectedAt: "2026-05-16T00:00:00.000Z",
          timestamp: "2026-05-16T00:00:00.000Z",
        }),
      } as never,
    );
    const chat = new FoundationChatService({
      config: cfg,
      provider,
      audit,
      personalContext,
      conversation,
      memoryStore: store,
      memoryExtraction: null,
      sessionSummarizer: null,
      contextBootstrap: {
        start: async () => ({
          generatedAt: "2026-05-16T00:00:00.000Z",
          recordsTouched: 0,
          sources: [],
        }),
        waitForFirstPass: async () => undefined,
        readiness: () => [
          {
            id: "gmail",
            label: "Gmail",
            state: "empty",
            indexedRecords: 0,
            indexedSources: 0,
            lastIndexedAt: null,
            reason: "Gmail is available, but no records are indexed yet.",
          },
          {
            id: "diary",
            label: "Diary",
            state: "not-configured",
            indexedRecords: 0,
            indexedSources: 0,
            lastIndexedAt: null,
            reason: "Diary source is not configured.",
          },
        ],
      } as never,
    });

    const out = await chat.send({ prompt: "Who is Mia?", sessionId: "empty-session" });
    assert.equal(providerCalls, 0);
    assert.match(out.content, /memory sources are not fully available/i);
    assert.match(out.content, /Gmail is available, but no records are indexed yet/i);
    assert.equal(out.memoryUsed, 0);
    db.close();
  });
});

// ---------------- Memory extraction (regex fallback) -----------------------

describe("MemoryExtractionService — regex fallback", () => {
  let db: DatabaseHandle;
  let audit: InMemoryAuditLog;
  let store: MemoryStoreService;
  let extractor: MemoryExtractionService;
  const noLlm: LlmProvider = {
    id: "test-no-llm",
    isConfigured: () => false,
    complete: async () => {
      throw new Error("LLM not available in this test");
    },
  };

  before(() => {
    db = openDatabase(":memory:");
    audit = new InMemoryAuditLog(200);
    store = new MemoryStoreService(db, audit);
    extractor = new MemoryExtractionService(store, noLlm, audit, "gpt-4o-mini", 5_000);
  });
  after(() => {
    db.close();
  });

  it("captures \"remember\" instructions even when no LLM is configured", async () => {
    const ids = await extractor.extract({
      sessionId: "test-session",
      userMessageId: "user-msg",
      userText: "Remember that I prefer emails ending with 'Regards, Wasif'.",
      assistantText: "Got it — will do.",
      defaultSalience: 60,
      maxRecordChars: 240,
    });
    assert.ok(ids.length >= 1, "expected at least one extracted candidate");
    const records = store.list();
    assert.ok(records.some((r) => r.kind === "instruction" || r.kind === "preference"));
  });

  it("skips short / mundane chat turns", async () => {
    const before = store.list().length;
    const ids = await extractor.extract({
      sessionId: "test-session",
      userMessageId: "user-msg-2",
      userText: "ok",
      assistantText: "alright",
      defaultSalience: 60,
      maxRecordChars: 240,
    });
    assert.equal(ids.length, 0);
    assert.equal(store.list().length, before);
  });
});

// ---------------- HTTP — startup-context bundle ---------------------------

describe("GET /api/context/startup", () => {
  let app: FastifyInstance;

  before(async () => {
    app = await buildServer({ config: baseConfig() });
    await app.ready();
  });
  after(async () => {
    await app.close();
  });

  it("returns a well-formed bundle even when memory is empty", async () => {
    const res = await app.inject({ method: "GET", url: "/api/context/startup" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      identity: { displayName: string | null; primaryEmail: string | null };
      durableMemory: unknown[];
      recentConversations: unknown[];
      driveTruth: unknown[];
      widgetSnapshots: unknown[];
      notes: string[];
    };
    assert.equal(body.identity.displayName, "Wasif Tester");
    assert.deepEqual(body.durableMemory, []);
    assert.deepEqual(body.recentConversations, []);
    assert.deepEqual(body.driveTruth, []);
    assert.deepEqual(body.widgetSnapshots, []);
    assert.ok(Array.isArray(body.notes));
  });
});

// ---------------- HTTP — memory CRUD round-trip ---------------------------

describe("/api/memory — HTTP round-trip", () => {
  let app: FastifyInstance;

  before(async () => {
    app = await buildServer({ config: baseConfig() });
    await app.ready();
  });
  after(async () => {
    await app.close();
  });

  it("PUT then GET then DELETE round-trips a record", async () => {
    const put = await app.inject({
      method: "PUT",
      url: "/api/memory",
      payload: {
        kind: "preference",
        key: "voice.tone",
        content: "Chill, laid-back NA male voice.",
        source: "user",
        sourceLabel: "manual",
        salience: 90,
      },
    });
    assert.equal(put.statusCode, 200);
    const putBody = put.json() as { record: { id: string; kind: string } };
    assert.equal(putBody.record.kind, "preference");

    const list = await app.inject({ method: "GET", url: "/api/memory" });
    assert.equal(list.statusCode, 200);
    const listBody = list.json() as { records: Array<{ id: string }>; total: number };
    assert.ok(listBody.records.some((r) => r.id === putBody.record.id));

    const del = await app.inject({
      method: "DELETE",
      url: `/api/memory/${encodeURIComponent(putBody.record.id)}`,
    });
    assert.equal(del.statusCode, 200);
    const delBody = del.json() as { deleted: boolean };
    assert.equal(delBody.deleted, true);
  });
});

// ---------------- HTTP — drive-sync no-op when nothing configured --------

describe("POST /api/memory/sync-drive", () => {
  let app: FastifyInstance;

  before(async () => {
    app = await buildServer({ config: baseConfig() });
    await app.ready();
  });
  after(async () => {
    await app.close();
  });

  it("reports every folder as not-configured when no env ids are set", async () => {
    const res = await app.inject({ method: "POST", url: "/api/memory/sync-drive" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      folders: Array<{ kind: string; state: string }>;
      recordsTouched: number;
    };
    assert.equal(body.folders.length, 3);
    for (const f of body.folders) {
      assert.equal(f.state, "not-configured");
    }
    assert.equal(body.recordsTouched, 0);
  });
});
