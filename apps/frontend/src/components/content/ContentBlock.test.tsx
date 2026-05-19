// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { ContentBlock } from "./ContentBlock";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Smoke tests for the generic ContentBlock renderer. The detailed
 * sanitizer logic is exercised in `sanitize-html.test.ts`; this file
 * proves each `kind` plugs into the dispatcher and produces the
 * expected DOM shape.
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

describe("ContentBlock", () => {
  it("sanitized_html renders allowed tags and drops <script>", () => {
    act(() => {
      root.render(
        <ContentBlock
          kind="sanitized_html"
          html={`<p>safe</p><script>alert(1)</script>`}
        />,
      );
    });
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("safe");
  });

  it("sanitized_html with decodeEntities flag handles provider-style double-encoded HTML", () => {
    const encodedContent = `&lt;h2&gt;&lt;strong&gt;About&lt;/strong&gt;&lt;/h2&gt;`;
    act(() => {
      root.render(
        <ContentBlock
          kind="sanitized_html"
          html={encodedContent}
          decodeEntities
        />,
      );
    });
    // After decode + sanitize, real <h2><strong>About</strong></h2> renders.
    const h2 = container.querySelector("h2 strong");
    expect(h2).not.toBeNull();
    expect(h2?.textContent).toBe("About");
  });

  it("markdown renders headings, lists, and bold without leaving raw `*` characters", () => {
    act(() => {
      root.render(
        <ContentBlock
          kind="markdown"
          markdown={`## Title\n\n- one\n- **two**\n`}
        />,
      );
    });
    expect(container.querySelector("h2")?.textContent).toBe("Title");
    expect(container.querySelectorAll("li")).toHaveLength(2);
    expect(container.querySelector("strong")?.textContent).toBe("two");
    expect(container.textContent ?? "").not.toContain("**");
  });

  it("plain_text preserves newlines and escapes special characters", () => {
    act(() => {
      root.render(<ContentBlock kind="plain_text" text={`line 1\n<b>not html</b>`} />);
    });
    const pre = container.querySelector("pre");
    expect(pre).not.toBeNull();
    // React text-escapes by default — the &lt;b&gt; appears as literal text.
    expect(pre?.innerHTML).toContain("&lt;b&gt;not html&lt;/b&gt;");
    expect(pre?.textContent).toContain("line 1");
  });

  it("structured_json renders pretty-printed JSON", () => {
    act(() => {
      root.render(
        <ContentBlock kind="structured_json" value={{ a: 1, b: ["x", "y"] }} />,
      );
    });
    const pre = container.querySelector("pre");
    expect(pre?.textContent).toContain("\"a\": 1");
    expect(pre?.textContent).toContain("\"b\":");
  });

  it("status_log renders one row per entry with the right status class", () => {
    act(() => {
      root.render(
        <ContentBlock
          kind="status_log"
          entries={[
            { id: "a", label: "First name: Labeeb", status: "passed" },
            { id: "b", label: "Sending message", status: "running" },
            { id: "c", label: "Confirmation email", status: "pending" },
          ]}
        />,
      );
    });
    const rows = container.querySelectorAll(".content-log-row");
    expect(rows).toHaveLength(3);
    expect(rows[0]?.classList.contains("content-log-passed")).toBe(true);
    expect(rows[1]?.classList.contains("content-log-running")).toBe(true);
    expect(rows[2]?.classList.contains("content-log-pending")).toBe(true);
  });

  it("entity_card renders title + fields, with redaction when requested", () => {
    act(() => {
      root.render(
        <ContentBlock
          kind="entity_card"
          card={{
            title: "Test contact",
            subtitle: "Example Co",
            fields: [
              { label: "First name", value: "Labeeb" },
              { label: "Email", value: "labeeb@example.com", redact: true },
            ],
          }}
        />,
      );
    });
    expect(container.querySelector("h3")?.textContent).toBe("Test contact");
    const dds = container.querySelectorAll("dd");
    expect(dds[0]?.textContent).toBe("Labeeb");
    // The redacted value should not include the raw form.
    expect(dds[1]?.textContent).not.toBe("labeeb@example.com");
    expect(dds[1]?.textContent).toContain("•");
  });

  it("error_state renders the message in a role=alert container", () => {
    act(() => {
      root.render(
        <ContentBlock
          kind="error_state"
          message="Boom"
          detail="Stack trace"
        />,
      );
    });
    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("Boom");
  });
});
