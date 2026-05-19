// Shared fetch boundary for the frontend API layer.
// Per ADR-0036, this is the only file under apps/frontend/src/ that
// issues fetch() against the backend (the documented exception is
// lib/voice/adapters/serverTts.ts which streams audio).

import type { ErrorEnvelope } from "@labz/contracts";

export type Loadable<T> =
  | { state: "loading" }
  | { state: "ok"; value: T }
  | { state: "error"; message: string; code?: string };

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/**
 * Resolve the URL the browser should hit (ADR-0022).
 *
 * In the local Compose / Vite dev setup, the dev server proxies
 * `/api/*` to the backend so we keep using relative paths. In the
 * production split deployment, the frontend is served from a
 * different origin (Vercel) and `VITE_BACKEND_URL` is the backend
 * host — request paths are prefixed with it. Trailing slashes on
 * the env value are normalised so config errors don't produce
 * `https://api.labz.ai//api/foo`.
 */
export const BACKEND_BASE = ((): string => {
  const raw = (import.meta as ImportMeta & { env: Record<string, string | undefined> }).env
    ?.VITE_BACKEND_URL;
  if (!raw) return "";
  if (typeof raw !== "string") return "";
  if (raw === "http://backend:4000") return "";
  return raw.replace(/\/$/, "");
})();

export function buildUrl(path: string): string {
  if (!BACKEND_BASE) return path;
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  return BACKEND_BASE + (path.startsWith("/") ? path : `/${path}`);
}

/**
 * 401 listeners — registered by `useAuth` so the SPA can redirect
 * to /login when the session cookie is missing or expired. We avoid
 * a hard `window.location.href` from here so tests don't need a
 * navigator stub.
 */
type UnauthorizedListener = () => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();
export function onUnauthorized(fn: UnauthorizedListener): () => void {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
}

export async function request<T>(
  path: string,
  init?: RequestInit & { multipart?: boolean },
): Promise<T> {
  const { multipart, ...rest } = init ?? {};
  // For multipart bodies the browser must pick the Content-Type so the
  // multipart boundary is generated correctly; for everything else we
  // default to application/json when a body is present.
  const wantsJsonContentType = !multipart && Boolean(rest.body);
  const res = await fetch(buildUrl(path), {
    ...rest,
    cache: "no-store",
    // ADR-0022: cross-origin requests must carry the session cookie.
    // Same-origin requests treat `include` the same as `same-origin`.
    credentials: "include",
    headers: {
      Accept: "application/json",
      ...(wantsJsonContentType ? { "Content-Type": "application/json" } : {}),
      ...(rest.headers ?? {}),
    },
  });
  if (!res.ok) {
    let code: string | undefined;
    let message = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as ErrorEnvelope;
      if (body?.error) {
        code = body.error.code;
        message = body.error.message;
      }
    } catch {
      // body wasn't JSON; keep the HTTP status message
    }
    if (res.status === 401 && !path.startsWith("/api/auth/")) {
      for (const fn of unauthorizedListeners) {
        try {
          fn();
        } catch {
          /* listener errors must not break the original failure */
        }
      }
    }
    throw new ApiError(message, code, res.status);
  }
  return (await res.json()) as T;
}

export function errorMessage(e: unknown): { message: string; code?: string } {
  if (e instanceof ApiError) return { message: e.message, code: e.code };
  if (e instanceof Error) return { message: e.message };
  return { message: String(e) };
}
