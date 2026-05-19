import { useEffect, useState } from "react";
import type { GoogleStatusResponse } from "@labz/contracts";

import { api, errorMessage, type Loadable } from "../../lib/api";

/**
 * Persistent Gmail-bootstrap prompt. Renders directly under the top
 * bar whenever Google is configured but not connected. Once OAuth
 * lands, the backend persists tokens to `GOOGLE_TOKEN_PATH` so this
 * prompt disappears for subsequent sessions.
 */
export function GmailBootstrapPrompt({
  gstatus,
}: {
  gstatus: Loadable<GoogleStatusResponse>;
}) {
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    if (gstatus.state !== "ok") return;
    const s = gstatus.value.state;
    if (s !== "disconnected" && s !== "error") return;
    let cancelled = false;
    void api.google
      .authUrl()
      .then((v) => {
        if (cancelled) return;
        setAuthUrl(v.url || null);
      })
      .catch((e) => {
        if (cancelled) return;
        setAuthError(errorMessage(e).message);
      });
    return () => {
      cancelled = true;
    };
  }, [gstatus]);

  if (gstatus.state !== "ok") return null;
  const state = gstatus.value.state;
  if (state === "connected") return null;
  if (state === "not-configured") {
    return (
      <div className="config-banner config-banner-warn" role="alert">
        <strong>Gmail is not configured.</strong>{" "}
        Gmail, Calendar, Drive, and memory-backed context need Google OAuth.
        Set <code>GOOGLE_CLIENT_ID</code> and{" "}
        <code>GOOGLE_CLIENT_SECRET</code> in <code>.env</code>, then
        restart the backend to enable OAuth.
      </div>
    );
  }
  return (
    <div className="config-banner config-banner-warn" role="alert">
      <strong>Connect Google Workspace.</strong>{" "}
      Labz can run locally without it, but Gmail, Calendar, Drive, and
      memory-backed context stay unavailable until Google is connected.{" "}
      {authUrl ? (
        <a className="config-banner-link" href={authUrl}>
          Connect Gmail
        </a>
      ) : authError ? (
        <span className="muted">Couldn't fetch consent URL: {authError}</span>
      ) : (
        <span className="muted">Loading consent URL…</span>
      )}
    </div>
  );
}
