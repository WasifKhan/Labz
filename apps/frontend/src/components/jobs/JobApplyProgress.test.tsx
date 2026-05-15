// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ApplicationProgressStep } from "@waz/contracts";

import { JobApplyProgress } from "./JobApplyProgress";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Tests for the shared apply progress strip. Verifies the compact
 * (rail) and expanded (focus) variants, plus the headline copy for
 * each terminal status.
 */

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function makeSteps(): ApplicationProgressStep[] {
  return [
    { stage: "preparing", label: "Opening application", status: "done", at: "2026-05-14T00:00:00Z" },
    { stage: "resolving_resume", label: "Attaching resume", status: "done", at: "2026-05-14T00:00:00Z" },
    { stage: "packaging", label: "Filling form", status: "active", at: "2026-05-14T00:00:00Z" },
    { stage: "submitting", label: "Sending application", status: "pending", at: "2026-05-14T00:00:00Z" },
  ];
}

describe("JobApplyProgress", () => {
  it("renders nothing for available status", () => {
    act(() => {
      root.render(<JobApplyProgress status="available" steps={[]} />);
    });
    expect(container.textContent ?? "").toBe("");
  });

  it("compact mode shows the active step label with ellipsis", () => {
    act(() => {
      root.render(<JobApplyProgress status="applying" steps={makeSteps()} compact />);
    });
    expect(container.textContent ?? "").toContain("Filling form…");
  });

  it("compact mode renders the failed copy", () => {
    act(() => {
      root.render(
        <JobApplyProgress
          status="failed"
          steps={[]}
          reason="upstream timeout"
          compact
        />,
      );
    });
    const txt = container.textContent ?? "";
    expect(txt).toContain("Application failed");
    expect(txt).toContain("upstream timeout");
  });

  it("compact mode renders applied copy WITHOUT a reason annotation", () => {
    act(() => {
      root.render(
        <JobApplyProgress
          status="applied"
          steps={[]}
          reason="staged"
          compact
        />,
      );
    });
    const txt = container.textContent ?? "";
    expect(txt).toContain("Application submitted");
    expect(txt).not.toContain("staged");
  });

  it("non-compact mode renders one list item per step", () => {
    act(() => {
      root.render(
        <JobApplyProgress status="applying" steps={makeSteps()} compact={false} />,
      );
    });
    const items = container.querySelectorAll(".apply-progress-step");
    expect(items.length).toBe(4);
    expect(items[2]?.classList.contains("apply-progress-active")).toBe(true);
  });

  it("non-compact mode falls back to headline when steps are empty", () => {
    act(() => {
      root.render(
        <JobApplyProgress
          status="needs_user_review"
          steps={[]}
          compact={false}
        />,
      );
    });
    expect(container.textContent ?? "").toContain("Needs review");
  });
});
