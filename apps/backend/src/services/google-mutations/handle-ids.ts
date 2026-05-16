import { ValidationError } from "../../errors.js";

/**
 * Shared validator for ADR-0030 attachment handle id lists. Returns
 * the trimmed handle ids in order; throws `ValidationError` when an
 * element is the wrong shape, too long, or when the list crosses the
 * §1 per-message cap. Called by every route / service that accepts
 * `attachments: string[]` on a Gmail send / draft-create request.
 *
 * Format constraints:
 *   - each id is `[A-Za-z0-9._:-]+`
 *   - each id is <= 128 chars
 *   - the list is <= `opts.max` ids (default 10, the ADR-0030 §1 cap)
 */
export function parseHandleIds(
  raw: unknown,
  opts?: { max?: number },
): string[] {
  if (!Array.isArray(raw)) return [];
  const max = opts?.max ?? 10;
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string") continue;
    const trimmed = v.trim();
    if (!trimmed) continue;
    if (trimmed.length > 128) {
      throw new ValidationError("attachment handle id is too long");
    }
    if (!/^[A-Za-z0-9._:-]+$/.test(trimmed)) {
      throw new ValidationError("attachment handle id contains invalid characters");
    }
    out.push(trimmed);
    if (out.length > max) {
      throw new ValidationError(
        `at most ${max} attachment handles per message (ADR-0030 §1)`,
      );
    }
  }
  return out;
}
