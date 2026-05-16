// Shared JSON-body helpers for Fastify route handlers.
//
// These were originally inlined at the bottom of routes/google.ts
// where the mutation surfaces use them ~90 times. Promoted here so
// other route modules can reuse the same validation posture instead
// of hand-rolling `body || typeof body !== "object"` guards.

import { ValidationError } from "../errors.js";

/**
 * Assert that `body` is a JSON object (not null, not an array) and
 * narrow its type for downstream field reads. Routes that accept a
 * structured body but treat missing fields as their own kind of
 * validation error should call this first.
 */
export function jsonObject<T>(body: unknown): Partial<T> & Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError("request body must be a JSON object");
  }
  return body as Partial<T> & Record<string, unknown>;
}

/** Read a string field. Returns `""` when missing — the route layer
 *  forwards that into the service, which is responsible for the
 *  "<field> is required" message. */
export function stringField(body: Record<string, unknown>, key: string): string {
  const v = body[key];
  return typeof v === "string" ? v : "";
}

/** Read an optional string field. Returns `undefined` for any
 *  non-string. */
export function optionalString(
  body: Record<string, unknown>,
  key: string,
): string | undefined {
  const v = body[key];
  return typeof v === "string" ? v : undefined;
}

/** Read a string-array field, dropping any non-string entries. Missing
 *  field → `[]`. */
export function arrayField(body: Record<string, unknown>, key: string): string[] {
  const v = body[key];
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string");
}

/** Require `v` to be a non-empty string, otherwise throw a typed
 *  `ValidationError` mentioning the field name. */
export function requireString(v: unknown, name: string): string {
  if (typeof v !== "string" || v.length === 0) {
    throw new ValidationError(`${name} is required`);
  }
  return v;
}

/** Require `v` to be a JSON object (not array, not null), otherwise
 *  throw a typed `ValidationError`. */
export function requireObject<T>(v: unknown, name: string): T {
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    throw new ValidationError(`${name} must be a JSON object`);
  }
  return v as T;
}
