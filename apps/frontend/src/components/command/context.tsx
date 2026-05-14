import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  type ReactNode,
} from "react";

import type { FocusKind } from "../focus/types";

/**
 * Command context — the spine of the command-first interaction layer.
 *
 * Two responsibilities:
 *
 *   1. **Active-context handlers.** When a renderer mounts in the
 *      Focus Panel and exposes actionable behavior (draft a reply,
 *      send the reply, apply to this job, etc.), it registers a
 *      handler map here for the duration it is mounted. The Waz
 *      header parses commands like "send the email" and calls the
 *      matching handler.
 *
 *   2. **Search entries.** Each rail module registers the list of
 *      items it is currently showing (gmail subjects, calendar event
 *      titles, jobs, accounts). The header's command parser uses these
 *      to resolve "open my calendar event with John" → an event id →
 *      `setFocus({ kind: "calendar-event", id })`.
 *
 * Handlers and entries are kept in refs so registration does not
 * cause re-renders. This keeps the renderer↔header wiring cheap.
 */

export type CommandAction = "draft" | "send" | "apply" | "cancel";

export type CommandHandlerMap = Partial<
  Record<CommandAction, () => void | Promise<void>>
>;

export interface SearchEntry {
  id: string;
  /** Free-text label used by the parser's fuzzy match. */
  label: string;
}

export interface CommandContextValue {
  registerHandlers: (h: CommandHandlerMap) => () => void;
  getHandlers: () => CommandHandlerMap;
  registerEntries: (kind: FocusKind, entries: SearchEntry[]) => () => void;
  getEntries: (kind: FocusKind) => SearchEntry[];
}

const CommandCtx = createContext<CommandContextValue | null>(null);

export function CommandProvider({ children }: { children: ReactNode }) {
  const handlersRef = useRef<CommandHandlerMap>({});
  const entriesRef = useRef<Partial<Record<FocusKind, SearchEntry[]>>>({});

  const registerHandlers = useCallback((h: CommandHandlerMap) => {
    const keys = Object.keys(h) as CommandAction[];
    handlersRef.current = { ...handlersRef.current, ...h };
    return () => {
      const next: CommandHandlerMap = { ...handlersRef.current };
      for (const k of keys) delete next[k];
      handlersRef.current = next;
    };
  }, []);

  const registerEntries = useCallback(
    (kind: FocusKind, entries: SearchEntry[]) => {
      entriesRef.current = { ...entriesRef.current, [kind]: entries };
      return () => {
        const next = { ...entriesRef.current };
        delete next[kind];
        entriesRef.current = next;
      };
    },
    [],
  );

  const value = useMemo<CommandContextValue>(
    () => ({
      registerHandlers,
      getHandlers: () => handlersRef.current,
      registerEntries,
      getEntries: (kind) => entriesRef.current[kind] ?? [],
    }),
    [registerHandlers, registerEntries],
  );

  return <CommandCtx.Provider value={value}>{children}</CommandCtx.Provider>;
}

export function useCommand(): CommandContextValue {
  const ctx = useContext(CommandCtx);
  if (!ctx) {
    throw new Error(
      "useCommand must be called inside <CommandProvider>. See " +
        "apps/frontend/src/components/command/context.tsx.",
    );
  }
  return ctx;
}
