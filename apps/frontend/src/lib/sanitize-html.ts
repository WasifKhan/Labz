/**
 * Allowlist-based HTML sanitizer for content extracted from third-
 * party sources (job postings, email bodies, Drive document exports,
 * future agent outputs).
 *
 * The browser's HTML parser is the only thing we trust to produce a
 * valid tree from untrusted bytes. We parse the input with
 * `DOMParser`, walk the tree with an explicit allowlist of tags and
 * attributes, and rebuild a fresh tree in a detached document so the
 * caller can hand the result to React via `dangerouslySetInnerHTML`
 * (or, in unit tests, examine the serialized HTML).
 *
 * Hard rules:
 *
 *   1. **No script execution.** `<script>`, `<style>`, `<iframe>`,
 *      `<object>`, `<embed>`, `<link>`, `<meta>`, and `<base>` are
 *      dropped entirely along with their contents.
 *   2. **No inline event handlers.** Any attribute whose name starts
 *      with `on` (case-insensitive) is stripped, regardless of tag.
 *   3. **No `javascript:` / `data:` URLs.** `<a href>` and any
 *      `src`/`xlink:href` survive only when their URL parses as
 *      `http:` or `https:` (or, for `<a>`, `mailto:`).
 *   4. **No `style` attributes.** Inline CSS is dropped; styling
 *      lives in our stylesheet, not in untrusted markup.
 *   5. **Foreign elements** (SVG / MathML) are dropped wholesale.
 *      They expose surface area we don't need.
 *
 * Browsers parse `<a href="javascript:…">` and similar inputs even
 * when the surrounding markup is malformed. The allowlist runs over
 * the parsed tree, so we get the same protection regardless of how
 * weird the input is.
 *
 * This sanitizer ships as part of the frontend bundle. It has no
 * external dependency — adding `dompurify` would be the alternate
 * path, but introducing a transitive sanitizer for a 100-line
 * surface is more risk than value at this slice.
 */

const ALLOWED_TAGS: ReadonlySet<string> = new Set([
  "a",
  "abbr",
  "b",
  "blockquote",
  "br",
  "code",
  "div",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "li",
  "ol",
  "p",
  "pre",
  "span",
  "strong",
  "sub",
  "sup",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
]);

/** Attributes that we let through, but only with safe values. */
const URL_ATTRS: ReadonlySet<string> = new Set(["href", "src", "xlink:href"]);

/**
 * Disallowed tags whose entire subtree must be dropped — including
 * text content. `<script>alert("xss")</script>` should not survive as
 * the literal text "alert(...)" salvaged from the children. Other
 * disallowed tags (e.g. `<div class="bad">…</div>`) still salvage
 * their children because the inner content is the user-visible part.
 */
const STRIP_SUBTREE: ReadonlySet<string> = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "link",
  "meta",
  "base",
  "template",
  "noscript",
  "title",
  "head",
]);

/** Maximum sanitized size in bytes; longer input is truncated. */
const MAX_INPUT_BYTES = 256 * 1024;

export interface SanitizeOptions {
  /** Whitelist override (rarely needed). */
  allowedTags?: ReadonlySet<string>;
  /** Render rel="noopener noreferrer" + target="_blank" on links. Defaults to true. */
  hardenLinks?: boolean;
}

/**
 * Sanitize an untrusted HTML string, returning a safe HTML string
 * ready for `dangerouslySetInnerHTML`. Empty / null / whitespace-only
 * inputs return an empty string.
 */
export function sanitizeHtml(input: string, opts: SanitizeOptions = {}): string {
  if (!input) return "";
  const allowed = opts.allowedTags ?? ALLOWED_TAGS;
  const hardenLinks = opts.hardenLinks ?? true;
  const trimmed = input.length > MAX_INPUT_BYTES ? input.slice(0, MAX_INPUT_BYTES) : input;
  // SSR / test environment without a real DOMParser: fall back to a
  // plain-text rendering. That's strictly safe — nothing executes —
  // and it preserves the contract that the function never throws.
  if (typeof DOMParser === "undefined" || typeof document === "undefined") {
    return escapeText(trimmed);
  }
  const parser = new DOMParser();
  // Wrap in a known root so we own the top-level body.
  const doc = parser.parseFromString(`<div>${trimmed}</div>`, "text/html");
  const body = doc.body.firstElementChild;
  if (!body) return "";
  const out = document.implementation.createHTMLDocument("").body;
  for (const child of Array.from(body.childNodes)) {
    const safe = walk(child, allowed, hardenLinks);
    if (safe) out.appendChild(safe);
  }
  return out.innerHTML;
}

