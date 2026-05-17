// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createElement } from "react";

import { useWakeupGreeting } from "./useWakeupGreeting";
import type { WakeupGreeting } from "../util/greeting";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// ---- fetch harness -----------------------------------------------------
//
// The hook calls four endpoints. We script each call's response and
// optional delay so tests can exercise: all-resolve-fast, slow-fetch-
// races-timeout, and individual-failures.

type Scripted = {
  match: RegExp;
  status?: number;
  body: unknown;
  delayMs?: number;
};

let scripted: Scripted[] = [];
let originalFetch: typeof fetch | undefined;

function installFetch() {
  originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const hit = scripted.find((s) => s.match.test(url));
    if (!hit) {
      return Promise.reject(new Error(`unscripted fetch: ${url}`));
    }
    return new Promise((resolve) => {
      const respond = () => {
        if (hit.status && hit.status >= 400) {
          // Empty error envelope keeps the api.ts parser happy.
          resolve(
            new Response(JSON.stringify({ error: { message: "x" } }), {
              status: hit.status,
              headers: { "Content-Type": "application/json" },
            }),
          );
        } else {
          resolve(
            new Response(JSON.stringify(hit.body), {
              status: hit.status ?? 200,
              headers: { "Content-Type": "application/json" },
            }),
          );
        }
      };
      if (hit.delayMs && hit.delayMs > 0) {
        setTimeout(respond, hit.delayMs);
      } else {
        respond();
      }
    });
  }) as typeof fetch;
}

function restoreFetch() {
  if (originalFetch) globalThis.fetch = originalFetch;
}

// ---- React harness -----------------------------------------------------

let container: HTMLElement;
let root: Root;

function HookHost(props: {
  onChange: (g: WakeupGreeting | null) => void;
  options: Parameters<typeof useWakeupGreeting>[0];
}) {
  const g = useWakeupGreeting(props.options);
  props.onChange(g);
  return null;
}

function renderHook(
  options: Parameters<typeof useWakeupGreeting>[0],
): { values: Array<WakeupGreeting | null> } {
  const values: Array<WakeupGreeting | null> = [];
  act(() => {
    root.render(
      createElement(HookHost, {
        options,
        onChange: (g) => values.push(g),
      }),
    );
  });
  return { values };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  scripted = [];
  installFetch();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  restoreFetch();
  vi.useRealTimers();
});

// ---- Fixtures ---------------------------------------------------------

function scriptAll(opts: {
  gmail?: { unread: number; delayMs?: number };
  calendar?: { title: string; startsAt: string; delayMs?: number } | null;
  jobs?: { count: number; delayMs?: number };
  approvals?: { count: number; delayMs?: number };
} = {}) {
  const gmailItems = Array.from({ length: opts.gmail?.unread ?? 0 }, (_, i) => ({
    id: `m${i}`,
    threadId: `t${i}`,
    fromName: "x",
    fromAddress: "x@x",
    subject: "x",
    snippet: "x",
    receivedAt: "2026-05-14T08:00:00Z",
    unread: true,
  }));
  scripted.push({
    match: /\/api\/google\/gmail\/recent/,
    body: {
      state: "connected",
      items: gmailItems,
      fetchedAt: "2026-05-14T08:00:00Z",
      scope: "gmail.readonly",
      auditId: "a1",
    },
    delayMs: opts.gmail?.delayMs,
  });
  const calendarItems = opts.calendar
    ? [
        {
          id: "e1",
          summary: opts.calendar.title,
          start: opts.calendar.startsAt,
          end: opts.calendar.startsAt,
          allDay: false,
          locationPreview: "",
          hasAttendees: false,
        },
      ]
    : [];
  scripted.push({
    match: /\/api\/google\/calendar\/upcoming/,
    body: {
      state: "connected",
      items: calendarItems,
      fetchedAt: "2026-05-14T08:00:00Z",
      scope: "calendar.readonly",
      auditId: "a2",
    },
    delayMs: opts.calendar?.delayMs,
  });
  scripted.push({
    match: /\/api\/jobs\/available/,
    body: {
      jobs: Array.from({ length: opts.jobs?.count ?? 0 }, (_, i) => ({
        id: `j${i}`,
      })),
      liveFetchUsed: false,
      providers: [],
      discoveredCount: opts.jobs?.count ?? 0,
      appliedCount: 0,
      dismissedCount: 0,
      standingRuleSuppressedCount: 0,
      timestamp: "2026-05-14T08:00:00Z",
    },
    delayMs: opts.jobs?.delayMs,
  });
  scripted.push({
    match: /\/api\/approvals\/pending/,
    body: {
      approvals: Array.from(
        { length: opts.approvals?.count ?? 0 },
        (_, i) => ({ id: `ap${i}` }),
      ),
      timestamp: "2026-05-14T08:00:00Z",
    },
    delayMs: opts.approvals?.delayMs,
  });
}

