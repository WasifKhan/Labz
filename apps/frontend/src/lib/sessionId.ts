/**
 * Persistent chat session id (ADR-0021).
 *
 * The frontend holds a single client-stable session id in
 * `localStorage` so refreshes stay in the same conversation thread.
 * If the user explicitly clears their browser state, the next chat
 * call mints a fresh id (and the backend creates a new session
 * row). The backend echoes back the canonical id with every chat
 * response, so the frontend always latches whatever it gets.
 */

const STORAGE_KEY = "waz.chat.sessionId";

export function readSessionId(): string | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v && v.length >= 8 ? v : null;
  } catch {
    return null;
  }
}

export function writeSessionId(id: string | null): void {
  if (typeof localStorage === "undefined") return;
  try {
    if (id && id.length >= 8) {
      localStorage.setItem(STORAGE_KEY, id);
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // localStorage may be full or unavailable; ignore — the user
    // just stays in a fresh session on the next reload.
  }
}
