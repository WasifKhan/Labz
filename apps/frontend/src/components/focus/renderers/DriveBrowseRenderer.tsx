import { useEffect, useState } from "react";
import type { DriveFileSnippet, DriveSnippetsResponse } from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";
import { useFocus } from "../context";

const RECENT_LIMIT = 50;

/**
 * Focus surface for browsing Drive.
 *
 * Backed by the existing `/api/google/drive/recent` endpoint, expanded
 * to a larger page size. Each row dispatches into the `drive-file`
 * focus kind so the existing `DriveFileRenderer` handles the detail
 * view. Full folder navigation requires backend work; until then this
 * surface is a "recent files" browser, with a clearly-labeled
 * fallback link out to `drive.google.com` for full navigation.
 */
export function DriveBrowseRenderer() {
  const [data, setData] = useState<Loadable<DriveSnippetsResponse>>({
    state: "loading",
  });
  const { toggleFocus } = useFocus();

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      setData({ state: "loading" });
      void api.google
        .drive(RECENT_LIMIT)
        .then((v) => {
          if (!cancelled) setData({ state: "ok", value: v });
        })
        .catch((e) => {
          if (cancelled) return;
          const { message, code } = errorMessage(e);
          setData({ state: "error", message, code });
        });
    };
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="drive-browse" aria-label="Drive">
      <header className="drive-browse-head">
        <div>
          <h2>Drive</h2>
          <p className="muted">Recent files across My Drive</p>
        </div>
        <a
          className="drive-browse-open"
          href="https://drive.google.com/drive/my-drive"
          target="_blank"
          rel="noopener noreferrer"
        >
          Open Drive ↗
        </a>
      </header>
      <DriveBrowseBody data={data} onOpen={(id) => toggleFocus({ kind: "drive-file", id })} />
    </div>
  );
}

function DriveBrowseBody({
  data,
  onOpen,
}: {
  data: Loadable<DriveSnippetsResponse>;
  onOpen: (id: string) => void;
}) {
  if (data.state === "loading") {
    return <p className="muted">Loading Drive…</p>;
  }
  if (data.state === "error") {
    return (
      <p className="error" role="alert">
        {data.message}
      </p>
    );
  }
  const v = data.value;
  if (v.state === "not-configured") {
    return (
      <p className="muted">
        Google is not configured. Set <code>GOOGLE_CLIENT_ID</code> and{" "}
        <code>GOOGLE_CLIENT_SECRET</code> in <code>.env</code> to enable Drive.
      </p>
    );
  }
  if (v.state === "disconnected") {
    return <p className="muted">Google is not connected. Connect Gmail first.</p>;
  }
  if (v.state === "error") {
    return (
      <p className="error" role="alert">
        {v.reason}
      </p>
    );
  }
  if (v.state === "scope-missing") {
    return <p className="muted">Drive scope is missing. Re-run consent.</p>;
  }
  if (v.items.length === 0) {
    return <p className="muted">No recent files.</p>;
  }
  return (
    <ul className="drive-browse-list">
      {v.items.map((f) => (
        <li key={f.id}>
          <button
            type="button"
            className="drive-browse-row"
            onClick={() => onOpen(f.id)}
          >
            <span className={`drive-browse-icon drive-browse-icon-${shortMime(f.mimeType).toLowerCase()}`}>
              {shortMime(f.mimeType)}
            </span>
            <span className="drive-browse-meta">
              <span className="drive-browse-name">{f.name}</span>
              <span className="drive-browse-sub">{relativeTime(f.modifiedTime)}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function shortMime(mime: string): string {
  if (mime.includes("pdf")) return "PDF";
  if (mime.includes("spreadsheet") || mime.includes("excel")) return "XLS";
  if (mime.includes("presentation") || mime.includes("powerpoint")) return "PPT";
  if (mime.includes("document") || mime.includes("msword")) return "DOC";
  if (mime.includes("folder")) return "DIR";
  if (mime.startsWith("image/")) return "IMG";
  return "FILE";
}

function relativeTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const deltaMin = Math.round((Date.now() - then) / 60000);
  if (deltaMin < 1) return "just now";
  if (deltaMin < 60) return `${deltaMin}m ago`;
  const hours = Math.round(deltaMin / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return `${days}d ago`;
  const weeks = Math.round(days / 7);
  if (weeks < 8) return `${weeks}w ago`;
  return new Date(iso).toLocaleDateString();
}
