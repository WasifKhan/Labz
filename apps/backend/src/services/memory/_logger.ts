// Shared logger seam for background memory services.
//
// Each of the long-running memory services (drive-sync, gmail-sync,
// scheduler, context-bootstrap) accepts an injected logger so the
// service itself stays runtime-agnostic — `server.ts` plumbs in the
// Fastify pino logger; tests pass the `noopBackgroundLogger`.
//
// Previously each service defined its own `{Foo}Logger` interface +
// matching `noopLogger`. Same shape, four copies. Consolidated here.
//
// Per-service type aliases are re-exported so existing imports
// (`DriveSyncLogger`, `GmailSyncLogger`, …) keep working without
// touching callers.

export interface BackgroundLogger {
  info: (obj: Record<string, unknown>, msg: string) => void;
  warn: (obj: Record<string, unknown>, msg: string) => void;
  error: (obj: Record<string, unknown>, msg: string) => void;
}

export const noopBackgroundLogger: BackgroundLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/**
 * Wrap a Fastify-shaped logger (pino) into the `BackgroundLogger`
 * shape. The signatures already match; this exists so `server.ts`
 * stops repeating the four-line lambda block per service.
 */
export function fromFastifyLogger(log: {
  info: (obj: Record<string, unknown>, msg: string) => void;
  warn: (obj: Record<string, unknown>, msg: string) => void;
  error: (obj: Record<string, unknown>, msg: string) => void;
}): BackgroundLogger {
  return {
    info: (obj, msg) => log.info(obj, msg),
    warn: (obj, msg) => log.warn(obj, msg),
    error: (obj, msg) => log.error(obj, msg),
  };
}

/**
 * Shared permission guard for the background memory services. Every
 * `services/memory/<service>` historically declared an identical
 * `private allow(actionClass)` that authorised via
 * `permissions.authorize` and threw a plain `Error` with the service
 * label on any non-allow decision.
 *
 * The thrown shape is preserved byte-for-byte:
 *
 *     new Error(`${serviceLabel} action no longer authorized: ${actionClass}`)
 *
 * so existing tests that string-match the error message keep passing.
 * Call from each memory service with its existing label (e.g.
 * `"conversation"`, `"drive-sync"`, `"memory"`).
 */
import { authorize } from "../permissions.js";

export function assertMemoryAllow(
  actionClass: string,
  serviceLabel: string,
): void {
  const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);
  if (outcome.decision !== "allow") {
    throw new Error(
      `${serviceLabel} action no longer authorized: ${actionClass}`,
    );
  }
}
