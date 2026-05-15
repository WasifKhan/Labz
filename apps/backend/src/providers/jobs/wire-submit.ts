import type {
  ApplicantContact,
  ApplicationDocumentRef,
  CustomAnswer,
} from "@waz/contracts";

import type { ProviderConfig, ProviderSubmitOutcome } from "./types.js";

/**
 * Shared wire-submit primitives (ADR-0017).
 *
 * Every provider implementation reuses this module for:
 *   - Multipart form construction (Node 18+ has a global FormData
 *     and Blob; we wrap them so the per-provider code stays small).
 *   - Result classification (`fetch` → `ProviderSubmitOutcome`).
 *
 * Hard rules baked in here:
 *   - The body NEVER includes a stored API token. Every endpoint
 *     called by these helpers is documented as embedding-public.
 *   - The response body is read once for a status hint but is NOT
 *     returned to the caller verbatim — only a `reason` string with
 *     the wire status. Audit log shape stays personal-data-free.
 *   - Short timeout (the existing `cfg.timeoutMs`). No retries.
 */

export interface MultipartField {
  name: string;
  value: string | Blob;
  filename?: string;
}

/**
 * Build a fetch-compatible body from a list of form fields. Uses the
 * global `FormData` available in Node 18+; we type-check it loosely
 * here to keep the surface area portable.
 */
export function buildMultipart(fields: MultipartField[]): FormData {
  const form = new FormData();
  for (const f of fields) {
    if (typeof f.value === "string") {
      form.append(f.name, f.value);
    } else if (f.filename) {
      form.append(f.name, f.value, f.filename);
    } else {
      form.append(f.name, f.value);
    }
  }
  return form;
}

/**
 * POST a multipart form to `url`. Caller controls the field shape.
 * Returns a `ProviderSubmitOutcome`; never throws on a non-2xx
 * status. Network and abort errors are caught and surfaced as
 * `ok: false` with a short reason.
 */
export async function postMultipart(
  url: string,
  fields: MultipartField[],
  cfg: ProviderConfig,
  endpointShape: string,
): Promise<ProviderSubmitOutcome> {
  const f = cfg.fetchImpl ?? fetch;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), cfg.timeoutMs);
  try {
    const res = await f(url, {
      method: "POST",
      // Browsers / Node 18+ pick the correct multipart boundary
      // automatically when the body is a FormData; do NOT set
      // Content-Type manually.
      headers: {
        Accept: "application/json, text/plain;q=0.9, */*;q=0.5",
        "User-Agent": "waz-jobs/0.0",
      },
      body: buildMultipart(fields),
      signal: ac.signal,
    });
    // We read the response body so the socket releases promptly,
    // but we discard it after computing a length hint.
    let bodyLen = 0;
    try {
      const text = await res.text();
      bodyLen = text.length;
    } catch {
      bodyLen = 0;
    }
    if (res.ok) {
      return {
        ok: true,
        httpStatus: res.status,
        endpointShape,
        reason: `2xx response (${res.status}); ${bodyLen} response bytes (not logged).`,
      };
    }
    return {
      ok: false,
      httpStatus: res.status,
      endpointShape,
      reason: `Non-2xx response (HTTP ${res.status}); ${bodyLen} response bytes (not logged).`,
    };
  } catch (err) {
    const name = err instanceof Error ? err.name : "UnknownError";
    return {
      ok: false,
      httpStatus: null,
      endpointShape,
      reason: `Wire submit failed (${name}).`,
    };
  } finally {
    clearTimeout(t);
  }
}

/**
 * Pack the applicant contact into the form-field shape every
 * supported provider accepts. Each provider then maps these onto
 * its own field names (e.g. Greenhouse uses `first_name`, Lever
 * uses `name`). The intermediate dictionary keeps the per-provider
 * code easy to read.
 */
export interface NormalizedContactFields {
  firstName: string;
  lastName: string;
  fullName: string;
  email: string;
  phone: string | null;
  location: string | null;
  linkedinUrl: string | null;
  portfolioUrl: string | null;
  githubUrl: string | null;
}

export function normalizeContact(c: ApplicantContact): NormalizedContactFields {
  const firstName = (c.firstName ?? "").trim();
  const lastName = (c.lastName ?? "").trim();
  const fullName = `${firstName} ${lastName}`.trim();
  return {
    firstName,
    lastName,
    fullName,
    email: (c.email ?? "").trim(),
    phone: c.phone?.trim() || null,
    location: c.location?.trim() || null,
    linkedinUrl: c.linkedinUrl ?? null,
    portfolioUrl: c.portfolioUrl ?? null,
    githubUrl: c.githubUrl ?? null,
  };
}

/**
 * Turn an in-memory resume blob into a Blob the FormData can carry.
 * Returns null when no bytes are available (the caller decides
 * whether to fall back to a URL field or skip the file entirely).
 */
export function resumeAsBlob(
  bytes: Uint8Array | null,
  ref: ApplicationDocumentRef | null,
): { blob: Blob; filename: string } | null {
  if (!bytes) return null;
  const mimeType = ref?.mimeType ?? "application/pdf";
  const filename = ref?.name ?? "resume.pdf";
  return { blob: new Blob([bytes], { type: mimeType }), filename };
}

/**
 * Pack each custom answer into a per-provider field name produced by
 * `nameFn(questionId, label)`. Empty strings are dropped to avoid
 * sending blanks that look like real answers.
 */
export function packCustomAnswers(
  answers: CustomAnswer[],
  nameFn: (questionId: string, label: string) => string,
): MultipartField[] {
  const out: MultipartField[] = [];
  for (const a of answers) {
    const v = (a.value ?? "").trim();
    if (v.length === 0) continue;
    out.push({ name: nameFn(a.questionId, a.label), value: v });
  }
  return out;
}
