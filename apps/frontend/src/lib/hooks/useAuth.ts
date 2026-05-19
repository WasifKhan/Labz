import { useEffect, useState, useCallback } from "react";
import type { AuthSessionResponse } from "@labz/contracts";

import { api, ApiError, onUnauthorized } from "../api";

/**
 * Application sign-in state (ADR-0022).
 *
 * Single-purpose hook: fetch /api/auth/session once on mount, expose
 * the result to the gate in App.tsx. On any 401 from a subsequent
 * API call (e.g., session expiry mid-session), the hook flips back
 * to `unauthenticated` so the SPA can re-render the login screen
 * without a hard reload.
 */
export type AuthState =
  | { status: "loading" }
  | {
      status: "authenticated";
      email: string;
      name: string | null;
      expiresAt: number;
    }
  | {
      status: "unauthenticated";
      production: boolean;
      loginConfigured: boolean;
    }
  | { status: "error"; message: string };

export function useAuth(): AuthState & {
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
  signIn: () => Promise<void>;
} {
  const [state, setState] = useState<AuthState>({ status: "loading" });

  const refresh = useCallback(async () => {
    try {
      const r = await api.auth.session();
      if (r.authenticated && r.email && typeof r.expiresAt === "number") {
        setState({
          status: "authenticated",
          email: r.email,
          name: r.name,
          expiresAt: r.expiresAt,
        });
      } else {
        setState(toUnauthenticated(r));
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setState({
          status: "unauthenticated",
          production: false,
          loginConfigured: false,
        });
        return;
      }
      setState({
        status: "error",
        message: err instanceof Error ? err.message : "Failed to check session",
      });
    }
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api.auth.logout();
    } catch {
      // best-effort; cookie is HttpOnly so the SPA can't clear it
      // directly. Refreshing will discover the cleared session.
    }
    await refresh();
  }, [refresh]);

  const signIn = useCallback(async () => {
    const r = await api.auth.loginUrl();
    // Full-page redirect to Google. The browser handles the rest.
    window.location.href = r.url;
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    return onUnauthorized(() => {
      setState({
        status: "unauthenticated",
        production: false,
        loginConfigured: false,
      });
    });
  }, []);

  return { ...state, refresh, signOut, signIn };
}

function toUnauthenticated(r: AuthSessionResponse): AuthState {
  return {
    status: "unauthenticated",
    production: r.production,
    loginConfigured: r.loginConfigured,
  };
}
