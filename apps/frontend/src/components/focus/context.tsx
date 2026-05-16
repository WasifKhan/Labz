import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { ReactNode } from "react";

import type { FocusKind, FocusSelection, FocusState } from "./types";

interface FocusContextValue {
  focus: FocusState;
  /** Replace the focus with this selection (or null to return to idle). */
  setFocus: (next: FocusState) => void;
  /** Clear the focus and return to the idle Waz state. */
  clearFocus: () => void;
  /**
   * Helper for module rail click handlers: identical to setFocus
   * except it ignores a click on the already-focused item (so the
   * user can click the same item again as a "close").
   */
  toggleFocus: (next: FocusSelection) => void;
}

const FocusContext = createContext<FocusContextValue | null>(null);

export function FocusProvider({ children }: { children: ReactNode }) {
  // Lazy initializer hydrates the focus from the URL hash so a refresh
  // re-opens the same item the user was looking at. Server-rendered
  // contexts (SSR / tests without a `window`) fall back to null.
  const [focus, setFocus] = useState<FocusState>(() => readHashFocus());

  const clearFocus = useCallback(() => setFocus(null), []);
  const toggleFocus = useCallback((next: FocusSelection) => {
    setFocus((prev) => computeNextFocus(prev, next));
  }, []);

  // Mirror focus → URL hash so the back button + reload work.
  useEffect(() => {
    if (typeof window === "undefined") return;
    writeHashFocus(focus);
  }, [focus]);

  // React to back / forward (hashchange) — sync the focus to the new hash.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onHash = () => {
      setFocus((prev) => {
        const next = readHashFocus();
        if (sameFocus(prev, next)) return prev;
        return next;
      });
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // Escape clears the focus from anywhere on the page — matches the
  // "Back to Waz" button in the panel header. Mounted at the document
  // level so it works even when nothing inside the focus panel has
  // browser focus (e.g. operator is still hovering a rail item).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      // Don't hijack inputs / textareas — the user might be typing.
      const t = ev.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) {
        return;
      }
      setFocus((prev) => (prev ? null : prev));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const value = useMemo<FocusContextValue>(
    () => ({ focus, setFocus, clearFocus, toggleFocus }),
    [focus, clearFocus, toggleFocus],
  );
  return <FocusContext.Provider value={value}>{children}</FocusContext.Provider>;
}

export function useFocus(): FocusContextValue {
  const ctx = useContext(FocusContext);
  if (!ctx) {
    throw new Error(
      "useFocus must be called inside <FocusProvider>. See " +
        "apps/frontend/src/components/focus/context.tsx.",
    );
  }
  return ctx;
}

// ---- Pure helpers (exported for unit tests) --------------------------

/**
 * Helper for module rails to know whether a given item is currently
 * the focused one (so they can style it as "active" in the rail).
 */
export function isFocused(focus: FocusState, candidate: FocusSelection): boolean {
  return Boolean(
    focus && focus.kind === candidate.kind && focus.id === candidate.id,
  );
}

/**
 * Reducer for `toggleFocus`: clicking the focused item again clears
 * focus (idiomatic "close" behavior); any other click replaces.
 *
 * Pure — exported for unit tests.
 */
export function computeNextFocus(
  prev: FocusState,
  next: FocusSelection,
): FocusState {
  if (prev && prev.kind === next.kind && prev.id === next.id) return null;
  return next;
}

/**
 * Same focus? Both null, or matching kind+id (payload is renderer-
 * internal and may differ between sources).
 */
export function sameFocus(a: FocusState, b: FocusState): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.kind === b.kind && a.id === b.id;
}

// ---- URL hash sync ---------------------------------------------------

const KNOWN_KINDS: ReadonlySet<FocusKind> = new Set<FocusKind>([
  "gmail-message",
  "gmail-compose",
  "calendar-event",
  "drive-file",
  "job",
  "jobs-history",
  "bank-account",
  "approval",
  "profile",
]);

/**
 * Build the hash string for a focus selection. `null` → empty string.
 * Format: `focus=<kind>:<id>` — `id` is URL-encoded so colons and
 * slashes in ATS ids survive the round-trip.
 */
export function stringifyFocusHash(focus: FocusState): string {
  if (!focus) return "";
  return `focus=${focus.kind}:${encodeURIComponent(focus.id)}`;
}

/**
 * Parse a hash string back into a focus selection. Unknown kinds and
 * malformed input return null. Payloads are never reconstructed —
 * renderers re-fetch from id (the trade-off for shareable links).
 */
export function parseFocusHash(hash: string): FocusState {
  const cleaned = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!cleaned) return null;
  const params = new URLSearchParams(cleaned);
  const focus = params.get("focus");
  if (!focus) return null;
  const idx = focus.indexOf(":");
  if (idx < 1) return null;
  const kind = focus.slice(0, idx);
  const rawId = focus.slice(idx + 1);
  if (!KNOWN_KINDS.has(kind as FocusKind)) return null;
  let id: string;
  try {
    id = decodeURIComponent(rawId);
  } catch {
    return null;
  }
  if (!id) return null;
  return { kind: kind as FocusKind, id } as FocusSelection;
}

function readHashFocus(): FocusState {
  if (typeof window === "undefined") return null;
  return parseFocusHash(window.location.hash);
}

function writeHashFocus(focus: FocusState): void {
  if (typeof window === "undefined") return;
  const next = stringifyFocusHash(focus);
  const current = window.location.hash.startsWith("#")
    ? window.location.hash.slice(1)
    : window.location.hash;
  if (current === next) return;
  if (!next) {
    // Strip the hash entirely so the URL is clean when nothing is focused.
    history.replaceState(
      null,
      "",
      window.location.pathname + window.location.search,
    );
    return;
  }
  history.replaceState(null, "", `#${next}`);
}
