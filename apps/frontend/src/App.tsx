// Top-level component. Owns the ADR-0022 auth gate. Startup voice is
// attempted automatically after auth admits the command center; it
// never blocks the visual UI. Everything else lives in
// `components/home/`.

import { StartupVoiceGate } from "./components/startup";
import { useAuth } from "./lib/hooks";
import { LoginScreen } from "./components/auth/LoginScreen";
import { AccessDeniedScreen } from "./components/auth/AccessDeniedScreen";
import { LabzHome } from "./components/home/LabzHome";

// ---- ADR-0022: auth gate ----
//
// Public-but-private hosting: the Labz home page is mounted only
// when the request carries a valid session cookie. `/login` and
// `/access-denied` are the two public paths. Unauthenticated
// requests anywhere else fall back to the login screen.

export function App(): JSX.Element {
  const auth = useAuth();

  const path = typeof window === "undefined" ? "/" : window.location.pathname;
  const params =
    typeof window === "undefined"
      ? new URLSearchParams()
      : new URLSearchParams(window.location.search);
  const reason = params.get("reason");

  if (auth.status === "loading") {
    return <div className="auth-loading">Loading Labz…</div>;
  }

  if (auth.status === "error") {
    return (
      <main className="auth-screen" aria-label="Labz backend unreachable">
        <div className="auth-card">
          <div className="auth-brand" aria-hidden="true">Labz</div>
          <h1 className="auth-title">Backend unreachable</h1>
          <p className="auth-sub">{auth.message}</p>
          <button
            type="button"
            className="auth-button"
            onClick={() => void auth.refresh()}
          >
            Retry
          </button>
        </div>
      </main>
    );
  }

  if (auth.status === "unauthenticated") {
    if (path === "/access-denied") {
      return (
        <AccessDeniedScreen
          reason={reason}
          onTryAgain={() => {
            window.history.replaceState(null, "", "/login");
            void auth.refresh();
          }}
        />
      );
    }
    return (
      <LoginScreen
        loginConfigured={auth.loginConfigured}
        reason={reason}
        onSignIn={auth.signIn}
      />
    );
  }

  return (
    <StartupVoiceGate>
      <LabzHome />
    </StartupVoiceGate>
  );
}
