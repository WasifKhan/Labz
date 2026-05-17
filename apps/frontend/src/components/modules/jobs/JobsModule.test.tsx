// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type {
  ApplicationRecordsResponse,
  AvailableJobsResponse,
  CanonicalJob,
  JobMatchScore,
  JobSourceRef,
  ScoredCanonicalJob,
} from "@waz/contracts";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Rail-card rendering tests for `JobsModule`. These cover the
 * user-facing invariants from the latest UX pass:
 *
 *   1. Provider names (Greenhouse / Lever / Ashby) are never
 *      rendered on the compact rail card.
 *   2. The historical "Fixture" tag is gone; fixture-only rows are
 *      marked with a single neutral "Sample" pill.
 *   3. A live (non-fixture) row renders no provider marker at all.
 *
 * The module fetches via `lib/api`; we mock that to skip the network.
 */

vi.mock("../../../lib/api", () => ({
  api: {
    jobs: {
      available: vi.fn(),
      applicationRecords: vi.fn(),
      applyCanonical: vi.fn(),
      dismiss: vi.fn(),
      createStandingRule: vi.fn(),
    },
  },
  errorMessage: (e: unknown) => ({ message: String((e as Error)?.message ?? e) }),
}));

const setFocusSpy = vi.fn();
const toggleFocusSpy = vi.fn();

// Provide non-react shims for command + focus contexts so JobsModule
// renders without the full provider tree.
vi.mock("../../command/context", () => ({
  useCommand: () => ({
    registerEntries: () => () => {},
    registerHandlers: () => () => {},
  }),
}));
vi.mock("../../focus/context", () => ({
  useFocus: () => ({
    focus: null,
    setFocus: setFocusSpy,
    clearFocus: () => {},
    toggleFocus: toggleFocusSpy,
  }),
  isFocused: () => false,
}));

import { api } from "../../../lib/api";
import { JobsModule } from "./JobsModule";

const apiMock = vi.mocked(api, true);

function liveSource(provider: "greenhouse" | "lever" | "ashby"): JobSourceRef {
  return {
    provider,
    externalId: `${provider}-ext-1`,
    jobId: `${provider}:ext-1`,
    url: `https://boards.example.com/${provider}/ext-1`,
    fixture: false,
    applyUrl: `https://boards.example.com/${provider}/ext-1`,
    firstSeenAt: "2026-05-14T00:00:00Z",
    lastSeenAt: "2026-05-14T00:00:00Z",
    urlValid: null,
  };
}

function fixtureSource(provider: "greenhouse" | "lever" | "ashby"): JobSourceRef {
  return {
    provider,
    externalId: `${provider}-fix-1`,
    jobId: `${provider}:fix-1`,
    url: `https://jobs.lever.co/invented-org/fix-1`,
    fixture: true,
    applyUrl: null,
    firstSeenAt: "2026-05-14T00:00:00Z",
    lastSeenAt: "2026-05-14T00:00:00Z",
    urlValid: null,
  };
}

function defaultMatch(): JobMatchScore {
  return {
    score: 75,
    tier: "good",
    summary: "Test fixture match.",
    reasons: [],
    concerns: [],
    tags: [],
    compensation: {
      fit: "unknown_salary",
      cadUpperPerYear: null,
      cadMidpointPerYear: null,
      sourceCurrency: null,
      sourcePeriod: "unknown",
      confidence: "unknown_and_unclear",
      reasoning: "Test fixture.",
    },
    location: {
      fit: "remote_acceptable",
      category: "global_remote",
      isRemote: true,
      inGta: false,
      reasoning: "Test fixture.",
    },
    seniorityMatch: 50,
    geographyMatch: 70,
    compensationMatch: 35,
    skillMatch: 50,
    leadershipMatch: 0,
    reasonForInclusion: "Test fixture.",
    reasonForExclusion: null,
  };
}

