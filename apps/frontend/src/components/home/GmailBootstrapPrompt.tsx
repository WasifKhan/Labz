import { useEffect, useState } from "react";
import type { GoogleStatusResponse } from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../../lib/api";

/**
 * Persistent Gmail-bootstrap prompt (ADR-0018). Renders directly under
 * the top bar whenever Google is configured but not connected. The
 * apply flow's confirmation channel depends on Gmail; with no Gmail
 * the runner returns `unverified` for every apply. Once OAuth lands,
 * the backend persists tokens to `GOOGLE_TOKEN_PATH` so this prompt
 * disappears for subsequent sessions.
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
        Confirmation emails for job applications cannot be verified.
        Set <code>GOOGLE_CLIENT_ID</code> and{" "}
        <code>GOOGLE_CLIENT_SECRET</code> in <code>.env</code>, then
        restart the backend to enable OAuth.
      </div>
    );
  }
  return (
    <div className="config-banner config-banner-warn" role="alert">
      <strong>Connect Gmail to verify application confirmations.</strong>{" "}
      Job applies will run, but Waz cannot confirm a real submission
      until Gmail is connected.{" "}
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
