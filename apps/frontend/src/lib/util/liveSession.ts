import { resetSessionId } from "./sessionId";

/**
 * Reset disposable frontend state before React hydrates the command
 * center. Persistent user preferences (appearance, permissions) are
 * intentionally left alone; live UI state starts fresh.
 */
export function initializeLiveSession(): void {
  resetSessionId();
  clearFocusHash();
}

function clearFocusHash(): void {
  if (typeof window === "undefined") return;
  const hash = window.location.hash.startsWith("#")
    ? window.location.hash.slice(1)
    : window.location.hash;
  if (!new URLSearchParams(hash).has("focus")) return;
  try {
    window.history.replaceState(
      null,
      "",
      window.location.pathname + window.location.search,
    );
  } catch {
    // If history is unavailable, React still initializes focus to
    // null; the stale hash just remains cosmetic.
  }
}
