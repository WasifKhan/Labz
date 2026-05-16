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
import { MemoryRollupService } from "../src/services/memory/rollup.js";
import { SessionSummarizerService } from "../src/services/memory/summarizer.js";
import { describeAction } from "../src/services/permissions.js";
import type { LlmProvider } from "../src/providers/openai.js";

/**
 * Tests for ADR-0024 — scheduled memory tasks.
 *
 *   - Permissions catalog entries exist.
 *   - Rollup promotes a recurring phrase to a durable theme record.
 *   - Repeat rollup is idempotent (refresh, not duplicate insert).
 *   - SessionSummarizerService writes a trivial fallback summary when
 *     no LLM is configured.
 *   - HTTP /api/memory/rollup + /api/memory/sessions/:id/summarize
 *     round-trip.
 */

function baseConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const dir = mkdtempSync(join(tmpdir(), "waz-adr0024-"));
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

const noopLlm: LlmProvider = {
  id: "test-no-llm",
  isConfigured: () => false,
  complete: async () => {
    throw new Error("LLM not available in this test");
  },
};

describe("ADR-0024 — permissions catalog", () => {
  it("rollup / summarize / scheduler are all low-risk", () => {
    for (const cls of [
      "waz.memory.rollup",
      "waz.memory.session.summarize",
      "waz.memory.scheduler.tick",
    ]) {
      const a = describeAction(cls);
      assert.equal(a.riskClass, "low");
      assert.equal(a.requiresFreshApproval, false);
    }
  });
});

describe("MemoryRollupService — promotes recurring phrases", () => {
  let db: DatabaseHandle;
  let audit: InMemoryAuditLog;
  let conversation: ConversationService;
  let store: MemoryStoreService;
  let rollup: MemoryRollupService;

  before(() => {
    db = openDatabase(":memory:");
    audit = new InMemoryAuditLog(500);
    conversation = new ConversationService(db, audit, 365);
    store = new MemoryStoreService(db, audit);
    rollup = new MemoryRollupService(db, store, audit, {
      windowDays: 14,
      minDistinctSessions: 3,
      maxMessagesScanned: 500,
      promotedSalience: 55,
      maxPromotedSalience: 80,
    });
  });
  after(() => {
    db.close();
  });

  it("promotes a phrase present across three distinct sessions", async () => {
    for (let i = 0; i < 3; i++) {
      conversation.append({
        sessionId: `session-${i}`,
        role: "user",
        content: `I am working on the Aiza launch this week; need help.`,
      });
    }
    const result = await rollup.run();
    assert.ok(result.promoted >= 1, "expected at least one promotion");
    const themes = store.list().filter((r) => r.kind === "theme");
    assert.ok(
      themes.some((t) => t.key && t.key.includes("aiza")),
      `expected a theme keyed on the Aiza phrase; got ${JSON.stringify(themes.map((t) => t.key))}`,
    );
  });

  it("re-running the rollup is idempotent — refresh, not duplicate", async () => {
    const before = store.list().filter((r) => r.kind === "theme").length;
    const result = await rollup.run();
    const after = store.list().filter((r) => r.kind === "theme").length;
    assert.equal(after, before, "no new theme rows should be inserted on a repeat pass");
    assert.ok(result.refreshed >= 1 || result.promoted === 0);
  });
});

describe("SessionSummarizerService — trivial fallback when no LLM", () => {
  let db: DatabaseHandle;
  let audit: InMemoryAuditLog;
  let conversation: ConversationService;
  let summarizer: SessionSummarizerService;

  before(() => {
    db = openDatabase(":memory:");
    audit = new InMemoryAuditLog(200);
    conversation = new ConversationService(db, audit, 365);
    summarizer = new SessionSummarizerService(conversation, noopLlm, audit, {
      refreshEveryMessages: 2,
      maxMessagesScanned: 12,
      maxSummaryChars: 600,
    }, "gpt-4o-mini", 5_000);
  });
  after(() => {
    db.close();
  });

  it("writes a metadata-only summary onto the session row", async () => {
    const turn = conversation.append({
      role: "user",
      content: "What's on the agenda for tomorrow?",
    });
    conversation.append({
      sessionId: turn.session.id,
      role: "assistant",
      content: "We can break it into a couple of focus blocks.",
    });
    const result = await summarizer.refresh(turn.session.id);
    assert.equal(result.usedLlm, false);
    assert.ok(result.summary.length > 0);
    const session = conversation.getSession(turn.session.id);
    assert.ok(session);
    assert.ok(session!.summary.length > 0);
  });

  it("shouldRefreshOnAppend fires every Nth turn", () => {
    assert.equal(summarizer.shouldRefreshOnAppend(1), true);
    assert.equal(summarizer.shouldRefreshOnAppend(2), true);
    assert.equal(summarizer.shouldRefreshOnAppend(3), false);
    assert.equal(summarizer.shouldRefreshOnAppend(4), true);
  });
});

// ---------------- HTTP -------------------------------------------------

describe("POST /api/memory/rollup", () => {
  let app: FastifyInstance;
  before(async () => {
    app = await buildServer({ config: baseConfig() });
    await app.ready();
  });
  after(async () => {
    await app.close();
  });

  it("returns a counts envelope even when the conversation log is empty", async () => {
    const res = await app.inject({ method: "POST", url: "/api/memory/rollup" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      candidates: number;
      promoted: number;
      refreshed: number;
      messageWindow: number;
      generatedAt: string;
    };
    assert.equal(typeof body.candidates, "number");
    assert.equal(body.messageWindow, 0);
  });
});

describe("POST /api/memory/sessions/:id/summarize", () => {
  let app: FastifyInstance;
  before(async () => {
    app = await buildServer({ config: baseConfig() });
    await app.ready();
  });
  after(async () => {
    await app.close();
  });

  it("404s on an unknown session id", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/memory/sessions/no-such-session/summarize",
    });
    assert.equal(res.statusCode, 404);
  });
});
