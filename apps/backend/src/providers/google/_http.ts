import { OAuthUpstreamError } from "./oauth-client.js";

/**
 * Shared HTTP helpers for Google surface clients.
 *
 * See providers/google/surfaces.ts for the full ADR-0004 / ADR-0009
 * preamble. This file holds the cross-surface primitives (auth header
 * builder, JSON-bodied request helpers, response-shape helpers).
 *
 * Drive-specific helpers (multipart body builder) live in
 * drive-surface.ts, not here.
 */

export const GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1";
export const CALENDAR_BASE = "https://www.googleapis.com/calendar/v3";
export const DRIVE_BASE = "https://www.googleapis.com/drive/v3";
export const DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3";
export const DOCS_BASE = "https://docs.googleapis.com/v1";
export const PEOPLE_BASE = "https://people.googleapis.com/v1";

export const DEFAULT_LIMIT = 5;
export const MAX_LIMIT = 10;

export interface SurfaceClientDeps {
  fetchImpl?: typeof fetch;
}

export function authHeaders(accessToken: string): Record<string, string> {
  return { Authorization: `Bearer ${accessToken}`, Accept: "application/json" };
}

export async function getJson<T>(
  url: string,
  accessToken: string,
  fetchImpl: typeof fetch,
): Promise<T> {
  const res = await fetchImpl(url, { headers: authHeaders(accessToken) });
  if (!res.ok) {
    let code: string | null = null;
    try {
      const body = (await res.json()) as { error?: { status?: string; message?: string } };
      code = body?.error?.status ?? null;
    } catch {
      // ignore
    }
    throw new OAuthUpstreamError(res.status, code, `Google API ${res.status}`);
  }
  return (await res.json()) as T;
}

export async function sendJson<TBody, TResponse>(
  url: string,
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  accessToken: string,
  body: TBody | undefined,
  fetchImpl: typeof fetch,
): Promise<TResponse> {
  const init: RequestInit = {
    method,
    headers: {
      ...authHeaders(accessToken),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
  const res = await fetchImpl(url, init);
  if (!res.ok) {
    let code: string | null = null;
    try {
      const errBody = (await res.json()) as { error?: { status?: string } };
      code = errBody?.error?.status ?? null;
    } catch {
      // ignore
    }
    throw new OAuthUpstreamError(res.status, code, `Google API ${method} ${res.status}`);
  }
  // DELETE often returns 204 with no body.
  if (res.status === 204) return undefined as TResponse;
  const text = await res.text();
  if (!text) return undefined as TResponse;
  return JSON.parse(text) as TResponse;
}

export function clampLimit(n: number | undefined, maxOverride?: number): number {
  const max = maxOverride ?? MAX_LIMIT;
  if (typeof n !== "number" || !Number.isFinite(n)) return Math.min(DEFAULT_LIMIT, max);
  return Math.min(Math.max(Math.floor(n), 1), max);
}
