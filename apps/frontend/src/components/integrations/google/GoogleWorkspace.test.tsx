// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { GoogleStatusResponse } from "@labz/contracts";

import { CommandProvider } from "../../command/context";
import { FocusProvider, useFocus } from "../../focus/context";
import {
  GoogleRails,
  InboxRefreshProvider,
  useInboxRefresh,
} from "./GoogleWorkspace";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Tests for the Inbox tabs (All / Unread), the inbox-refresh
 * context, and the unread-count badge.
 *
 * Implements these inbox UX guarantees:
 *
 *  - Default tab is Unread, with automatic fallback to All when the
 *    first Unread fetch returns zero items.
 *  - Tab switching changes the upstream Gmail query (`unread=1`).
 *  - Unread tab carries a numeric badge that reflects a separate
 *    count-only fetch so the count stays visible on the All tab.
 *  - Roving tabindex + ArrowLeft / ArrowRight + Home / End keyboard
 *    navigation between tabs.
 *  - A `requestRefresh()` call (e.g. from GmailMessageRenderer after
 *    a confirmed send) refetches both the inbox list and the count.
 *
 * The global `fetch` is stubbed with a per-request responder so each
 * test can shape the inbox / unread responses independently.
 */

interface FetchScenario {
  /** Items for the `all` (non-unread) inbox call. */
  allItems: number;
  /** Items for the `unread=1` inbox call. */
  unreadItems: number;
}

let container: HTMLElement;
let root: Root;
let fetchCalls: string[];
let originalFetch: typeof fetch;
let scenario: FetchScenario;

function makeItems(n: number): Array<Record<string, unknown>> {
  return Array.from({ length: n }, (_, i) => ({
    id: `m-${i}`,
    threadId: `t-${i}`,
    fromName: `Sender ${i}`,
    fromAddress: `sender${i}@example.test`,
    subject: `Subject ${i}`,
    snippet: `Snippet ${i}`,
    receivedAt: new Date(Date.now() - i * 60_000).toISOString(),
    unread: true,
  }));
}