// ---- Tests ------------------------------------------------------------

describe("useWakeupGreeting", () => {
  it("returns null on the first render", () => {
    scriptAll();
    const { values } = renderHook({ userName: "Wasif", maxWaitMs: 50 });
    expect(values[0]).toBeNull();
  });

  it("commits immediately with skipFetches", async () => {
    const { values } = renderHook({
      userName: "Wasif",
      skipFetches: true,
      maxWaitMs: 1000,
    });
    await act(async () => {
      await Promise.resolve();
    });
    const last = values[values.length - 1];
    expect(last).not.toBeNull();
    expect(last!.message).toMatch(/Wasif/);
  });

  it("uses fetched app-state to produce an app-state greeting", async () => {
    scriptAll({
      gmail: { unread: 4 },
      jobs: { count: 0 },
      approvals: { count: 0 },
      calendar: null,
    });
    const { values } = renderHook({ userName: "Wasif", maxWaitMs: 1000 });
    // Let fetches resolve.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20);
      await Promise.resolve();
      await Promise.resolve();
    });
    const last = values[values.length - 1];
    expect(last).not.toBeNull();
    // The picker is weighted; we tolerate either app-state or a
    // sibling category, but if app-state wins it should reference
    // the unread count.
    if (last!.category === "app-state") {
      expect(last!.message).toMatch(/4 unread/);
    }
    expect(last!.debug.hadAppState).toBe(true);
  });

  it("commits after the timeout when every fetch is slow", async () => {
    scriptAll({
      gmail: { unread: 0, delayMs: 5000 },
      calendar: null,
      jobs: { count: 0, delayMs: 5000 },
      approvals: { count: 0, delayMs: 5000 },
    });
    // Override calendar with a slow version (scriptAll(null) sets it
    // fast).
    scripted = scripted.filter((s) => !s.match.test("/api/google/calendar/upcoming"));
    scripted.push({
      match: /\/api\/google\/calendar\/upcoming/,
      body: {
        state: "connected",
        items: [],
        fetchedAt: "x",
        scope: "x",
        auditId: "x",
      },
      delayMs: 5000,
    });
    const { values } = renderHook({ userName: "Wasif", maxWaitMs: 100 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
      await Promise.resolve();
    });
    const last = values[values.length - 1];
    expect(last).not.toBeNull();
    // None of the fetches resolved before the timeout, so no fields
    // were set.
    expect(last!.debug.hadAppState).toBe(false);
  });

  it("never produces a current-context line on its own (no provider)", async () => {
    scriptAll({ gmail: { unread: 1 }, jobs: { count: 1 }, approvals: { count: 1 } });
    for (let i = 0; i < 10; i++) {
      const r = createRoot(document.createElement("div"));
      const local: Array<WakeupGreeting | null> = [];
      act(() => {
        r.render(
          createElement(HookHost, {
            options: { userName: "Wasif", maxWaitMs: 50 },
            onChange: (g) => local.push(g),
          }),
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(80);
        await Promise.resolve();
      });
      const last = local[local.length - 1];
      if (last) {
        expect(last.debug.hadCurrentContext).toBe(false);
        expect(last.category).not.toBe("current-context");
      }
      act(() => r.unmount());
    }
  });

  it("swallows fetch errors without blocking the greeting", async () => {
    scripted.push({
      match: /\/api\/google\/gmail\/recent/,
      status: 500,
      body: {},
    });
    scripted.push({
      match: /\/api\/google\/calendar\/upcoming/,
      status: 500,
      body: {},
    });
    scripted.push({
      match: /\/api\/jobs\/available/,
      status: 500,
      body: {},
    });
    scripted.push({
      match: /\/api\/approvals\/pending/,
      status: 500,
      body: {},
    });
    const { values } = renderHook({ userName: "Wasif", maxWaitMs: 1000 });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const last = values[values.length - 1];
    expect(last).not.toBeNull();
    expect(last!.message).toMatch(/Wasif/);
  });
});
