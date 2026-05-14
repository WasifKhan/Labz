import { useEffect, useState } from "react";
import type {
  DriveFileDetail,
  DriveFilePreview,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";

type PreviewState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ok"; preview: DriveFilePreview }
  | { kind: "unsupported"; reason: string }
  | { kind: "error"; message: string };

/**
 * Focus renderer for a single Drive file.
 *
 * Loads file metadata via /api/google/drive/file/:id and, in parallel,
 * a size-capped plain-text preview via /api/google/drive/file/:id/preview
 * (text-like MIME types and Google-Doc / Sheet exports). Binary types
 * are reported as unsupported with a deep-link to Drive.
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
        setPreview({ kind: "loading" });
        void api.google
          .driveFilePreview(res.file.id)
          .then((res2) => {
            if (cancelled) return;
            if (res2.state === "connected") {
              setPreview({ kind: "ok", preview: res2.preview });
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

      <PreviewPanel state={preview} />
    </article>
  );
}

function PreviewPanel({ state }: { state: PreviewState }) {
  if (state.kind === "idle") return null;
  if (state.kind === "loading") {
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
