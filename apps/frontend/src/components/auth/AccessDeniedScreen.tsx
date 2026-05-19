/**
 * Access-denied screen (ADR-0022).
 *
 * Shown when the OAuth flow completed but the signed-in Google
 * account is not the configured allowed email. The screen is
 * deliberately content-light: it does not name the allowed user, it
 * does not list other Labz pages, and it does not link anywhere
 * inside Labz. The only affordance is "Try again" which routes back
 * to the login surface.
 */
export interface AccessDeniedProps {
  reason?: string | null;
  onTryAgain: () => void;
}

export function AccessDeniedScreen({ reason, onTryAgain }: AccessDeniedProps): JSX.Element {
  const detail = describeReason(reason);
  return (
    <main className="auth-screen" aria-labelledby="access-denied-title">
      <div className="auth-card">
        <div className="auth-brand" aria-hidden="true">Labz</div>
        <h1 id="access-denied-title" className="auth-title">
          Access denied
        </h1>
        <p className="auth-sub">{detail}</p>
        <button type="button" className="auth-button" onClick={onTryAgain}>
          Try again with a different account
        </button>
      </div>
    </main>
  );
}

function describeReason(reason: string | null | undefined): string {
  switch (reason) {
    case "rejected_allowlist":
      return "That Google account isn’t authorised to access this Labz deployment.";
    case "rejected_email_unverified":
      return "Google reports that email as unverified, so sign-in cannot continue.";
    case "rejected_state":
      return "The sign-in session expired before it could complete. Start over.";
    case "rate_limited":
      return "Too many sign-in attempts in a short window. Wait a minute and retry.";
    default:
      return "Sign-in could not be completed.";
  }
}