function makeJob(opts: {
  id?: string;
  title?: string;
  company?: string;
  sources: JobSourceRef[];
}): ScoredCanonicalJob {
  return {
    id: opts.id ?? "cj-1",
    canonicalHash: "deadbeef",
    title: opts.title ?? "Senior Engineer",
    company: opts.company ?? "Test Co",
    location: "Remote",
    remote: true,
    team: null,
    employmentType: null,
    compensation: null,
    summary: "—",
    sources: opts.sources,
    primaryProvider: opts.sources[0]!.provider,
    primaryUrl: opts.sources[0]!.url,
    postedAt: null,
    discoveredAt: "2026-05-14T00:00:00Z",
    updatedAt: "2026-05-14T00:00:00Z",
    match: defaultMatch(),
  };
}

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  // Default: empty records, empty list. Individual tests override.
  apiMock.jobs.available.mockResolvedValue({
    jobs: [],
    liveFetchUsed: false,
    providers: [],
    discoveredCount: 0,
    appliedCount: 0,
    dismissedCount: 0,
    rankRejectedCount: 0,
    standingRuleSuppressedCount: 0,
    timestamp: "2026-05-14T00:00:00Z",
  } satisfies AvailableJobsResponse);
  apiMock.jobs.applicationRecords.mockResolvedValue({
    records: [],
    timestamp: "2026-05-14T00:00:00Z",
  } satisfies ApplicationRecordsResponse);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function renderModule() {
  act(() => {
    root.render(<JobsModule />);
  });
  // Drain the two initial fetches the module fires from useEffect.
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("JobsModule rail card — provider labels are hidden", () => {
  it("requests the healthy target pool and renders every returned eligible job", async () => {
    const jobs = Array.from({ length: 10 }, (_, i) =>
      makeJob({
        id: `cj-${i}`,
        title: `Eligible Role ${i}`,
        company: `Company ${i}`,
        sources: [liveSource("greenhouse")],
      }),
    );
    apiMock.jobs.available.mockResolvedValueOnce({
      jobs,
      liveFetchUsed: true,
      providers: [],
      discoveredCount: 10,
      appliedCount: 0,
      dismissedCount: 0,
      rankRejectedCount: 0,
      standingRuleSuppressedCount: 0,
      targetMinimumJobs: 10,
      timestamp: "2026-05-14T00:00:00Z",
    });

    await renderModule();

    expect(apiMock.jobs.available).toHaveBeenCalledWith(10);
    for (let i = 0; i < 10; i += 1) {
      expect(container.textContent ?? "").toContain(`Eligible Role ${i}`);
    }
    expect(
      container.querySelectorAll(".jobs-rail-card").length,
    ).toBe(10);
  });

  it("explains why the returned eligible pool is below target", async () => {
    apiMock.jobs.available.mockResolvedValueOnce({
      jobs: [
        makeJob({
          id: "cj-low",
          title: "Only Visible Role",
          company: "Low Pool Co",
          sources: [liveSource("lever")],
        }),
      ],
      liveFetchUsed: true,
      providers: [],
      discoveredCount: 12,
      appliedCount: 2,
      dismissedCount: 1,
      rankRejectedCount: 3,
      standingRuleSuppressedCount: 0,
      companyCapSuppressedCount: 5,
      staleSuppressedCount: 0,
      targetMinimumJobs: 10,
      timestamp: "2026-05-14T00:00:00Z",
    });

    await renderModule();

    const txt = container.textContent ?? "";
    expect(txt).toContain("Only Visible Role");
    expect(txt).toContain("Showing 1 eligible job");
    expect(txt).toContain("2 already applied");
    expect(txt).toContain("5 hidden by the company cap");
    expect(txt).toContain("3 rejected by fit filters");
  });

  it("explains an empty eligible pool instead of only saying no jobs", async () => {
    apiMock.jobs.available.mockResolvedValueOnce({
      jobs: [],
      liveFetchUsed: true,
      providers: [],
      discoveredCount: 8,
      appliedCount: 1,
      dismissedCount: 2,
      rankRejectedCount: 4,
      standingRuleSuppressedCount: 1,
      companyCapSuppressedCount: 0,
      staleSuppressedCount: 0,
      targetMinimumJobs: 10,
      timestamp: "2026-05-14T00:00:00Z",
    });

    await renderModule();

    const txt = container.textContent ?? "";
    expect(txt).toContain("Showing 0 eligible jobs");
    expect(txt).toContain("1 already applied");
    expect(txt).toContain("2 dismissed");
    expect(txt).toContain("1 hidden by standing rules");
    expect(txt).toContain("4 rejected by fit filters");
  });

  it("never renders provider names on a fixture-only row", async () => {
    apiMock.jobs.available.mockResolvedValueOnce({
      jobs: [
        makeJob({
          id: "cj-fix",
          title: "Sample Role",
          company: "Briar Systems",
          sources: [fixtureSource("lever")],
        }),
      ],
      liveFetchUsed: false,
      providers: [],
      discoveredCount: 1,
      appliedCount: 0,
      dismissedCount: 0,
      rankRejectedCount: 0,
      standingRuleSuppressedCount: 0,
      timestamp: "2026-05-14T00:00:00Z",
    });
    await renderModule();
    const txt = container.textContent ?? "";
    expect(txt).toContain("Sample Role");
    expect(txt).toContain("Briar Systems");
    expect(txt).toContain("Sample"); // the neutral pill marker
    expect(txt).not.toMatch(/\bLever\b/);
    expect(txt).not.toMatch(/\bGreenhouse\b/);
    expect(txt).not.toMatch(/\bAshby\b/);
    expect(txt).not.toMatch(/\bFixture\b/);
  });

  it("never renders provider names on a live (non-fixture) row", async () => {
    apiMock.jobs.available.mockResolvedValueOnce({
      jobs: [
        makeJob({
          id: "cj-live",
          title: "Real Role",
          company: "Live Co",
          sources: [liveSource("greenhouse")],
        }),
      ],
      liveFetchUsed: true,
      providers: [],
      discoveredCount: 1,
      appliedCount: 0,
      dismissedCount: 0,
      rankRejectedCount: 0,
      standingRuleSuppressedCount: 0,
      timestamp: "2026-05-14T00:00:00Z",
    });
    await renderModule();
    const txt = container.textContent ?? "";
    expect(txt).toContain("Real Role");
    expect(txt).toContain("Live Co");
    expect(txt).not.toMatch(/\bGreenhouse\b/);
    expect(txt).not.toMatch(/\bLever\b/);
    expect(txt).not.toMatch(/\bAshby\b/);
    // No "Sample" pill for a live row.
    expect(txt).not.toContain("Sample");
  });
});

describe("JobsModule rail card — dismiss (X) and history header (ADR-0013)", () => {
  it("renders a dismiss (X) button on each rail card", async () => {
    apiMock.jobs.available.mockResolvedValueOnce({
      jobs: [
        makeJob({
          id: "cj-x",
          title: "Dismissable Role",
          company: "Co",
          sources: [liveSource("lever")],
        }),
      ],
      liveFetchUsed: true,
      providers: [],
      discoveredCount: 1,
      appliedCount: 0,
      dismissedCount: 0,
      rankRejectedCount: 0,
      standingRuleSuppressedCount: 0,
      timestamp: "2026-05-14T00:00:00Z",
    });
    await renderModule();
    const dismiss = container.querySelector<HTMLButtonElement>(
      ".jobs-rail-dismiss",
    );
    expect(dismiss).not.toBeNull();
    expect(dismiss!.getAttribute("aria-label")).toMatch(/not interested/i);
  });

  it("clicking X opens a popover, not an immediate dismiss; Dismiss confirms with reason and optional rule", async () => {
    apiMock.jobs.dismiss.mockResolvedValueOnce({
      dismissal: {
        id: "dj-1",
        canonicalJobId: "cj-x",
        canonicalHash: "deadbeef",
        canonicalJob: null,
        snapshot: {
          title: "Dismissable Role",
          company: "Co",
          location: "Remote",
          primaryUrl: "https://example.com",
        },
        reason: "Wrong stack.",
        dismissedAt: "2026-05-14T00:00:00Z",
      },
      auditId: "a-1",
      timestamp: "2026-05-14T00:00:00Z",
    });
    apiMock.jobs.createStandingRule.mockResolvedValueOnce({
      rule: {
        id: "dr-1",
        kind: "company",
        matchValue: "co",
        displayValue: "Co",
        reason: "Wrong stack.",
        createdAt: "2026-05-14T00:00:00Z",
      },
      created: true,
      auditId: "a-2",
      matchedActiveJobs: 1,
      timestamp: "2026-05-14T00:00:00Z",
    });
    apiMock.jobs.available.mockResolvedValueOnce({
      jobs: [
        makeJob({
          id: "cj-x",
          title: "Dismissable Role",
          company: "Co",
          sources: [liveSource("lever")],
        }),
      ],
      liveFetchUsed: true,
      providers: [],
      discoveredCount: 1,
      appliedCount: 0,
      dismissedCount: 0,
      rankRejectedCount: 0,
      standingRuleSuppressedCount: 0,
      timestamp: "2026-05-14T00:00:00Z",
    });
    await renderModule();

    const dismissBtn = container.querySelector<HTMLButtonElement>(
      ".jobs-rail-dismiss",
    )!;
    await act(async () => {
      dismissBtn.click();
    });
    // Popover opens. No API call yet.
    expect(apiMock.jobs.dismiss).not.toHaveBeenCalled();
    const popover = container.querySelector(".jobs-rail-dismiss-popover");
    expect(popover).not.toBeNull();
    const textarea = popover!.querySelector<HTMLTextAreaElement>(
      ".jobs-rail-dismiss-popover-textarea",
    )!;
    const ruleCheckbox = popover!.querySelector<HTMLInputElement>(
      ".jobs-rail-dismiss-popover-rule input[type=checkbox]",
    )!;
    expect(ruleCheckbox).not.toBeNull();

    await act(async () => {
      // React listens via its synthetic event system; setting .value
      // directly does not fire onChange. Use the property descriptor
      // setter + a bubbling input event so React picks it up.
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!;
      setter.call(textarea, "Wrong stack.");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      ruleCheckbox.click();
    });
    // Confirm.
    const confirm = Array.from(
      popover!.querySelectorAll<HTMLButtonElement>("button"),
    ).find((b) => b.textContent === "Dismiss")!;
    await act(async () => {
      confirm.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(apiMock.jobs.dismiss).toHaveBeenCalledWith("cj-x", {
      reason: "Wrong stack.",
    });
    expect(apiMock.jobs.createStandingRule).toHaveBeenCalledWith({
      kind: "company",
      value: "Co",
      reason: "Wrong stack.",
    });
    expect(toggleFocusSpy).not.toHaveBeenCalled();
    const txt = container.textContent ?? "";
    expect(txt).not.toContain("Dismissable Role");
  });

  it("popover Cancel does not dismiss or create a rule", async () => {
    apiMock.jobs.available.mockResolvedValueOnce({
      jobs: [
        makeJob({
          id: "cj-cancel",
          title: "Keep Me",
          company: "Co",
          sources: [liveSource("lever")],
        }),
      ],
      liveFetchUsed: true,
      providers: [],
      discoveredCount: 1,
      appliedCount: 0,
      dismissedCount: 0,
      rankRejectedCount: 0,
      standingRuleSuppressedCount: 0,
      timestamp: "2026-05-14T00:00:00Z",
    });
    await renderModule();

    const dismissBtn = container.querySelector<HTMLButtonElement>(
      ".jobs-rail-dismiss",
    )!;
    await act(async () => {
      dismissBtn.click();
    });
    const popover = container.querySelector(".jobs-rail-dismiss-popover");
    expect(popover).not.toBeNull();
    const cancel = Array.from(
      popover!.querySelectorAll<HTMLButtonElement>("button"),
    ).find((b) => b.textContent === "Cancel")!;
    await act(async () => {
      cancel.click();
    });
    expect(apiMock.jobs.dismiss).not.toHaveBeenCalled();
    expect(apiMock.jobs.createStandingRule).not.toHaveBeenCalled();
    expect(container.querySelector(".jobs-rail-dismiss-popover")).toBeNull();
    expect((container.textContent ?? "")).toContain("Keep Me");
  });

  it("apply / dismiss buttons do not bubble into the card's open handler, and apply routes focus to the job's Focus Panel detail", async () => {
    apiMock.jobs.applyCanonical.mockResolvedValueOnce({
      record: {
        id: "aa-1",
        canonicalJobId: "cj-x",
        canonicalJob: makeJob({
          id: "cj-x",
          title: "T",
          company: "C",
          sources: [liveSource("lever")],
        }),
        status: "applied",
        statusReason: null,
        package: {} as never,
        approvalId: null,
        idempotencyKey: "apply:cj-x",
        progressSteps: [],
        validation: null,
        createdAt: "2026-05-14T00:00:00Z",
        updatedAt: "2026-05-14T00:00:00Z",
        completedAt: "2026-05-14T00:00:00Z",
      },
      created: true,
      warnings: [],
      reason: "Applied (stub).",
      timestamp: "2026-05-14T00:00:00Z",
    });
    apiMock.jobs.dismiss.mockResolvedValue({
      dismissal: {
        id: "dj-1",
        canonicalJobId: "cj-x",
        canonicalHash: "deadbeef",
        canonicalJob: null,
        snapshot: { title: "T", company: "C", location: "Remote", primaryUrl: "https://example.com" },
        reason: null,
        dismissedAt: "2026-05-14T00:00:00Z",
      },
      auditId: "a-1",
      timestamp: "2026-05-14T00:00:00Z",
    });
    apiMock.jobs.available.mockResolvedValueOnce({
      jobs: [
        makeJob({
          id: "cj-x",
          title: "T",
          company: "C",
          sources: [liveSource("lever")],
        }),
      ],
      liveFetchUsed: true,
      providers: [],
      discoveredCount: 1,
      appliedCount: 0,
      dismissedCount: 0,
      rankRejectedCount: 0,
      standingRuleSuppressedCount: 0,
      timestamp: "2026-05-14T00:00:00Z",
    });
    await renderModule();

    const applyBtn = container.querySelector<HTMLButtonElement>(
      ".jobs-rail-apply",
    )!;
    await act(async () => {
      applyBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    // Apply must NOT call the rail's bubbling open handler (`toggleFocus`),
    // because that handler "closes" focus on a re-click and that's the
    // wrong UX for an Apply.
    expect(toggleFocusSpy).not.toHaveBeenCalled();
    // It MUST, however, focus the job's detail view in the center widget
    // — the apply flow is the workspace, not a rail-only progress strip.
    expect(setFocusSpy).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "job", id: "cj-x" }),
    );
    // The shared apply call still ran.
    expect(apiMock.jobs.applyCanonical).toHaveBeenCalledWith("cj-x", {
      idempotencyKey: "apply:cj-x",
    });
  });

  it("clicking the Jobs header opens the persistent history view", async () => {
    await renderModule();
    const headerBtn = container.querySelector<HTMLButtonElement>(
      ".rail-module-head-button",
    )!;
    expect(headerBtn).not.toBeNull();
    await act(async () => {
      headerBtn.click();
    });
    expect(setFocusSpy).toHaveBeenCalledWith({
      kind: "jobs-history",
      id: "jobs-history",
    });
  });

  it("does not surface applied / failed / needs_user_review rows in the compact rail", async () => {
    // The compact rail is only for actionable new jobs (ADR-0013). The
    // module must not echo persistent rows back into the rail just
    // because the operator acted on them moments ago.
    apiMock.jobs.available.mockResolvedValueOnce({
      jobs: [],
      liveFetchUsed: false,
      providers: [],
      discoveredCount: 0,
      appliedCount: 1,
      dismissedCount: 0,
      rankRejectedCount: 0,
      standingRuleSuppressedCount: 0,
      timestamp: "2026-05-14T00:00:00Z",
    });
    apiMock.jobs.applicationRecords.mockResolvedValueOnce({
      records: [
        {
          id: "aa-applied",
          canonicalJobId: "cj-applied",
          canonicalJob: makeJob({
            id: "cj-applied",
            title: "Already Applied Role",
            company: "PriorCo",
            sources: [liveSource("lever")],
          }),
          status: "applied",
          statusReason: null,
          package: {} as never,
          approvalId: null,
          idempotencyKey: "k",
          progressSteps: [],
          validation: null,
          createdAt: "2026-05-14T00:00:00Z",
          updatedAt: "2026-05-14T00:00:00Z",
          completedAt: "2026-05-14T00:00:00Z",
        },
      ],
      timestamp: "2026-05-14T00:00:00Z",
    });
    await renderModule();
    const txt = container.textContent ?? "";
    expect(txt).not.toContain("Already Applied Role");
  });
});