function walk(
  node: Node,
  allowed: ReadonlySet<string>,
  hardenLinks: boolean,
): Node | null {
  if (node.nodeType === Node.TEXT_NODE) {
    return document.createTextNode(node.nodeValue ?? "");
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (!allowed.has(tag)) {
    // Tags whose subtree is unsafe even as text (script bodies,
    // style sheets, iframe sources, etc.) are dropped entirely.
    if (STRIP_SUBTREE.has(tag)) return null;
    // Other disallowed tags drop the element but salvage children
    // so allowed inline content (e.g. text inside a stripped
    // `<span style="…">`) is preserved.
    const frag = document.createDocumentFragment();
    for (const child of Array.from(el.childNodes)) {
      const safe = walk(child, allowed, hardenLinks);
      if (safe) frag.appendChild(safe);
    }
    return frag;
  }
  const safe = document.createElement(tag);
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase();
    // Drop inline event handlers no matter what.
    if (name.startsWith("on")) continue;
    // Drop `style` (inline CSS) and `class` (we don't trust upstream
    // class names — they'd collide with our stylesheet).
    if (name === "style" || name === "class") continue;
    // Strip dangerous prefixes from any namespace attribute.
    if (URL_ATTRS.has(name)) {
      const url = safeUrl(attr.value, tag === "a");
      if (!url) continue;
      safe.setAttribute(name, url);
      continue;
    }
    // For everything else, allow only a very small set of structural
    // attributes. This is the part most likely to evolve.
    if (
      name === "alt" ||
      name === "title" ||
      name === "lang" ||
      name === "dir" ||
      name === "colspan" ||
      name === "rowspan" ||
      name === "scope"
    ) {
      safe.setAttribute(name, attr.value);
    }
  }
  if (tag === "a" && hardenLinks) {
    safe.setAttribute("rel", "noopener noreferrer nofollow");
    safe.setAttribute("target", "_blank");
  }
  for (const child of Array.from(el.childNodes)) {
    const w = walk(child, allowed, hardenLinks);
    if (w) safe.appendChild(w);
  }
  return safe;
}

/**
 * Accept only `http:`, `https:`, and (for `<a>`) `mailto:` URLs.
 * Anything else — `javascript:`, `data:`, `vbscript:`, opaque schemes
 * we don't recognise — returns null. Relative URLs are allowed only
 * for `<a>` and only when they parse as a path.
 */
function safeUrl(raw: string, isAnchor: boolean): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Catch the most common XSS vectors before they reach the URL
  // parser. The parser would reject `javascript:` anyway when joined
  // against a base URL, but we don't want to depend on that.
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("vbscript:") ||
    lower.startsWith("data:")
  ) {
    return null;
  }
  try {
    const parsed = new URL(trimmed, "https://example.invalid/");
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    if (isAnchor && parsed.protocol === "mailto:") {
      return parsed.toString();
    }
    return null;
  } catch {
    // Allow same-document fragment anchors (`#foo`) for `<a>`.
    if (isAnchor && trimmed.startsWith("#")) return trimmed;
    return null;
  }
}

function escapeText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Decode a string that may be HTML-entity-encoded once or twice.
 * Greenhouse's public board API double-encodes its `content` field —
 * `<p>` arrives as `&lt;p&gt;`. We decode once at the API boundary so
 * the sanitizer sees real HTML rather than escaped HTML.
 *
 * Conservative: only well-known named and numeric entities are
 * decoded. Unknown entities are left alone.
 */
export function decodeHtmlEntities(input: string): string {
  if (!input) return "";
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function fromCodePoint(cp: number): string {
  if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return "";
  try {
    return String.fromCodePoint(cp);
  } catch {
    return "";
  }
}
