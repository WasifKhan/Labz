import { useMemo } from "react";

import { decodeHtmlEntities, sanitizeHtml } from "../../lib/sanitize-html";

/**
 * Generic content renderer used by every Focus Panel surface.
 *
 * The Focus Panel doesn't know — and shouldn't know — whether a job
 * description is HTML, an email body is plain text, or a Drive
 * preview is markdown. Each kind is a small, well-defined shape; the
 * panel hands the shape to `<ContentBlock>` and the right renderer
 * runs. New kinds plug in here with a single `case`.
 *
 * Hard rules:
 *
 *   - `sanitized_html` is the only entry point for untrusted HTML.
 *     Everything else is rendered as text and never injected as
 *     markup. This keeps every other code path immune to XSS by
 *     construction.
 *   - `markdown` is rendered with a minimal subset (headings,
 *     paragraphs, lists, inline code, bold/italic, links). It is
 *     converted to HTML in-process and then passed through the same
 *     sanitizer as `sanitized_html`, so the output never escapes
 *     the allowlist regardless of what the source contained.
 *   - `error_state` is the universal fallback. Anything that fails
 *     to parse degrades into it rather than throwing.
 */

export type ContentKind =
  | "sanitized_html"
  | "markdown"
  | "plain_text"
  | "structured_json"
  | "status_log"
  | "entity_card"
  | "error_state";

export interface StatusLogEntry {
  /** Stable id (used as React key). */
  id: string;
  /** Display label, e.g. "Entering first name: Wasif". */
  label: string;
  /** Tone of the status indicator. */
  status: "pending" | "running" | "passed" | "failed" | "skipped" | "requires_user_input";
  /** Optional short, safe-for-display note. Never logged into audit. */
  note?: string;
  /** ISO timestamp of the transition into this status. */
  at?: string;
}

export interface EntityCardField {
  label: string;
  value: string;
  /** If true, value is rendered in a monospace `mono` style. */
  mono?: boolean;
  /** If true, value is masked (only the first/last few chars shown). */
  redact?: boolean;
}

export interface EntityCardContent {
  title: string;
  subtitle?: string;
  fields: EntityCardField[];
}

export type ContentBlockProps =
  | { kind: "sanitized_html"; html: string; decodeEntities?: boolean; ariaLabel?: string }
  | { kind: "markdown"; markdown: string; ariaLabel?: string }
  | { kind: "plain_text"; text: string; ariaLabel?: string }
  | { kind: "structured_json"; value: unknown; ariaLabel?: string }
  | { kind: "status_log"; entries: StatusLogEntry[]; ariaLabel?: string }
  | { kind: "entity_card"; card: EntityCardContent; ariaLabel?: string }
  | { kind: "error_state"; message: string; detail?: string };

/**
 * Render any content kind. The output is always wrapped in a section
 * with a kind-specific data attribute so test selectors and CSS
 * hooks have a stable surface.
 */
export function ContentBlock(props: ContentBlockProps) {
  switch (props.kind) {
    case "sanitized_html":
      return <SanitizedHtmlBlock {...props} />;
    case "markdown":
      return <MarkdownBlock {...props} />;
    case "plain_text":
      return <PlainTextBlock {...props} />;
    case "structured_json":
      return <StructuredJsonBlock {...props} />;
    case "status_log":
      return <StatusLogBlock {...props} />;
    case "entity_card":
      return <EntityCardBlock {...props} />;
    case "error_state":
      return <ErrorStateBlock {...props} />;
  }
}

function SanitizedHtmlBlock({
  html,
  decodeEntities,
  ariaLabel,
}: Extract<ContentBlockProps, { kind: "sanitized_html" }>) {
  const safe = useMemo(() => {
    const source = decodeEntities ? decodeHtmlEntities(html) : html;
    return sanitizeHtml(source);
  }, [html, decodeEntities]);
  if (!safe) {
    return (
      <ContentEmpty
        ariaLabel={ariaLabel}
        message="No content to display."
      />
    );
  }
  return (
    <div
      className="content-block content-block-html"
      data-kind="sanitized_html"
      aria-label={ariaLabel}
      // The HTML has been re-parsed and re-serialised by the
      // sanitizer; the only way `dangerouslySetInnerHTML` lands
      // markup here is if the allowlist let it through.
      dangerouslySetInnerHTML={{ __html: safe }}
    />
  );
}

function MarkdownBlock({
  markdown,
  ariaLabel,
}: Extract<ContentBlockProps, { kind: "markdown" }>) {
  const safe = useMemo(() => sanitizeHtml(renderMarkdown(markdown)), [markdown]);
  if (!safe) {
    return <ContentEmpty ariaLabel={ariaLabel} message="No content to display." />;
  }
  return (
    <div
      className="content-block content-block-md"
      data-kind="markdown"
      aria-label={ariaLabel}
      dangerouslySetInnerHTML={{ __html: safe }}
    />
  );
}

function PlainTextBlock({
  text,
  ariaLabel,
}: Extract<ContentBlockProps, { kind: "plain_text" }>) {
  if (!text) {
    return <ContentEmpty ariaLabel={ariaLabel} message="No content to display." />;
  }
  // `<pre>` preserves user newlines without forcing monospace via
  // CSS (the stylesheet overrides). React text-escapes the value, so
  // this is XSS-safe by construction.
  return (
    <pre
      className="content-block content-block-text"
      data-kind="plain_text"
      aria-label={ariaLabel}
    >
      {text}
    </pre>
  );
}

