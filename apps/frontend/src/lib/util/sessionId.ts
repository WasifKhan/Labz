/**
 * Current live-instance chat session id.
 *
 * The backend still persists conversation rows as episodic memory,
 * but the visible command-center session is disposable. A browser
 * refresh, app reopen, or frontend restart starts with no latched
 * id, so the next chat call mints a fresh backend session instead
 * of silently continuing yesterday's UI thread.
 */

const STORAGE_KEY = "labz.chat.sessionId";
let currentSessionId: string | null = null;

export function resetSessionId(): void {
  currentSessionId = null;
  clearLegacyPersistentSessionId();
}

export function readSessionId(): string | null {
  return currentSessionId;
}

export function writeSessionId(id: string | null): void {
  currentSessionId = id && id.length >= 8 ? id : null;
  clearLegacyPersistentSessionId();
}

function clearLegacyPersistentSessionId(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // localStorage may be unavailable; ignore. The in-memory id is
    // already the source of truth for this live instance.
  }
}
