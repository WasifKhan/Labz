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
import { DriveTruthSyncService } from "../src/services/memory/drive-sync.js";
import { PersonalContextBootstrapService } from "../src/services/memory/context-bootstrap.js";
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
  const dir = mkdtempSync(join(tmpdir(), "labz-adr0021-"));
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
      firstName: "Labeeb",
      lastName: "Tester",
      email: "labeeb@tilt.app",
      phone: null,
      location: null,
      linkedinUrl: null,
      portfolioUrl: null,
      githubUrl: null,
    },
    ...overrides,
  };
}

// ---------------- Catalog -------------------------------------------------

describe("ADR-0021 — permissions catalog", () => {
  it("memory + conversation + startup classes are all low-risk", () => {
    for (const cls of [
      "labz.memory.read",
      "labz.memory.write",
      "labz.memory.delete",
      "labz.memory.extract",
      "labz.memory.drive-sync",
      "labz.memory.gmail-sync",
      "labz.conversation.read",
      "labz.conversation.write",
      "labz.context.startup",
      "labz.widget.snapshot.write",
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

  it("indexes usable Gmail body content into durable memory chunks", async () => {
    const longBody = `${"context before ".repeat(320)}Mia is Labeeb's close friend from Drive-era notes.`;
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
              bodyText: longBody,
            },
          ],
        }),
      },
      store,
      audit,
      { maxMessages: 10, maxRecordChars: 1_200 },
    );

    const out = await svc.sync();
    assert.ok(out.recordsTouched > 1);
    assert.equal(out.sources[0]!.state, "ready");

    const retrieved = store.retrieve({
      keywords: ["mia", "friend"],
      includeRecent: false,
      limit: 5,
    });
    assert.ok(retrieved.length >= 1);
    assert.equal(retrieved[0]!.source, "gmail");
    assert.match(retrieved.map((r) => r.content).join("\n"), /Mia is Labeeb's close friend/);
  });

  it("removes stale Gmail chunks when a message re-indexes shorter", async () => {
    let body = `${"stalephrase ".repeat(320)}Mia was mentioned in an older long body.`;
    let receivedAt = "2026-05-15T12:00:00.000Z";
    const svc = new GmailMemorySyncService(
      {
        listGmailMessagesForMemory: async () => ({
          state: "ok" as const,
          partialFailures: 0,
          items: [
            {
              id: "msg-stale",
              threadId: "thread-stale",
              fromName: "Aiza",
              fromAddress: "aiza@example.invalid",
              subject: "Changing note",
              receivedAt,
              snippet: "changing",
              bodyText: body,
            },
          ],
        }),
      },
      store,
      audit,
      { maxRecordChars: 1_200 },
    );

    await svc.sync();
    assert.ok(
      store.retrieve({ keywords: ["stalephrase"], includeRecent: false, limit: 5 }).length > 0,
    );

    body = "Mia current only.";
    receivedAt = "2026-05-15T12:01:00.000Z";
    await svc.sync();

    const stale = store
      .list()
      .filter((r) => r.key?.startsWith("gmail.msg-stale.chunk."))
      .map((r) => r.content)
      .join("\n");
    assert.doesNotMatch(stale, /stalephrase/);
    assert.match(stale, /Mia current only/);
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

// ---------------- Prioritized Drive memory sync ---------------------------

describe("DriveTruthSyncService — prioritized Drive corpus", () => {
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

  it("indexes only the named priority Drive paths and keeps core docs high-salience", async () => {
    const longText = `${"profile context ".repeat(320)}Mia is Labeeb's robotics friend.`;
    const svc = new DriveTruthSyncService(
      baseConfig(),
      {
        listAllDriveFilesForMemory: async () => ({
          state: "ok" as const,
          items: [
            {
              id: "folder-diary",
              name: "Diary",
              mimeType: "application/vnd.google-apps.folder",
              modifiedAt: "2026-05-16T00:00:00.000Z",
              parents: [],
              isFolder: true,
            },
            {
              id: "drive-file-1",
              name: "people.md",
              mimeType: "text/markdown",
              modifiedAt: "2026-05-16T00:00:00.000Z",
              parents: ["folder-diary"],
              isFolder: false,
            },
            {
              id: "drive-file-ignored",
              name: "random.md",
              mimeType: "text/markdown",
              modifiedAt: "2026-05-16T00:00:00.000Z",
              parents: [],
              isFolder: false,
            },
            {
              id: "folder-professional",
              name: "Professional Life",
              mimeType: "application/vnd.google-apps.folder",
              modifiedAt: "2026-05-16T00:00:00.000Z",
              parents: [],
              isFolder: true,
            },
            {
              id: "professional-direct",
              name: "career.md",
              mimeType: "text/markdown",
              modifiedAt: "2026-05-16T00:00:00.000Z",
              parents: ["folder-professional"],
              isFolder: false,
            },
            {
              id: "folder-professional-nested",
              name: "Nested",
              mimeType: "application/vnd.google-apps.folder",
              modifiedAt: "2026-05-16T00:00:00.000Z",
              parents: ["folder-professional"],
              isFolder: true,
            },
            {
              id: "professional-nested",
              name: "nested.md",
              mimeType: "text/markdown",
              modifiedAt: "2026-05-16T00:00:00.000Z",
              parents: ["folder-professional-nested"],
              isFolder: false,
            },
          ],
        }),
        fetchDriveTextForMemory: async (id: string) => ({
          text: id === "professional-direct"
            ? "Professional Life direct file: Labeeb wants senior AI product work."
            : id === "drive-file-ignored" || id === "professional-nested"
            ? "This ignored file should never be fetched or indexed."
            : longText,
          truncated: false,
          byteSize: Buffer.byteLength(longText, "utf8"),
        }),
      } as never,
      store,
      audit,
      null,
    );

    const out = await svc.sync();
    const corpus = out.folders.find((f) => f.kind === "drive-corpus");
    assert.equal(corpus?.state, "ok");
    assert.ok(out.recordsTouched > 1);
    assert.match(corpus?.reason ?? "", /Matched 2 priority files from 7 Drive entries/);

    const retrieved = store.retrieve({
      keywords: ["mia", "robotics"],
      includeRecent: false,
      limit: 5,
    });
    assert.ok(retrieved.length >= 1);
    assert.equal(retrieved[0]!.source, "diary");
    assert.equal(retrieved[0]!.salience, 100);
    assert.match(retrieved.map((r) => r.content).join("\n"), /Mia is Labeeb's robotics friend/);
    assert.match(
      store.retrieve({ keywords: ["senior", "product"], includeRecent: false, limit: 5 })
        .map((r) => r.content)
        .join("\n"),
      /senior AI product work/,
    );
    assert.doesNotMatch(
      store.list().map((r) => r.content).join("\n"),
      /ignored file should never be fetched/,
    );
  });
});

// ---------------- Personal context bootstrap -----------------------------

describe("PersonalContextBootstrapService", () => {
  it("starts Gmail and Drive syncs in parallel and reports source-level loading", async () => {
    const db = openDatabase(":memory:");
    const audit = new InMemoryAuditLog(200);
    const store = new MemoryStoreService(db, audit);
    const events: string[] = [];
    let releaseGmail!: () => void;
    const gmailCanFinish = new Promise<void>((resolve) => {
      releaseGmail = resolve;
    });
    let driveStarted!: () => void;
    const driveDidStart = new Promise<void>((resolve) => {
      driveStarted = resolve;
    });

    const svc = new PersonalContextBootstrapService(
      baseConfig(),
      {
        sync: async () => {
          events.push("gmail:start");
          await gmailCanFinish;
          events.push("gmail:finish");
          return {
            generatedAt: "2026-05-16T00:00:00.000Z",
            recordsTouched: 1,
            sources: [],
          };
        },
      } as never,
      {
        sync: async () => {
          events.push("drive:start");
          driveStarted();
          store.upsertSource({
            kind: "drive-corpus",
            externalId: "drive-file-1",
            externalModifiedAt: "2026-05-16T00:00:00.000Z",
            label: "Drive note",
            summary: "Drive indexed before Gmail finished.",
            error: null,
          });
          store.upsert({
            kind: "note",
            key: "drive.corpus.drive-file-1.chunk.1",
            content: "Drive indexed before Gmail finished.",
            source: "drive",
            sourceLabel: "Google Drive · Drive note",
          });
          events.push("drive:finish");
          return {
            folders: [],
            recordsTouched: 1,
            generatedAt: "2026-05-16T00:00:00.000Z",
          };
        },
      } as never,
      store,
      audit,
    );

    const outPromise = svc.start("test");
    await driveDidStart;
    assert.deepEqual(events.slice(0, 2), ["gmail:start", "drive:start"]);

    await Promise.resolve();
    const loading = svc.readiness();
    assert.equal(loading.find((s) => s.id === "gmail")?.state, "loading");
    assert.equal(loading.find((s) => s.id === "drive")?.state, "ready");

    releaseGmail();
    const out = await outPromise;
    assert.equal(out.recordsTouched, 2);
    assert.deepEqual(events, ["gmail:start", "drive:start", "drive:finish", "gmail:finish"]);
    db.close();
  });

  it("does not re-run the full Google bootstrap after a completed first pass unless forced", async () => {
    const db = openDatabase(":memory:");
    const audit = new InMemoryAuditLog(200);
    const store = new MemoryStoreService(db, audit);
    let gmailRuns = 0;
    let driveRuns = 0;

    const svc = new PersonalContextBootstrapService(
      baseConfig(),
      {
        sync: async () => {
          gmailRuns++;
          return {
            generatedAt: "2026-05-16T00:00:00.000Z",
            recordsTouched: 0,
            sources: [],
          };
        },
      } as never,
      {
        sync: async () => {
          driveRuns++;
          return {
            folders: [],
            recordsTouched: 0,
            generatedAt: "2026-05-16T00:00:00.000Z",
          };
        },
      } as never,
      store,
      audit,
    );

    await svc.start("server-ready");
    await svc.start("chat");
    assert.equal(gmailRuns, 1);
    assert.equal(driveRuns, 1);

    await svc.syncNow("api");
    assert.equal(gmailRuns, 2);
    assert.equal(driveRuns, 2);
    db.close();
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
      content: "Hi Labz — remember that I always sign emails 'Regards, Labeeb'.",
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
    const e = entries.find((x) => x.actionClass === "labz.conversation.write");
    assert.ok(e);
    const serialised = JSON.stringify(e!.detail ?? {});
    assert.equal(
      serialised.includes("Regards, Labeeb"),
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
      content: "Labeeb's primary email is labeeb@tilt.app.",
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
      content: "Diary-derived context: Mia is Labeeb's close friend from the robotics club.",
      source: "diary",
      sourceLabel: "Diary · 2026-05-10",
      salience: 82,
    });
    svc.upsert({
      kind: "fact",
      content: "Labeeb's primary email is labeeb@tilt.app.",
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
  it("answers direct identity questions locally as AI Labeeb, even without an LLM", async () => {
    const db = openDatabase(":memory:");
    const audit = new InMemoryAuditLog(200);
    const conversation = new ConversationService(db, audit, 365);
    const store = new MemoryStoreService(db, audit);
    let providerCalls = 0;
    const provider: LlmProvider = {
      id: "test-llm",
      isConfigured: () => false,
      complete: async () => {
        providerCalls++;
        return { model: "test-model", content: "should not be called" };
      },
    };
    const personalContext = new PersonalContextService(
      baseConfig(),
      { status: async () => ({ state: "not-configured" as const, reason: "not configured" }) } as never,
    );
    const chat = new FoundationChatService({
      config: baseConfig(),
      provider,
      audit,
      personalContext,
      conversation,
      memoryStore: store,
      memoryExtraction: null,
      sessionSummarizer: null,
      contextBootstrap: null,
    });

    const out = await chat.send({ prompt: "Who are you?", sessionId: "identity-session" });
    assert.equal(providerCalls, 0);
    assert.equal(out.content, "I'm Labz — AI Labeeb.");
    assert.equal(out.memoryUsed, 0);
    const messages = conversation.sessionMessages(out.sessionId);
    assert.equal(messages[0]?.role, "user");
    assert.equal(messages[1]?.role, "assistant");
    db.close();
  });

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
          content: input.systemPrompt.includes("Mia is Labeeb's close friend")
            ? "Mia is Labeeb's close friend from the robotics club."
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
          identityEmail: "labeeb@example.invalid",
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
      content: "Mia is Labeeb's close friend from the robotics club.",
      source: "diary",
      sourceLabel: "Diary · seeded test",
      salience: 90,
    });
    store.upsert({
      kind: "fact",
      content: "Labeeb's primary email is labeeb@tilt.app.",
      source: "user",
      salience: 80,
    });

    const out = await chat.send({ prompt: "Who is Mia?", sessionId: "test-session" });
    assert.match(provider.seenSystemPrompt, /Mia is Labeeb's close friend/);
    assert.ok(out.memoryUsed >= 1);
    assert.match(out.content, /Mia is Labeeb's close friend/);
    db.close();
  });

  it("treats 'we' life-history questions as Labeeb memory lookups", async () => {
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
          content: input.systemPrompt.includes("Northlake High")
            ? "We went to Northlake High."
            : "No school memory used.",
        };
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
          scopes: ["drive.read"],
          enabledSurfaces: ["drive"],
          identityEmail: "labeeb@example.invalid",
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
      contextBootstrap: null,
    });

    store.upsert({
      kind: "fact",
      key: "education.high-school",
      content: "Labeeb went to Northlake High. Fixture-only invented school.",
      source: "user",
      sourceLabel: "test fixture",
      salience: 90,
    });

    const out = await chat.send({
      prompt: "Which high school did we go to?",
      sessionId: "we-memory-session",
    });
    assert.match(provider.seenSystemPrompt, /Northlake High/);
    assert.match(out.content, /We went to Northlake High/);
    assert.ok(out.memoryUsed >= 1);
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
          identityEmail: "labeeb@example.invalid",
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
    assert.match(out.content, /still loading Labeeb's personal context/);
    assert.equal(out.memoryUsed, 0);
    db.close();
  });

  it("lets structured calendar retrieval feed the model instead of memory-readiness fallback", async () => {
    const db = openDatabase(":memory:");
    const audit = new InMemoryAuditLog(200);
    const conversation = new ConversationService(db, audit, 365);
    const store = new MemoryStoreService(db, audit);
    let providerCalls = 0;
    const provider: LlmProvider & { seenSystemPrompt: string } = {
      id: "test-llm",
      seenSystemPrompt: "",
      isConfigured: () => true,
      complete: async (input) => {
        providerCalls++;
        provider.seenSystemPrompt = input.systemPrompt;
        return {
          model: input.model,
          content: input.systemPrompt.includes("Pair Programming with Shopify")
            ? "We have Pair Programming with Shopify coming up Tuesday at 11."
            : "I don't have that information.",
        };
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
          scopes: ["calendar.read"],
          enabledSurfaces: ["calendar"],
          identityEmail: "labeeb@example.invalid",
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
      chatRouter: {
        route: async () => ({
          intent: "calendar.upcoming",
          focus: {
            kind: "calendar-upcoming",
            limit: 1,
            events: [
              {
                id: "ev-shopify",
                summary: "Pair Programming with Shopify",
                start: "2026-05-19T11:00:00Z",
                end: "2026-05-19T12:00:00Z",
                allDay: false,
                locationPreview: "Google Meet",
                hasAttendees: true,
              },
            ],
            fetchedAt: "2026-05-16T12:00:00Z",
            auditId: "audit-cal-test",
          },
          assistantHint:
            "Retrieved calendar events:\n1. Pair Programming with Shopify - 2026-05-19T11:00:00Z to 2026-05-19T12:00:00Z; location: Google Meet\nDo not say you lack the information.",
          diagnostic: {
            classifier: { ok: true, reason: "ok", latencyMs: 1, model: "test" },
            handler: { ok: true, reason: "ok", latencyMs: 1 },
          },
        }),
      } as never,
    });

    const out = await chat.send({
      prompt: "what's on my calendar?",
      sessionId: "calendar-tool-session",
    });
    assert.equal(providerCalls, 1);
    assert.match(provider.seenSystemPrompt, /Pair Programming with Shopify/);
    assert.match(out.content, /Pair Programming with Shopify/);
    assert.equal(out.focus?.kind, "calendar-upcoming");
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
          identity: { email: "labeeb@example.invalid", displayName: "Labeeb" },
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
    assert.match(out.content, /I don't have that memory loaded yet/i);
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
      userText: "Remember that I prefer emails ending with 'Regards, Labeeb'.",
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
      sourceReadiness: Array<{ id: string; state: string; reason: string }>;
      notes: string[];
    };
    assert.equal(body.identity.displayName, "Labeeb Tester");
    assert.deepEqual(body.durableMemory, []);
    assert.deepEqual(body.recentConversations, []);
    assert.deepEqual(body.driveTruth, []);
    assert.deepEqual(body.widgetSnapshots, []);
    assert.equal(
      body.sourceReadiness.some((s) => s.state === "loading"),
      false,
      "startup readiness should wait for the first personal-context bootstrap pass",
    );
    assert.equal(body.sourceReadiness.find((s) => s.id === "gmail")?.state, "not-configured");
    assert.equal(body.sourceReadiness.find((s) => s.id === "drive")?.state, "not-configured");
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

  it("reports the prioritized Drive corpus as not-configured when Google is unavailable", async () => {
    const res = await app.inject({ method: "POST", url: "/api/memory/sync-drive" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      folders: Array<{ kind: string; state: string }>;
      recordsTouched: number;
    };
    assert.equal(body.folders.length, 1);
    for (const f of body.folders) {
      assert.equal(f.state, "not-configured");
    }
    assert.equal(body.recordsTouched, 0);
  });
});