function StructuredJsonBlock({
  value,
  ariaLabel,
}: Extract<ContentBlockProps, { kind: "structured_json" }>) {
  let pretty: string;
  try {
    pretty = JSON.stringify(value, null, 2);
  } catch {
    return (
      <ContentBlock
        kind="error_state"
        message="Could not render structured value."
      />
    );
  }
  return (
    <pre
      className="content-block content-block-json"
      data-kind="structured_json"
      aria-label={ariaLabel}
    >
      {pretty ?? ""}
    </pre>
  );
}

function StatusLogBlock({
  entries,
  ariaLabel,
}: Extract<ContentBlockProps, { kind: "status_log" }>) {
  if (entries.length === 0) {
    return <ContentEmpty ariaLabel={ariaLabel} message="No steps yet." />;
  }
  return (
    <ol
      className="content-block content-block-log"
      data-kind="status_log"
      aria-label={ariaLabel ?? "Status log"}
    >
      {entries.map((e) => (
        <li
          key={e.id}
          className={`content-log-row content-log-${e.status}`}
          data-status={e.status}
        >
          <span
            className="content-log-icon"
            aria-hidden="true"
            data-status={e.status}
          >
            {statusGlyph(e.status)}
          </span>
          <div className="content-log-body">
            <span className="content-log-label">{e.label}</span>
            {e.note ? <span className="content-log-note">{e.note}</span> : null}
          </div>
          {e.at ? (
            <time className="content-log-time muted" dateTime={e.at}>
              {formatHm(e.at)}
            </time>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

function EntityCardBlock({
  card,
  ariaLabel,
}: Extract<ContentBlockProps, { kind: "entity_card" }>) {
  return (
    <section
      className="content-block content-block-entity"
      data-kind="entity_card"
      aria-label={ariaLabel ?? card.title}
    >
      <header className="content-entity-head">
        <h3>{card.title}</h3>
        {card.subtitle ? <p className="muted">{card.subtitle}</p> : null}
      </header>
      <dl className="content-entity-fields">
        {card.fields.map((f) => (
          <div className="content-entity-row" key={f.label}>
            <dt>{f.label}</dt>
            <dd className={f.mono ? "mono" : undefined}>
              {f.redact ? redactValue(f.value) : f.value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function ErrorStateBlock({
  message,
  detail,
}: Extract<ContentBlockProps, { kind: "error_state" }>) {
  return (
    <div
      className="content-block content-block-error"
      role="alert"
      data-kind="error_state"
    >
      <p className="error">{message}</p>
      {detail ? <p className="muted body-msg">{detail}</p> : null}
    </div>
  );
}

function ContentEmpty({
  ariaLabel,
  message,
}: {
  ariaLabel?: string;
  message: string;
}) {
  return (
    <p
      className="content-block content-block-empty muted body-msg"
      data-kind="empty"
      aria-label={ariaLabel}
    >
      {message}
    </p>
  );
}

function statusGlyph(status: StatusLogEntry["status"]): string {
  switch (status) {
    case "passed":
      return "✓";
    case "failed":
      return "✕";
    case "running":
      return "⟳";
    case "requires_user_input":
      return "!";
    case "skipped":
      return "—";
    case "pending":
      return "·";
  }
}

function formatHm(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  return d.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function redactValue(raw: string): string {
  if (!raw) return "";
  if (raw.length <= 4) return "•".repeat(raw.length);
  return `${raw.slice(0, 2)}${"•".repeat(Math.max(2, raw.length - 4))}${raw.slice(-2)}`;
}

/**
 * Minimal markdown → HTML for the markdown kind. Deliberately tiny:
 * headings (#–######), unordered/ordered lists, bold, italic, inline
 * code, paragraph splitting on blank lines, links, and line breaks.
 * The result is fed through the sanitizer so anything that escapes
 * the parser is still filtered against the allowlist.
 *
 * This is NOT a full CommonMark implementation. When richer markdown
 * is needed, swap to a vetted library behind this seam.
 */
function renderMarkdown(input: string): string {
  if (!input) return "";
  const lines = input.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let paragraph: string[] = [];
  let inList: "ul" | "ol" | null = null;

  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    out.push(`<p>${inlineFormat(paragraph.join(" "))}</p>`);
    paragraph = [];
  };
  const closeList = () => {
    if (inList) {
      out.push(`</${inList}>`);
      inList = null;
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushParagraph();
      closeList();
      continue;
    }
    const heading = trimmed.match(/^(#{1,6})\s+(.+)/);
    if (heading) {
      flushParagraph();
      closeList();
      const level = heading[1]!.length;
      out.push(`<h${level}>${inlineFormat(heading[2]!)}</h${level}>`);
      continue;
    }
    const ulMatch = trimmed.match(/^[-*+]\s+(.+)/);
    const olMatch = trimmed.match(/^(\d+)\.\s+(.+)/);
    if (ulMatch) {
      flushParagraph();
      if (inList !== "ul") {
        closeList();
        out.push("<ul>");
        inList = "ul";
      }
      out.push(`<li>${inlineFormat(ulMatch[1]!)}</li>`);
      continue;
    }
    if (olMatch) {
      flushParagraph();
      if (inList !== "ol") {
        closeList();
        out.push("<ol>");
        inList = "ol";
      }
      out.push(`<li>${inlineFormat(olMatch[2]!)}</li>`);
      continue;
    }
    closeList();
    paragraph.push(trimmed);
  }
  flushParagraph();
  closeList();
  return out.join("\n");
}

function inlineFormat(text: string): string {
  // Escape HTML in the raw text first; markdown emphasis re-introduces
  // the tags we want, and only those.
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return escaped
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, "<em>$1</em>")
    .replace(/_([^_\n]+?)_/g, "<em>$1</em>")
    .replace(/`([^`\n]+?)`/g, "<code>$1</code>")
    .replace(
      /\[([^\]]+?)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2">$1</a>',
    );
}
