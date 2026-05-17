// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { decodeHtmlEntities, sanitizeHtml } from "./sanitize-html";

/**
 * Sanitizer tests. The bar is "never let a malicious payload through"
 * — false-negatives (over-stripping) are tolerable; false-positives
 * (letting a script run) are not. Every test asserts that the output
 * either renders the safe shape we expect, or strips the unsafe part
 * entirely.
 */

describe("sanitizeHtml", () => {
  it("returns empty string for falsy input", () => {
    expect(sanitizeHtml("")).toBe("");
  });

  it("preserves allowed structural tags", () => {
    const input = `
      <h2>Title</h2>
      <p>Hello <strong>world</strong>.</p>
      <ul><li>One</li><li>Two</li></ul>
    `;
    const out = sanitizeHtml(input);
    expect(out).toContain("<h2>Title</h2>");
    expect(out).toContain("<strong>world</strong>");
    expect(out).toMatch(/<ul>\s*<li>One<\/li>\s*<li>Two<\/li>\s*<\/ul>/);
  });

  it("drops <script> entirely along with its contents", () => {
    const out = sanitizeHtml(
      `<p>safe</p><script>alert("xss")</script><p>after</p>`,
    );
    expect(out).not.toContain("script");
    expect(out).not.toContain("alert");
    expect(out).toContain("safe");
    expect(out).toContain("after");
  });

  it("strips inline event handlers (onclick / onerror / on*)", () => {
    const out = sanitizeHtml(
      `<a href="https://example.com" onclick="alert(1)">link</a>`,
    );
    expect(out).not.toMatch(/onclick/i);
    expect(out).toContain("href");
    expect(out).toContain("https://example.com");
  });

  it("rejects javascript: hrefs", () => {
    const out = sanitizeHtml(`<a href="javascript:alert(1)">link</a>`);
    expect(out).not.toMatch(/javascript:/i);
    // The anchor remains (we keep the visible text) but lost the href.
    expect(out).not.toContain("href");
    expect(out).toContain("link");
  });

  it("rejects data: hrefs", () => {
    const out = sanitizeHtml(`<a href="data:text/html,xss">link</a>`);
    expect(out).not.toMatch(/href="data:/i);
  });

  it("preserves https:// hrefs and adds rel=noopener/target=_blank by default", () => {
    const out = sanitizeHtml(`<a href="https://example.com/posting">link</a>`);
    expect(out).toContain('href="https://example.com/posting"');
    expect(out).toContain('rel="noopener noreferrer nofollow"');
    expect(out).toContain('target="_blank"');
  });

  it("drops style attributes", () => {
    const out = sanitizeHtml(`<p style="color: red">hi</p>`);
    expect(out).toBe(`<p>hi</p>`);
  });

  it("drops class attributes (sanitizer never trusts upstream classes)", () => {
    const out = sanitizeHtml(`<p class="x">hi</p>`);
    expect(out).toBe(`<p>hi</p>`);
  });

  it("preserves children of disallowed wrappers (text salvage)", () => {
    const out = sanitizeHtml(
      `<div class="content-intro"><h2>About</h2><p>Body.</p></div>`,
    );
    expect(out).toContain("<h2>About</h2>");
    expect(out).toContain("<p>Body.</p>");
  });

  it("rebuilds tables when present", () => {
    const out = sanitizeHtml(
      `<table><thead><tr><th>A</th></tr></thead><tbody><tr><td>B</td></tr></tbody></table>`,
    );
    expect(out).toMatch(/<table>.*<\/table>/);
    expect(out).toContain("<th>A</th>");
    expect(out).toContain("<td>B</td>");
  });

  it("never crashes on malformed input", () => {
    expect(() => sanitizeHtml(`<p>unclosed`)).not.toThrow();
    expect(() => sanitizeHtml(`<><<>>`)).not.toThrow();
  });

  it("drops <iframe>, <object>, <embed>, <link>", () => {
    const out = sanitizeHtml(
      `<iframe src="https://evil"></iframe>` +
        `<object data="x"></object>` +
        `<embed src="y">` +
        `<link rel="stylesheet" href="z">` +
        `<p>OK</p>`,
    );
    expect(out).not.toMatch(/iframe|object|embed|link/i);
    expect(out).toContain("<p>OK</p>");
  });
});

describe("decodeHtmlEntities", () => {
  it("decodes the common named entities", () => {
    expect(decodeHtmlEntities("&lt;p&gt;Hello &amp; world&lt;/p&gt;")).toBe(
      "<p>Hello & world</p>",
    );
    expect(decodeHtmlEntities("&quot;a&quot;")).toBe('"a"');
    expect(decodeHtmlEntities("&#39;a&#39;")).toBe("'a'");
  });

  it("decodes numeric entities", () => {
    expect(decodeHtmlEntities("&#65;&#66;&#67;")).toBe("ABC");
    expect(decodeHtmlEntities("&#x41;&#x42;")).toBe("AB");
  });

  it("matches the Greenhouse double-encoded shape", () => {
    const greenhouse =
      `&lt;div class=&quot;content-intro&quot;&gt;` +
      `&lt;h2&gt;&lt;strong&gt;About Anthropic&lt;/strong&gt;&lt;/h2&gt;`;
    const decoded = decodeHtmlEntities(greenhouse);
    expect(decoded).toContain('<h2><strong>About Anthropic</strong></h2>');
    expect(decoded).toContain('class="content-intro"');
    // And the result, fed back through the sanitizer, renders cleanly.
    const sanitized = sanitizeHtml(decoded);
    expect(sanitized).toContain("<h2><strong>About Anthropic</strong></h2>");
    expect(sanitized).not.toContain("class=");
  });

  it("leaves unknown entities alone", () => {
    expect(decodeHtmlEntities("&hellip;")).toBe("&hellip;");
  });
});