function inboxResponse(itemCount: number): Response {
  return new Response(
    JSON.stringify({
      state: "connected",
      items: makeItems(itemCount),
      fetchedAt: new Date().toISOString(),
      scope: "https://www.googleapis.com/auth/gmail.modify",
      auditId: `aud-${itemCount}`,
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchCalls = [];
  scenario = { allItems: 0, unreadItems: 0 };
  originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    fetchCalls.push(url);
    if (url.startsWith("/api/google/gmail/recent")) {
      const isUnread = url.includes("unread=1");
      const n = isUnread ? scenario.unreadItems : scenario.allItems;
      return Promise.resolve(inboxResponse(n));
    }
    // Mark-as-read endpoint. The scenario can override the response via
    // `markReadResponder`; default is a successful "Marked as read".
    if (/\/api\/google\/gmail\/message\/.+\/mark-read/.test(url)) {
      const responder = (scenario as unknown as {
        markReadResponder?: (url: string) => Response;
      }).markReadResponder;
      if (responder) return Promise.resolve(responder(url));
      const id = decodeURIComponent(
        url.match(/\/api\/google\/gmail\/message\/([^/]+)\/mark-read/)![1]!,
      );
      return Promise.resolve(
        new Response(
          JSON.stringify({
            state: "connected",
            messageId: id,
            labelIds: ["INBOX"],
            stillUnread: false,
            auditId: "aud-mark",
            reason: "Marked as read.",
            timestamp: new Date().toISOString(),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    // Calendar / Drive — return empty connected envelopes.
    return Promise.resolve(
      new Response(
        JSON.stringify({
          state: "connected",
          items: [],
          fetchedAt: new Date().toISOString(),
          scope: "scope",
          auditId: "aud-x",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
  }) as unknown as typeof fetch;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  globalThis.fetch = originalFetch;
});

function connectedStatus(): { state: "ok"; value: GoogleStatusResponse } {
  return {
    state: "ok",
    value: {
      state: "connected",
      reason: "Connected.",
      scopes: ["https://www.googleapis.com/auth/gmail.modify"],
      requestedScopes: [],
      surfaces: [],
      identity: { email: "labeeb@tilt.app", displayName: "Labeeb" },
      connectedAt: new Date().toISOString(),
      timestamp: new Date().toISOString(),
    },
  };
}

async function flush() {
  // Two microtask flushes: one to resolve the in-flight fetch, the
  // next to let React commit the state update it triggered. Three
  // for safety when an auto-fallback chains a second fetch.
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function renderRails() {
  act(() => {
    root.render(
      <FocusProvider>
        <CommandProvider>
          <InboxRefreshProvider>
            <GoogleRails status={connectedStatus()} />
          </InboxRefreshProvider>
        </CommandProvider>
      </FocusProvider>,
    );
  });
}

function activeTab(): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>(
    "[role='tab'][aria-selected='true']",
  );
}
function tabByLabel(label: string): HTMLButtonElement {
  const tab = Array.from(
    container.querySelectorAll<HTMLButtonElement>("[role='tab']"),
  ).find((b) => (b.textContent ?? "").includes(label));
  if (!tab) throw new Error(`tab with label ${label} not found`);
  return tab;
}

describe("GoogleRails — default tab + auto-fallback", () => {
  it("starts on Unread and stays there when Unread has items", async () => {
    scenario = { allItems: 4, unreadItems: 3 };
    renderRails();
    await flush();
    const active = activeTab();
    expect(active).not.toBeNull();
    expect(active!.textContent ?? "").toContain("Unread");
    // The first display-fetch call must be unread=1.
    const inboxCalls = fetchCalls.filter((u) =>
      u.startsWith("/api/google/gmail/recent"),
    );
    expect(inboxCalls.length).toBeGreaterThanOrEqual(1);
    expect(inboxCalls[0]).toContain("unread=1");
  });

  it("falls back to All when the first Unread fetch returns zero items", async () => {
    scenario = { allItems: 5, unreadItems: 0 };
    renderRails();
    await flush();
    const active = activeTab();
    expect(active).not.toBeNull();
    expect(active!.textContent ?? "").toContain("All");
    // Should have fired at least two display fetches: one unread,
    // one all. (Plus the standalone unread-count fetch.)
    const inboxCalls = fetchCalls.filter((u) =>
      u.startsWith("/api/google/gmail/recent"),
    );
    const unreadDisplay = inboxCalls.filter((u) => u.includes("unread=1"));
    const allDisplay = inboxCalls.filter((u) => !u.includes("unread=1"));
    expect(unreadDisplay.length).toBeGreaterThanOrEqual(1);
    expect(allDisplay.length).toBeGreaterThanOrEqual(1);
  });
});

describe("GoogleRails — tab interactions", () => {
  it("issues a fresh All-mode fetch when the user clicks the All tab", async () => {
    scenario = { allItems: 4, unreadItems: 3 };
    renderRails();
    await flush();
    const before = fetchCalls.length;
    act(() => {
      tabByLabel("All").click();
    });
    await flush();
    const newCalls = fetchCalls.slice(before);
    const allDisplay = newCalls.find(
      (u) =>
        u.startsWith("/api/google/gmail/recent") && !u.includes("unread=1"),
    );
    expect(allDisplay).toBeTruthy();
  });

  it("renders the unread-specific empty state when Unread has zero items", async () => {
    scenario = { allItems: 4, unreadItems: 0 };
    renderRails();
    await flush();
    // After auto-fallback we're on All; click back to Unread to see
    // the empty state explicitly.
    act(() => {
      tabByLabel("Unread").click();
    });
    await flush();
    const muted = container.querySelector(".gw-list-msg.muted");
    expect(muted?.textContent).toMatch(/No unread messages/i);
  });
});

describe("GoogleRails — Unread badge", () => {
  it("shows the unread count next to the Unread tab", async () => {
    scenario = { allItems: 4, unreadItems: 3 };
    renderRails();
    await flush();
    const badge = container.querySelector(".rail-tab-count");
    expect(badge).not.toBeNull();
    expect(badge!.textContent).toBe("3");
  });

  it("hides the badge when there are zero unread", async () => {
    scenario = { allItems: 5, unreadItems: 0 };
    renderRails();
    await flush();
    const badge = container.querySelector(".rail-tab-count");
    expect(badge).toBeNull();
  });

  it("renders '10+' when the unread count saturates the per-call cap", async () => {
    scenario = { allItems: 4, unreadItems: 10 };
    renderRails();
    await flush();
    const badge = container.querySelector(".rail-tab-count");
    expect(badge?.textContent).toBe("10+");
  });
});

describe("GoogleRails — keyboard navigation", () => {
  it("ArrowRight moves selection from All to Unread (and refocuses)", async () => {
    scenario = { allItems: 5, unreadItems: 0 };
    renderRails();
    await flush();
    // Post auto-fallback we're on the All tab.
    const allTab = tabByLabel("All");
    expect(allTab.getAttribute("aria-selected")).toBe("true");
    expect(allTab.tabIndex).toBe(0);
    expect(tabByLabel("Unread").tabIndex).toBe(-1);
    allTab.focus();
    act(() => {
      allTab.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    await flush();
    const unread = tabByLabel("Unread");
    expect(unread.getAttribute("aria-selected")).toBe("true");
    expect(unread.tabIndex).toBe(0);
    expect(document.activeElement).toBe(unread);
  });

  it("ArrowLeft wraps from All back to Unread", async () => {
    scenario = { allItems: 5, unreadItems: 0 };
    renderRails();
    await flush();
    const allTab = tabByLabel("All");
    allTab.focus();
    act(() => {
      allTab.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      );
    });
    await flush();
    expect(tabByLabel("Unread").getAttribute("aria-selected")).toBe("true");
  });

  it("Home / End jump to the first / last tab", async () => {
    scenario = { allItems: 4, unreadItems: 3 };
    renderRails();
    await flush();
    // Initial active = Unread (index 1). Home should jump to All (index 0).
    const unread = tabByLabel("Unread");
    expect(unread.getAttribute("aria-selected")).toBe("true");
    unread.focus();
    act(() => {
      unread.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
      );
    });
    await flush();
    expect(tabByLabel("All").getAttribute("aria-selected")).toBe("true");
    act(() => {
      tabByLabel("All").dispatchEvent(
        new KeyboardEvent("keydown", { key: "End", bubbles: true }),
      );
    });
    await flush();
    expect(tabByLabel("Unread").getAttribute("aria-selected")).toBe("true");
  });
});

describe("GoogleRails — mark-as-read inline action", () => {
  it("renders a per-row mark-read button only on unread rows", async () => {
    scenario = { allItems: 4, unreadItems: 3 };
    renderRails();
    await flush();
    // All three unread rows must carry the mark-read button.
    const buttons = container.querySelectorAll<HTMLButtonElement>(
      ".gw-row-mark-read",
    );
    expect(buttons.length).toBe(3);
  });

  it("optimistically flips the row to read styling on click", async () => {
    scenario = { allItems: 4, unreadItems: 2 };
    renderRails();
    await flush();
    const row = container.querySelector<HTMLDivElement>(
      "[role='button'].gw-row",
    );
    expect(row).not.toBeNull();
    // Unread styling must be present before the click.
    expect(row!.querySelector(".gw-from-unread")).not.toBeNull();
    const button = row!.querySelector<HTMLButtonElement>(
      ".gw-row-mark-read",
    );
    expect(button).not.toBeNull();
    act(() => {
      button!.click();
    });
    // Immediately after click — before the fetch resolves — the row
    // must already have lost the unread styling (optimistic flip).
    expect(row!.querySelector(".gw-from-unread")).toBeNull();
    await flush();
    // The mark-read button is gone now that the row is no longer
    // unread, and the fetch was issued.
    const markCalls = fetchCalls.filter((u) =>
      u.includes("/mark-read"),
    );
    expect(markCalls.length).toBeGreaterThanOrEqual(1);
  });

  it("rolls back the optimistic flip and surfaces an inline error on failure", async () => {
    scenario = {
      allItems: 4,
      unreadItems: 2,
    };
    // Override the responder so the mark-read call fails with a 500.
    (scenario as unknown as {
      markReadResponder?: (url: string) => Response;
    }).markReadResponder = (_url) =>
      new Response(
        JSON.stringify({
          error: { code: "upstream_error", message: "Gmail unavailable." },
        }),
        { status: 500, headers: { "content-type": "application/json" } },
      );
    renderRails();
    await flush();
    const row = container.querySelector<HTMLDivElement>(
      "[role='button'].gw-row",
    );
    const button = row!.querySelector<HTMLButtonElement>(
      ".gw-row-mark-read",
    );
    act(() => {
      button!.click();
    });
    await flush();
    // After the failure, the row must be unread again AND show the
    // inline error message so the user knows what happened.
    expect(row!.querySelector(".gw-from-unread")).not.toBeNull();
    const err = container.querySelector(".gw-row-mark-err");
    expect(err).not.toBeNull();
    expect(err!.textContent).toMatch(/Gmail unavailable/i);
  });

  it("does not trigger the row-select handler when the mark-read button is clicked", async () => {
    scenario = { allItems: 4, unreadItems: 1 };
    renderRails();
    await flush();
    const row = container.querySelector<HTMLDivElement>(
      "[role='button'].gw-row",
    );
    const button = row!.querySelector<HTMLButtonElement>(
      ".gw-row-mark-read",
    );
    // The Focus context starts as null; if propagation reached the row
    // wrapper, it would set a focus selection of kind gmail-message
    // and add the gw-row-active class. We verify it stays off.
    act(() => {
      button!.click();
    });
    await flush();
    expect(row!.classList.contains("gw-row-active")).toBe(false);
  });
});

describe("GoogleRails — compose entry point", () => {
  it("renders a Compose button in the Inbox header when connected", async () => {
    scenario = { allItems: 4, unreadItems: 3 };
    renderRails();
    await flush();
    const compose = container.querySelector<HTMLButtonElement>(".rail-compose");
    expect(compose).not.toBeNull();
    expect(compose!.disabled).toBe(false);
  });

  it("opens the gmail-compose focus selection when clicked", async () => {
    scenario = { allItems: 4, unreadItems: 3 };
    let focusValue: ReturnType<typeof useFocus> | null = null;
    function FocusProbe() {
      focusValue = useFocus();
      return null;
    }
    act(() => {
      root.render(
        <FocusProvider>
          <CommandProvider>
            <InboxRefreshProvider>
              <GoogleRails status={connectedStatus()} />
              <FocusProbe />
            </InboxRefreshProvider>
          </CommandProvider>
        </FocusProvider>,
      );
    });
    await flush();
    const compose = container.querySelector<HTMLButtonElement>(".rail-compose");
    expect(compose).not.toBeNull();
    act(() => {
      compose!.click();
    });
    await flush();
    expect(focusValue).not.toBeNull();
    expect(focusValue!.focus).toEqual({ kind: "gmail-compose", id: "new" });
  });

  it("disables Compose when Google is not connected", async () => {
    scenario = { allItems: 0, unreadItems: 0 };
    const disconnectedStatus = {
      state: "ok" as const,
      value: {
        state: "disconnected" as const,
        reason: "Google is not connected.",
        scopes: [],
        requestedScopes: [],
        surfaces: [],
        identity: null,
        connectedAt: null,
        timestamp: new Date().toISOString(),
      },
    };
    act(() => {
      root.render(
        <FocusProvider>
          <CommandProvider>
            <InboxRefreshProvider>
              <GoogleRails status={disconnectedStatus} />
            </InboxRefreshProvider>
          </CommandProvider>
        </FocusProvider>,
      );
    });
    await flush();
    const compose = container.querySelector<HTMLButtonElement>(".rail-compose");
    expect(compose).not.toBeNull();
    expect(compose!.disabled).toBe(true);
    expect(compose!.getAttribute("aria-disabled")).toBe("true");
    expect(compose!.title).toMatch(/Connect Google/);
  });
});

describe("GoogleRails — inbox refresh signal", () => {
  it("re-fetches the inbox list AND the unread-count when requestRefresh is invoked", async () => {
    scenario = { allItems: 4, unreadItems: 3 };
    let triggerRefresh: (() => void) | null = null;
    function RefreshProbe() {
      const { requestRefresh } = useInboxRefresh();
      triggerRefresh = requestRefresh;
      return null;
    }
    act(() => {
      root.render(
        <FocusProvider>
          <CommandProvider>
            <InboxRefreshProvider>
              <GoogleRails status={connectedStatus()} />
              <RefreshProbe />
            </InboxRefreshProvider>
          </CommandProvider>
        </FocusProvider>,
      );
    });
    await flush();
    const before = fetchCalls.filter((u) =>
      u.startsWith("/api/google/gmail/recent"),
    ).length;
    expect(triggerRefresh).toBeTruthy();
    act(() => {
      triggerRefresh!();
    });
    await flush();
    const after = fetchCalls.filter((u) =>
      u.startsWith("/api/google/gmail/recent"),
    ).length;
    // Refresh fires both the display fetch and the standalone count
    // fetch, so we expect at least 2 new gmail/recent calls.
    expect(after - before).toBeGreaterThanOrEqual(2);
  });
});
