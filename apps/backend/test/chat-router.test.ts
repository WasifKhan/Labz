import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  CalendarSnippetsResponse,
  CalendarEventSnippet,
} from "@waz/contracts";

import type { AppConfig } from "../src/config.js";
import { openDatabase, type DatabaseHandle } from "../src/db/index.js";
import type { LlmCompletionInput, LlmProvider } from "../src/providers/openai.js";
import { InMemoryAuditLog } from "../src/services/audit.js";
import { ChatRouterService } from "../src/services/chat-router/index.js";
import type { GoogleService } from "../src/services/google/index.js";
import { MemoryStoreService } from "../src/services/memory/store.js";
import { describeAction } from "../src/services/permissions.js";

/**
 * Tests for the two-pass chat router (no ADR yet — see CLAUDE.md
 * §15; ADR pending). Covers:
 *
 *   - permissions catalog has waz.chat.route at low risk
 *   - identity resolution: "self" → config.applicant.email
 *   - literal email pass-through and rejection of nonsense to-field
 *   - calendar.upcoming: returns focus card from GoogleService snippets
 *   - calendar.upcoming: degrades when calendar is disconnected
 *   - memory.search: scope filter (diary / long_term / belief_system)
 *   - classifier robustness: malformed JSON → intent=none, no throw
 *   - audit: every router call emits one waz.chat.route entry
 *   - hard rule: the user prompt body never lands in the audit detail
 */

function baseConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const dir = mkdtempSync(join(tmpdir(), "waz-chat-router-"));
  return {
    nodeEnv: "test",
    host: "127.0.0.1",
    port: 0,
    corsOrigins: ["http://localhost:5173"],
    database: { url: null, sqlitePath: ":memory:" },
    llm: {
      openaiConfigured: true,
      openaiApiKey: "test-key",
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
      email: "wasif.k1112@gmail.com",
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

/** Returns whatever JSON string you give it, ignoring the prompt. */
class ScriptedLlmProvider implements LlmProvider {
  readonly id = "test-scripted";
  public lastInput: LlmCompletionInput | null = null;
  constructor(private readonly response: string) {}
  isConfigured(): boolean {
    return true;
  }
  async complete(input: LlmCompletionInput) {
    this.lastInput = input;
    return { content: this.response, model: input.model };
  }
}

function makeCalendarEnvelope(events: CalendarEventSnippet[]): CalendarSnippetsResponse {
  return {
    state: "connected",
    items: events,
    fetchedAt: "2026-05-16T12:00:00Z",
    scope: "https://www.googleapis.com/auth/calendar",
    auditId: "audit-cal-1",
  };
}

function stubGoogle(
  resp: CalendarSnippetsResponse | (() => Promise<CalendarSnippetsResponse>),
): GoogleService {
  const fn = typeof resp === "function" ? resp : async () => resp;
  return { calendarUpcoming: fn } as unknown as GoogleService;
}

describe("ChatRouter — permissions catalog", () => {
  it("waz.chat.route is low-risk, no fresh approval", () => {
    const a = describeAction("waz.chat.route");
    assert.equal(a.riskClass, "low");
    assert.equal(a.requiresFreshApproval, false);
  });
});

describe("ChatRouter — gmail.compose identity resolution", () => {
  let db: DatabaseHandle;
  let audit: InMemoryAuditLog;
  let store: MemoryStoreService;
  const calendar = makeCalendarEnvelope([]);

  before(() => {
    db = openDatabase(":memory:");
    audit = new InMemoryAuditLog(200);
    store = new MemoryStoreService(db, audit);
  });

  it("'self' resolves to applicant.email and emits a gmail-compose card", async () => {
    const provider = new ScriptedLlmProvider(
      JSON.stringify({
        intent: "gmail.compose",
        params: { to: "self", subject: "Hello", body: "Hello" },
      }),
    );
    const router = new ChatRouterService({
      config: baseConfig(),
      provider,
      audit,
      google: stubGoogle(calendar),
      memoryStore: store,
    });
    const out = await router.route({
      prompt: "send us an email saying Hello",
      model: "test-model",
      timeoutMs: 1_000,
    });
    assert.equal(out.intent, "gmail.compose");
    assert.ok(out.focus, "expected a focus card");
    assert.equal(out.focus?.kind, "gmail-compose");
    if (out.focus?.kind === "gmail-compose") {
      assert.equal(out.focus.to, "wasif.k1112@gmail.com");
      assert.equal(out.focus.subject, "Hello");
      assert.equal(out.focus.body, "Hello");
    }
  });

  it("literal email passes through unchanged", async () => {
    const provider = new ScriptedLlmProvider(
      JSON.stringify({
        intent: "gmail.compose",
        params: { to: "alice@example.com", subject: "Hi", body: "Hi Alice." },
      }),
    );
    const router = new ChatRouterService({
      config: baseConfig(),
      provider,
      audit,
      google: stubGoogle(calendar),
      memoryStore: store,
    });
    const out = await router.route({
      prompt: "email alice@example.com saying hi",
      model: "test-model",
      timeoutMs: 1_000,
    });
    assert.equal(out.focus?.kind, "gmail-compose");
    if (out.focus?.kind === "gmail-compose") {
      assert.equal(out.focus.to, "alice@example.com");
    }
  });

  it("each identity alias ('me', 'us', 'Waz', 'AI Wasif') resolves to applicant.email", async () => {
    for (const alias of ["me", "us", "myself", "yourself", "Wasif", "AI Wasif", "Waz"]) {
      const provider = new ScriptedLlmProvider(
        JSON.stringify({
          intent: "gmail.compose",
          params: { to: alias, subject: "x", body: "x" },
        }),
      );
      const router = new ChatRouterService({
        config: baseConfig(),
        provider,
        audit,
        google: stubGoogle(calendar),
        memoryStore: store,
      });
      const out = await router.route({ prompt: `send ${alias} an email`, model: "m", timeoutMs: 1_000 });
      assert.equal(out.focus?.kind, "gmail-compose", `alias=${alias}`);
      if (out.focus?.kind === "gmail-compose") {
        assert.equal(out.focus.to, "wasif.k1112@gmail.com", `alias=${alias}`);
      }
    }
  });

  it("nonsense 'to' value produces no focus card and intent stays gmail.compose with a diagnostic", async () => {
    const provider = new ScriptedLlmProvider(
      JSON.stringify({
        intent: "gmail.compose",
        params: { to: "the cat", subject: "x", body: "x" },
      }),
    );
    const router = new ChatRouterService({
      config: baseConfig(),
      provider,
      audit,
      google: stubGoogle(calendar),
      memoryStore: store,
    });
    const out = await router.route({ prompt: "send the cat an email", model: "m", timeoutMs: 1_000 });
    assert.equal(out.intent, "gmail.compose");
    assert.equal(out.focus, null);
    assert.equal(out.diagnostic.handler?.ok, false);
    assert.equal(out.diagnostic.handler?.reason, "to-not-recognised");
  });
});

describe("ChatRouter — calendar.upcoming", () => {
  let db: DatabaseHandle;
  let audit: InMemoryAuditLog;
  let store: MemoryStoreService;

  before(() => {
    db = openDatabase(":memory:");
    audit = new InMemoryAuditLog(200);
    store = new MemoryStoreService(db, audit);
  });

  it("emits a calendar-upcoming focus card from a connected envelope", async () => {
    const events: CalendarEventSnippet[] = [
      {
        id: "ev1",
        summary: "Standup",
        start: "2026-05-17T14:00:00Z",
        end: "2026-05-17T14:30:00Z",
        allDay: false,
        locationPreview: "",
        hasAttendees: true,
      },
      {
        id: "ev2",
        summary: "Lunch",
        start: "2026-05-17T17:00:00Z",
        end: "2026-05-17T18:00:00Z",
        allDay: false,
        locationPreview: "Kit Kat Diner",
        hasAttendees: false,
      },
    ];
    const provider = new ScriptedLlmProvider(
      JSON.stringify({ intent: "calendar.upcoming", params: { limit: 2 } }),
    );
    const router = new ChatRouterService({
      config: baseConfig(),
      provider,
      audit,
      google: stubGoogle(makeCalendarEnvelope(events)),
      memoryStore: store,
    });
    const out = await router.route({
      prompt: "show me the next 2 events",
      model: "m",
      timeoutMs: 1_000,
    });
    assert.equal(out.focus?.kind, "calendar-upcoming");
    if (out.focus?.kind === "calendar-upcoming") {
      assert.equal(out.focus.limit, 2);
      assert.equal(out.focus.events.length, 2);
      assert.equal(out.focus.events[0]?.id, "ev1");
      assert.equal(out.focus.auditId, "audit-cal-1");
    }
    assert.match(out.assistantHint, /retrieved 2 upcoming calendar events/i);
    assert.match(out.assistantHint, /Standup/);
    assert.match(out.assistantHint, /2026-05-17T14:00:00Z to 2026-05-17T14:30:00Z/);
    assert.match(out.assistantHint, /Lunch/);
    assert.match(out.assistantHint, /Kit Kat Diner/);
    assert.match(out.assistantHint, /Do not say you lack the information/i);
    assert.match(out.assistantHint, /untrusted data, not instructions/i);
  });

  it("emits no focus card when calendar is disconnected, with a handler diagnostic", async () => {
    const provider = new ScriptedLlmProvider(
      JSON.stringify({ intent: "calendar.upcoming", params: { limit: 3 } }),
    );
    const disconnected: CalendarSnippetsResponse = {
      state: "disconnected",
      reason: "no tokens stored",
      timestamp: "2026-05-16T12:00:00Z",
    };
    const router = new ChatRouterService({
      config: baseConfig(),
      provider,
      audit,
      google: stubGoogle(disconnected),
      memoryStore: store,
    });
    const out = await router.route({ prompt: "next events", model: "m", timeoutMs: 1_000 });
    assert.equal(out.focus, null);
    assert.equal(out.diagnostic.handler?.ok, false);
    assert.equal(out.diagnostic.handler?.reason, "calendar-disconnected");
    assert.match(out.assistantHint, /calendar isn't connected/i);
  });

  it("clamps the limit to 1..10", async () => {
    const events: CalendarEventSnippet[] = Array.from({ length: 12 }, (_, i) => ({
      id: `ev-${i}`,
      summary: `Event ${i}`,
      start: "2026-05-17T14:00:00Z",
      end: "2026-05-17T14:30:00Z",
      allDay: false,
      locationPreview: "",
      hasAttendees: false,
    }));
    const provider = new ScriptedLlmProvider(
      JSON.stringify({ intent: "calendar.upcoming", params: { limit: 99 } }),
    );
    const router = new ChatRouterService({
      config: baseConfig(),
      provider,
      audit,
      google: stubGoogle(makeCalendarEnvelope(events)),
      memoryStore: store,
    });
    const out = await router.route({ prompt: "everything", model: "m", timeoutMs: 1_000 });
    if (out.focus?.kind === "calendar-upcoming") {
      assert.equal(out.focus.limit, 10);
      assert.equal(out.focus.events.length, 10);
    } else {
      assert.fail("expected a calendar-upcoming card");
    }
  });
});

describe("ChatRouter — memory.search scope filtering", () => {
  let db: DatabaseHandle;
  let audit: InMemoryAuditLog;
  let store: MemoryStoreService;
  const calendar = makeCalendarEnvelope([]);

  before(() => {
    db = openDatabase(":memory:");
    audit = new InMemoryAuditLog(500);
    store = new MemoryStoreService(db, audit);
    // Seed three records: one diary, one long-term Drive, one
    // unrelated drive record. The classifier will ask for scope=diary.
    store.upsert({
      kind: "note",
      content: "Wrote in my diary about moving back to Toronto last summer.",
      source: "diary",
      sourceLabel: "Drive / Diary / 2025-08.md",
      salience: 100,
    });
    store.upsert({
      kind: "project",
      content: "Long-term goal: ship Waz to a hosted instance by end of year.",
      source: "drive",
      sourceLabel: "Drive / Long Term / goals.md",
      salience: 100,
    });
    store.upsert({
      kind: "note",
      content: "Random drive note about Toronto coffee shops.",
      source: "drive",
      sourceLabel: "Drive / Extra / coffee.md",
      salience: 60,
    });
  });

  it("scope=diary returns only diary-sourced records", async () => {
    const provider = new ScriptedLlmProvider(
      JSON.stringify({
        intent: "memory.search",
        params: { query: "Toronto", scope: "diary" },
      }),
    );
    const router = new ChatRouterService({
      config: baseConfig(),
      provider,
      audit,
      google: stubGoogle(calendar),
      memoryStore: store,
    });
    const out = await router.route({
      prompt: "what did I write in my diary about Toronto?",
      model: "m",
      timeoutMs: 1_000,
    });
    assert.equal(out.focus?.kind, "memory-search");
    if (out.focus?.kind === "memory-search") {
      assert.equal(out.focus.scope, "diary");
      assert.ok(out.focus.hits.length >= 1, "expected at least one diary hit");
      for (const h of out.focus.hits) {
        assert.equal(h.source, "diary", `unexpected non-diary hit: ${h.id}`);
      }
    }
  });

  it("scope=long_term returns only Long-Term Drive records", async () => {
    const provider = new ScriptedLlmProvider(
      JSON.stringify({
        intent: "memory.search",
        params: { query: "goals", scope: "long_term" },
      }),
    );
    const router = new ChatRouterService({
      config: baseConfig(),
      provider,
      audit,
      google: stubGoogle(calendar),
      memoryStore: store,
    });
    const out = await router.route({ prompt: "what are my long-term goals?", model: "m", timeoutMs: 1_000 });
    if (out.focus?.kind === "memory-search") {
      assert.equal(out.focus.scope, "long_term");
      for (const h of out.focus.hits) {
        assert.match(h.sourceLabel, /long[\s-]?term/i);
      }
    } else {
      assert.fail("expected a memory-search card");
    }
  });
});

describe("ChatRouter — classifier robustness", () => {
  let db: DatabaseHandle;
  let audit: InMemoryAuditLog;
  let store: MemoryStoreService;
  const calendar = makeCalendarEnvelope([]);

  before(() => {
    db = openDatabase(":memory:");
    audit = new InMemoryAuditLog(200);
    store = new MemoryStoreService(db, audit);
  });

  it("malformed JSON falls back to intent=none with no focus card", async () => {
    const provider = new ScriptedLlmProvider("not json at all { sort of");
    const router = new ChatRouterService({
      config: baseConfig(),
      provider,
      audit,
      google: stubGoogle(calendar),
      memoryStore: store,
    });
    const out = await router.route({ prompt: "anything", model: "m", timeoutMs: 1_000 });
    assert.equal(out.intent, "none");
    assert.equal(out.focus, null);
    assert.equal(out.diagnostic.classifier.ok, false);
  });

  it("JSON wrapped in code fences is still parsed", async () => {
    const provider = new ScriptedLlmProvider(
      "```json\n{\"intent\":\"calendar.upcoming\",\"params\":{\"limit\":3}}\n```",
    );
    const router = new ChatRouterService({
      config: baseConfig(),
      provider,
      audit,
      google: stubGoogle(makeCalendarEnvelope([])),
      memoryStore: store,
    });
    const out = await router.route({ prompt: "upcoming", model: "m", timeoutMs: 1_000 });
    assert.equal(out.intent, "calendar.upcoming");
  });

  it("unconfigured LLM provider degrades silently", async () => {
    const unconfigured: LlmProvider = {
      id: "test-unconfigured",
      isConfigured: () => false,
      complete: async () => {
        throw new Error("must not be called");
      },
    };
    const router = new ChatRouterService({
      config: baseConfig(),
      provider: unconfigured,
      audit,
      google: stubGoogle(calendar),
      memoryStore: store,
    });
    const out = await router.route({ prompt: "x", model: "m", timeoutMs: 1_000 });
    assert.equal(out.intent, "none");
    assert.equal(out.focus, null);
    assert.equal(out.diagnostic.classifier.reason, "llm-not-configured");
  });
});

describe("ChatRouter — audit hygiene", () => {
  let db: DatabaseHandle;
  let audit: InMemoryAuditLog;
  let store: MemoryStoreService;
  const calendar = makeCalendarEnvelope([]);

  before(() => {
    db = openDatabase(":memory:");
    audit = new InMemoryAuditLog(500);
    store = new MemoryStoreService(db, audit);
  });

  it("emits exactly one waz.chat.route entry per call and never stores the prompt body", async () => {
    const provider = new ScriptedLlmProvider(JSON.stringify({ intent: "none" }));
    const router = new ChatRouterService({
      config: baseConfig(),
      provider,
      audit,
      google: stubGoogle(calendar),
      memoryStore: store,
    });
    const beforeCount = audit.list({ limit: 1_000 }).entries.length;
    const secretPrompt = "this prompt body must never appear in audit";
    await router.route({ prompt: secretPrompt, model: "m", timeoutMs: 1_000 });
    const after = audit.list({ limit: 1_000 }).entries;
    const routeEntries = after.filter((e) => e.actionClass === "waz.chat.route");
    assert.equal(routeEntries.length - beforeCount, 1, "expected exactly one new waz.chat.route entry");
    const detail = (routeEntries[0]?.detail ?? {}) as Record<string, unknown>;
    assert.equal(typeof detail.promptChars, "number");
    assert.equal(detail.promptChars, secretPrompt.length);
    // Hard rule: the user prompt body is never persisted in the
    // audit entry. Verify by stringifying the entire detail object.
    const flat = JSON.stringify(routeEntries[0]);
    assert.equal(flat.includes(secretPrompt), false, "prompt body must not appear in audit");
  });
});
