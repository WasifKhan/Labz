import { useEffect, useState } from "react";
import type {
  DriveFileDetail,
  DriveFilePreview,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";

type PreviewState =
  | { kind: "idle" }
  | { kind: "text-loading" }
  | { kind: "text-ok"; preview: DriveFilePreview }
  | { kind: "binary-inline"; mimeType: string }
  | { kind: "unsupported"; reason: string }
  | { kind: "error"; message: string };

type PreviewKind = "text" | "binary" | "skip";

/**
 * Focus renderer for a single Drive file.
 *
 * Loads file metadata via /api/google/drive/file/:id and, depending on
 * the file's MIME, either:
 *   - Streams the bytes for an inline image / PDF preview through
 *     /api/google/drive/file/:id/content (ADR-0012). The browser
 *     renders the response directly via &lt;img&gt; or &lt;iframe&gt; — no
 *     pdf.js, no canvas — and the backend defangs Content-Type so
 *     `image/svg+xml` / `text/html` can never land inline.
 *   - Pulls a size-capped plain-text preview from /preview (ADR-0011)
 *     for text-like MIMEs and Google-Doc / Sheet text-exports.
 *   - Falls back to a metadata-only "open in Drive" note for
 *     everything else.
 */
export function DriveFileRenderer({ fileId }: { fileId: string }) {
  const [state, setState] = useState<Loadable<DriveFileDetail>>({ state: "loading" });
  const [preview, setPreview] = useState<PreviewState>({ kind: "idle" });

  useEffect(() => {
    let cancelled = false;
    setState({ state: "loading" });
    setPreview({ kind: "idle" });
    void api.google
      .driveFile(fileId)
      .then((res) => {
        if (cancelled) return;
        if (res.state !== "connected") {
          setState({ state: "error", message: res.reason });
          return;
        }
        setState({ state: "ok", value: res.file });
        const kind = pickPreviewKind(res.file.mimeType);
        if (kind === "binary") {
          // Image / PDF: the <img> or <iframe> drives its own fetch
          // against the backend stream endpoint. We just flag the
          // panel state so the right element gets rendered.
          setPreview({ kind: "binary-inline", mimeType: res.file.mimeType });
          return;
        }
        if (kind === "skip") {
          setPreview({
            kind: "unsupported",
            reason: "Inline preview is not available for this file type.",
          });
          return;
        }
        setPreview({ kind: "text-loading" });
        void api.google
          .driveFilePreview(res.file.id)
          .then((res2) => {
            if (cancelled) return;
            if (res2.state === "connected") {
              setPreview({ kind: "text-ok", preview: res2.preview });
            } else if (res2.state === "unsupported") {
              setPreview({ kind: "unsupported", reason: res2.reason });
            } else {
              setPreview({ kind: "error", message: res2.reason });
            }
          })
          .catch((e) => {
            if (cancelled) return;
            setPreview({ kind: "error", message: errorMessage(e).message });
          });
      })
      .catch((e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setState({ state: "error", message, code });
      });
    return () => {
      cancelled = true;
    };
  }, [fileId]);

  if (state.state === "loading") {
    return <p className="muted body-msg">Loading file…</p>;
  }
  if (state.state === "error") {
    return (
      <p className="error body-msg" role="alert">
        {state.message}
      </p>
    );
  }
  const f = state.value;
  return (
    <article className="focus-drive gw-file">
      <header className="gw-file-head">
        <h2 className="gw-file-title">{f.name}</h2>
        <p className="gw-file-meta">
          {prettyMime(f.mimeType)}
          {f.size ? ` · ${formatBytes(f.size)}` : ""}
          {f.modifiedAt
            ? ` · modified ${new Date(f.modifiedAt).toLocaleString()}`
            : ""}
        </p>
      </header>
      <dl className="gw-file-detail">
        <dt>MIME type</dt>
        <dd className="mono">{f.mimeType}</dd>
        {f.parents.length > 0 ? (
          <>
            <dt>Folder ids</dt>
            <dd className="mono muted">{f.parents.join(", ")}</dd>
          </>
        ) : null}
        {f.webViewLink ? (
          <>
            <dt>Open in Drive</dt>
            <dd>
              <a href={f.webViewLink} target="_blank" rel="noopener noreferrer">
                {f.webViewLink}
              </a>
            </dd>
          </>
        ) : null}
        {f.trashed ? (
          <>
            <dt>Status</dt>
            <dd className="err">In trash</dd>
          </>
        ) : null}
      </dl>

      <PreviewPanel state={preview} fileId={f.id} fileName={f.name} />
    </article>
  );
}

function PreviewPanel({
  state,
  fileId,
  fileName,
}: {
  state: PreviewState;
  fileId: string;
  fileName: string;
}) {
  if (state.kind === "idle") return null;
  if (state.kind === "text-loading") {
    return (
      <div className="gw-preview gw-preview-loading">
        <p className="muted">Loading preview…</p>
      </div>
    );
  }
  if (state.kind === "unsupported") {
    return (
      <p className="muted gw-file-note">
        {state.reason} Use the &quot;Open in Drive&quot; link above to view the
        file.
      </p>
    );
  }
  if (state.kind === "error") {
    return (
      <p className="error gw-file-note" role="alert">
        Preview failed: {state.message}
      </p>
    );
  }
  if (state.kind === "binary-inline") {
    const isPdfLike =
      state.mimeType === "application/pdf" ||
      state.mimeType.startsWith("application/vnd.google-apps.");
    const inlineUrl = driveContentUrl(fileId, "inline");
    const downloadUrl = driveContentUrl(fileId, "download");
    return (
      <section className="gw-preview gw-preview-binary" aria-label="File preview">
        <header className="gw-preview-head">
          <h4>Preview</h4>
          <span className="muted gw-preview-meta">
            {prettyMime(state.mimeType)}
            {isPdfLike ? " · rendered as PDF" : ""}
          </span>
        </header>
        {isPdfLike ? (
          <iframe
            className="gw-preview-iframe"
            src={inlineUrl}
            title={`Preview of ${fileName}`}
            // No `allow` attribute: the inline frame must not request
            // the camera, microphone, etc. on Wasif's behalf.
          />
        ) : (
          // Images render inside an <img> so the browser respects the
          // server's Content-Type but cannot execute anything.
          <img
            className="gw-preview-image"
            src={inlineUrl}
            alt={fileName}
            loading="lazy"
          />
        )}
        <p className="muted gw-preview-note">
          <a href={downloadUrl} download={fileName}>
            Download original
          </a>
        </p>
      </section>
    );
  }
  const p = state.preview;
  return (
    <section className="gw-preview" aria-label="File preview">
      <header className="gw-preview-head">
        <h4>Preview</h4>
        <span className="muted gw-preview-meta">
          {prettyMime(p.mimeType)} · {formatBytes(p.byteSize)}
          {p.truncated ? " · truncated" : ""}
        </span>
      </header>
      <pre className="gw-preview-body">{p.text || "(empty)"}</pre>
      {p.truncated ? (
        <p className="muted gw-preview-note">
          Preview is truncated. Open the file in Drive for the full content.
        </p>
      ) : null}
    </section>
  );
}

/**
 * Decide which preview pipeline to use for a given Drive MIME type.
 * Returns:
 *   - "binary"  → /content stream (image or PDF inline)
 *   - "text"    → /preview endpoint (text-like + Google-Doc text export)
 *   - "skip"    → metadata-only with a "Open in Drive" note
 *
 * The classification is kept in lockstep with the backend's
 * `isContentStreamSupported` and `pickContentExportMimeType` /
 * `isTextLikeMimeType` helpers. If the backend ever returns an
 * `unsupported` envelope for a type the client expected to handle,
 * the panel collapses to the metadata-only state — never a hard
 * error.
 */
function pickPreviewKind(mime: string): PreviewKind {
  if (!mime) return "skip";
  if (
    mime === "application/pdf" ||
    mime === "image/png" ||
    mime === "image/jpeg" ||
    mime === "image/gif" ||
    mime === "image/webp" ||
    mime === "application/vnd.google-apps.document" ||
    mime === "application/vnd.google-apps.spreadsheet" ||
    mime === "application/vnd.google-apps.presentation" ||
    mime === "application/vnd.google-apps.drawing"
  ) {
    return "binary";
  }
  if (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/x-yaml" ||
    mime === "application/x-ndjson"
  ) {
    return "text";
  }
  return "skip";
}

function driveContentUrl(
  fileId: string,
  disposition: "inline" | "download",
): string {
  return (
    `/api/google/drive/file/${encodeURIComponent(fileId)}/content` +
    `?disposition=${disposition}`
  );
}

function prettyMime(mime: string): string {
  const map: Record<string, string> = {
    "application/vnd.google-apps.document": "Google Doc",
    "application/vnd.google-apps.spreadsheet": "Google Sheet",
    "application/vnd.google-apps.presentation": "Google Slides",
    "application/vnd.google-apps.folder": "Folder",
    "application/pdf": "PDF",
    "application/zip": "ZIP archive",
  };
  return map[mime] ?? mime;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
