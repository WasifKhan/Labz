// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ApplicationRecord } from "@waz/contracts";

import { ApplicationExecutionView } from "./ApplicationExecutionView";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

describe("ApplicationExecutionView", () => {
  it("renders deferred validation as verification-unavailable copy", () => {
    const record = {
      id: "app_1",
      canonicalJobId: "job_1",
      canonicalJob: { id: "job_1" },
      status: "applied",
      statusReason: null,
      package: {},
      approvalId: null,
      idempotencyKey: "idem_1",
      progressSteps: [],
      validation: {
        outcome: "deferred",
        reason: "Gmail confirmation lookup is unavailable.",
        channelsChecked: ["wire-level-submit"],
        evidence: null,
        at: "2026-05-15T00:00:00.000Z",
      },
      createdAt: "2026-05-15T00:00:00.000Z",
      updatedAt: "2026-05-15T00:00:00.000Z",
      completedAt: "2026-05-15T00:00:00.000Z",
    } as unknown as ApplicationRecord;

    act(() => {
      root.render(
        <ApplicationExecutionView
          jobTitle="Product Engineer"
          company="ExampleCo"
          externalUrl={null}
          record={record}
        />,
      );
    });

    const text = container.textContent ?? "";
    expect(text).toContain("Verification unavailable");
    expect(text).toContain("Submission staged · verification unavailable");
    expect(text).not.toContain("Submission deferred");
    expect(text).not.toContain("§12");
  });

  it("surfaces required user actions with the matched blocker selector", () => {
    const record = {
      id: "app_2",
      canonicalJobId: "job_2",
      canonicalJob: { id: "job_2" },
      status: "needs_user_action",
      statusReason: "Google reCAPTCHA challenge detected.",
      package: {},
      approvalId: null,
      idempotencyKey: "idem_2",
      progressSteps: [
        {
          stage: "captcha_blocked",
          label: "Google reCAPTCHA challenge detected.",
          status: "requires_user_input",
          at: "2026-05-15T00:00:00.000Z",
          note: "Detected by selector `iframe[src*=\"recaptcha\"]`.",
          detail: {
            kind: "browser",
            eventId: "captcha-detected",
            urlHost: "boards.greenhouse.io",
            selector: "iframe[src*=\"recaptcha\"]",
          },
        },
      ],
      validation: null,
      createdAt: "2026-05-15T00:00:00.000Z",
      updatedAt: "2026-05-15T00:00:00.000Z",
      completedAt: "2026-05-15T00:00:00.000Z",
    } as unknown as ApplicationRecord;

    act(() => {
      root.render(
        <ApplicationExecutionView
          jobTitle="Product Engineer"
          company="ExampleCo"
          externalUrl="https://boards.greenhouse.io/example/jobs/1"
          record={record}
        />,
      );
    });

    const text = container.textContent ?? "";
    expect(text).toContain("Action required");
    expect(text).toContain("Google reCAPTCHA challenge detected.");
    expect(text).toContain("Selector: iframe[src*=\"recaptcha\"]");
    expect(text).toContain("Open application page");
    const openLink = container.querySelector<HTMLAnchorElement>(
      'a[href="https://boards.greenhouse.io/example/jobs/1"]',
    );
    expect(openLink?.textContent).toBe("Open application page");
    expect(openLink?.target).toBe("_blank");
  });
});
