// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type {
  HealthSummaryResponse,
  PhoneSummaryResponse,
  SocialSummaryResponse,
} from "@labz/contracts";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Render tests for the new home-page modules: PhoneModule,
 * HealthModule, SocialModule. The tests assert the same invariants
 * the other rail-module tests do:
 *
 *   1. "Not configured" copy appears when the provider is `"none"`.
 *   2. Mock providers render their data and the "mock" pill.
 *   3. Each module exposes the rail-module chrome the layout grid
 *      expects (so the home-page CSS can lay them out predictably).
 */

vi.mock("../../lib/api", () => ({
  api: {
    phone: { summary: vi.fn() },
    healthMetrics: { summary: vi.fn() },
    social: { summary: vi.fn() },
  },
  errorMessage: (e: unknown) => ({ message: String((e as Error)?.message ?? e) }),
}));

// `useFocus` needs a FocusProvider in tests; the unit tests for
// other modules wrap each render in <FocusProvider> via the helper
// below.
import { FocusProvider } from "../focus/context";
import { CommandProvider } from "../command/context";
import { PhoneModule } from "./phone/PhoneModule";
import { HealthModule } from "./health/HealthModule";
import { SocialModule } from "./social/SocialModule";
import { api } from "../../lib/api";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

function flush() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function renderWithProviders(node: React.ReactNode) {
  act(() => {
    root.render(
      <FocusProvider>
        <CommandProvider>{node}</CommandProvider>
      </FocusProvider>,
    );
  });
}

// -------------- PhoneModule --------------

describe("PhoneModule", () => {
  it("shows the 'not set up' badge when provider is 'none'", async () => {
    const reply: PhoneSummaryResponse = {
      status: {
        provider: "none",
        displayName: "No phone provider",
        connected: false,
        lastSyncAt: null,
        permissions: [],
        note: "Set LABZ_SMS_PROVIDER to enable.",
      },
      summary: null,
      timestamp: new Date().toISOString(),
    };
    (api.phone.summary as ReturnType<typeof vi.fn>).mockResolvedValue(reply);
    renderWithProviders(<PhoneModule />);
    await act(async () => {
      await flush();
    });
    const badge = container.querySelector(".rail-module-badge.state-not-configured");
    expect(badge).not.toBeNull();
    expect(container.textContent).toMatch(/LABZ_SMS_PROVIDER/);
  });

  it("renders the mock summary with unread + battery details", async () => {
    const reply: PhoneSummaryResponse = {
      status: {
        provider: "mock",
        displayName: "Labz Mock Phone",
        connected: true,
        lastSyncAt: new Date().toISOString(),
        permissions: [],
        note: "mock fixtures",
      },
      summary: {
        unreadCount: 2,
        lastMessage: {
          id: "m1",
          direction: "incoming",
          contact: { displayName: "Sara", phoneNumberMasked: "•••• 1234" },
          bodyPreview: "Quick check",
          truncated: false,
          receivedAt: new Date().toISOString(),
          read: false,
        },
        device: {
          batteryPercent: 72,
          batteryState: "discharging",
          doNotDisturb: false,
          lastSeenAt: new Date().toISOString(),
        },
        location: {
          coarseLabel: "Home neighbourhood",
          capturedAt: new Date().toISOString(),
        },
      },
      timestamp: new Date().toISOString(),
    };
    (api.phone.summary as ReturnType<typeof vi.fn>).mockResolvedValue(reply);
    renderWithProviders(<PhoneModule />);
    await act(async () => {
      await flush();
    });
    expect(container.textContent).toMatch(/mock/i);
    expect(container.textContent).toMatch(/Home neighbourhood/);
    expect(container.textContent).toMatch(/72%/);
    expect(container.textContent).toMatch(/Sara/);
  });
});

// -------------- HealthModule --------------

describe("HealthModule", () => {
  it("shows the 'not set up' badge when provider is 'none'", async () => {
    const reply: HealthSummaryResponse = {
      status: {
        provider: "none",
        displayName: "No health provider",
        connected: false,
        lastSyncAt: null,
        permissions: [],
        note: "Set LABZ_HEALTH_PROVIDER to enable.",
      },
      summary: null,
      timestamp: new Date().toISOString(),
    };
    (api.healthMetrics.summary as ReturnType<typeof vi.fn>).mockResolvedValue(reply);
    renderWithProviders(<HealthModule />);
    await act(async () => {
      await flush();
    });
    const badge = container.querySelector(".rail-module-badge.state-not-configured");
    expect(badge).not.toBeNull();
    expect(container.textContent).toMatch(/LABZ_HEALTH_PROVIDER/);
  });

  it("renders mock summary with HR, sleep, steps", async () => {
    const reply: HealthSummaryResponse = {
      status: {
        provider: "mock",
        displayName: "Labz Mock Health",
        connected: true,
        lastSyncAt: new Date().toISOString(),
        permissions: [],
        note: "mock",
      },
      summary: {
        heart: { current: 68, restingBpm: 58, averageBpm: 71, hrvMs: 48, asOf: null },
        sleep: {
          totalMinutes: 488,
          qualityScore: 82,
          stages: [],
          startedAt: null,
          endedAt: null,
        },
        activity: {
          steps: 7423,
          activeKcal: 412,
          distanceMeters: 5520,
          activeMinutes: 38,
          asOf: null,
        },
        highlight: "Steady week.",
      },
      timestamp: new Date().toISOString(),
    };
    (api.healthMetrics.summary as ReturnType<typeof vi.fn>).mockResolvedValue(reply);
    renderWithProviders(<HealthModule />);
    await act(async () => {
      await flush();
    });
    expect(container.textContent).toMatch(/68 bpm/);
    expect(container.textContent).toMatch(/8h 8m/);
    expect(container.textContent).toMatch(/7,423/);
  });
});

// -------------- SocialModule --------------

describe("SocialModule", () => {
  it("renders one row per platform", async () => {
    const reply: SocialSummaryResponse = {
      summaries: [
        {
          platform: "instagram",
          handle: "labeeb.builds",
          highlight: "Morning espresso…",
          followers: 2104,
          unreadMessages: null,
          isConnected: true,
        },
        {
          platform: "x",
          handle: "labeebkhan",
          highlight: null,
          followers: 871,
          unreadMessages: 2,
          isConnected: true,
        },
        {
          platform: "youtube",
          handle: null,
          highlight: null,
          followers: null,
          unreadMessages: null,
          isConnected: false,
        },
      ],
      statuses: [],
      timestamp: new Date().toISOString(),
    };
    (api.social.summary as ReturnType<typeof vi.fn>).mockResolvedValue(reply);
    renderWithProviders(<SocialModule />);
    await act(async () => {
      await flush();
    });
    expect(container.textContent).toMatch(/Instagram/);
    expect(container.textContent).toMatch(/labeebkhan/);
    expect(container.textContent).toMatch(/YouTube/);
    // YouTube row marked "set up" because isConnected is false.
    const setupChip = Array.from(
      container.querySelectorAll(".rail-module-badge"),
    ).find((el) => el.textContent === "set up");
    expect(setupChip).toBeTruthy();
  });
});
