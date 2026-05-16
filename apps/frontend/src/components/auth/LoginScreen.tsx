import { useEffect, useState } from "react";

/**
 * Production login surface (ADR-0022).
 *
 * Single button. No password field, no email field, no signup link,
 * no demo. The button asks the backend for the Google consent URL
 * and full-page-redirects the browser there; the backend signs the
 * session cookie on callback.
 *
 * The optional `reason` prop is set when the SPA was sent here from
 * /access-denied (e.g. `?reason=rejected_allowlist`). It surfaces a
 * clear "this Google account is not authorised" line without
 * leaking any implementation detail.
 */
export interface LoginScreenProps {
  loginConfigured: boolean;
  reason?: string | null;
  onSignIn: () => Promise<void>;
}

const REASON_COPY: Record<string, string> = {
  rejected_allowlist: "That Google account is not authorised to access Waz.",
  rejected_email_unverified: "Google reports that email as unverified.",
  rejected_state: "Login session expired — try again.",
  rejected_no_email: "Google did not provide an email address.",
  rejected_provider_error: "Sign-in failed at Google. Try again.",
  rate_limited: "Too many sign-in attempts. Wait a minute and try again.",
};

export function LoginScreen({ loginConfigured, reason, onSignIn }: LoginScreenProps): JSX.Element {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Clear ?reason= from the URL on mount so a refresh doesn't replay
  // a stale error message at the user.
  useEffect(() => {
    if (typeof window === "undefined" || !reason) return;
    const url = new URL(window.location.href);
    if (url.searchParams.has("reason")) {
      url.searchParams.delete("reason");
      window.history.replaceState(null, "", url.toString());
    }
  }, [reason]);

  const handleClick = async () => {
    setErr(null);
    setBusy(true);
    try {
      await onSignIn();
    } catch (e) {
      setBusy(false);
      setErr(e instanceof Error ? e.message : "Sign-in failed");
    }
  };

  return (
    <main className="auth-screen" aria-labelledby="auth-screen-title">
      <div className="auth-card">
        <div className="auth-brand" aria-hidden="true">Waz</div>
        <h1 id="auth-screen-title" className="auth-title">
          Sign in
        </h1>
        <p className="auth-sub">
          Waz is a personal AI for Wasif. Sign in with the authorised Google
          account to continue.
        </p>
        {reason && REASON_COPY[reason] && (
          <p className="auth-error" role="alert">
            {REASON_COPY[reason]}
          </p>
        )}
        {err && (
          <p className="auth-error" role="alert">
            {err}
          </p>
        )}
        {loginConfigured ? (
          <button
            type="button"
            className="auth-button"
            onClick={handleClick}
            disabled={busy}
          >
            {busy ? "Redirecting…" : "Continue with Google"}
          </button>
        ) : (
          <p className="auth-note" role="alert">
            This deployment isn’t fully configured for sign-in yet. Operator
            needs to set <code>AUTH_GOOGLE_CLIENT_ID</code>,{" "}
            <code>AUTH_GOOGLE_CLIENT_SECRET</code>,{" "}
            <code>AUTH_SESSION_SECRET</code>, and{" "}
            <code>WAZ_ALLOWED_EMAIL</code>.
          </p>
        )}
      </div>
    </main>
  );
}
