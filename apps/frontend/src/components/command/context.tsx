import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import type { FocusKind } from "../focus/types";

/**
 * Command context — the spine of the command-first interaction layer.
 *
 * Three responsibilities:
 *
 *   1. **Active-context handlers.** When a renderer mounts in the
 *      Focus Panel and exposes actionable behavior (draft a reply,
 *      send the reply, apply to this job, etc.), it registers a
 *      handler map here for the duration it is mounted. The Waz
 *      header parses commands like "send the email" and calls the
 *      matching handler.
 *
 *   2. **Active-context provider (ADR-0015).** When a renderer also
 *      has a *modifiable* surface (a draft body, a form, a structured
 *      object that natural-language commands can mutate), it
 *      additionally registers an `ActiveContextDescriptor` describing
 *      that surface and an `onModify(hint)` callback. The Waz header
 *      routes natural-language commands like "make it more concise"
 *      or "say I only want roles above 250K CAD" through that
 *      callback. The descriptor is read at command time so it always
 *      reflects the renderer's current state.
 *
 *   3. **Search entries.** Each rail module registers the list of
 *      items it is currently showing (gmail subjects, calendar event
 *      titles, jobs, accounts). The header's command parser uses these
 *      to resolve "open my calendar event with John" → an event id →
 *      `setFocus({ kind: "calendar-event", id })`.
 *
 * Handlers, descriptors, and entries are kept in refs so registration
 * does not cause re-renders. This keeps the renderer↔header wiring
 * cheap.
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

export interface CurrentSessionMessage {
  id: string;
  role: "user" | "assistant";
  speaker: "Wasif" | "Waz";
  content: string;
  status: "pending" | "sent" | "error";
}

/**
 * Structured snapshot of "what is the user currently looking at?"
 * Renderers publish one of these whenever they mount over a
 * focused item that natural-language commands can usefully modify.
 *
 * The shapes are deliberately small — they include only what the
 * orchestrator's intent classifier needs, not the renderer's full
 * internal state. Bodies (draft text, email content) are passed by
 * value because the orchestrator hands them straight to the
 * backend's modify endpoint and they fit comfortably in a few
 * kilobytes.
 */
export type ActiveContextDescriptor =
  | {
      kind: "gmail-message-draft";
      messageId: string;
      hasDraft: boolean;
      /** Current draft body (may be empty when hasDraft is false). */
      draftBody: string;
      recipientAddress: string;
      subject: string;
      threadId: string | null;
      /**
       * Apply a natural-language modification to the visible draft.
       * The renderer is responsible for the round-trip — calling the
       * backend, replacing its draft body, and briefly acknowledging
       * the change.
       */
      onModify(hint: string): Promise<void>;
    }
  | {
      kind: "gmail-message-view";
      messageId: string;
      subject: string;
      /** Present when the renderer opted into modifying view-state. */
      onModify?: (hint: string) => Promise<void>;
    }
  | {
      kind: "job";
      canonicalId: string;
      title: string;
      company: string;
      /** Verbs the orchestrator may dispatch directly. */
      supports: ReadonlyArray<CommandAction>;
      onModify?: (hint: string) => Promise<void>;
    }
  | {
      kind: "generic";
      label: string;
      onModify?: (hint: string) => Promise<void>;
    };

/** True iff the descriptor exposes an `onModify` channel. */
export function isModifiable(
  ctx: ActiveContextDescriptor | null,
): ctx is ActiveContextDescriptor & { onModify: (hint: string) => Promise<void> } {
  return Boolean(ctx && "onModify" in ctx && typeof ctx.onModify === "function");
}

export interface CommandContextValue {
  registerHandlers: (h: CommandHandlerMap) => () => void;
  getHandlers: () => CommandHandlerMap;
  registerEntries: (kind: FocusKind, entries: SearchEntry[]) => () => void;
  getEntries: (kind: FocusKind) => SearchEntry[];
  /**
   * Publish an active-context descriptor for the duration of the
   * caller's mount. `getter` is invoked at command time so the
   * descriptor always reflects current state — there is no need to
   * re-register on every draft-body keystroke.
   *
   * The latest registration wins. Returns an unregistration callback;
   * unregistering only clears the slot if the caller still owns it
   * (so a fast unmount of an old renderer doesn't accidentally clear
   * the new one's registration).
   */
  registerActiveContext: (
    getter: () => ActiveContextDescriptor | null,
  ) => () => void;
  /**
   * Read the current descriptor (or null if none). Called by the
   * Waz header at command time.
   */
  getActiveContext: () => ActiveContextDescriptor | null;
  sessionMessages: CurrentSessionMessage[];
  appendSessionMessage: (message: CurrentSessionMessage) => void;
  updateSessionMessage: (
    id: string,
    patch: Partial<Omit<CurrentSessionMessage, "id" | "role" | "speaker">>,
  ) => void;
  clearSessionMessages: () => void;
}

const CommandCtx = createContext<CommandContextValue | null>(null);

export function CommandProvider({ children }: { children: ReactNode }) {
  const handlersRef = useRef<CommandHandlerMap>({});
  const entriesRef = useRef<Partial<Record<FocusKind, SearchEntry[]>>>({});
  const activeContextRef = useRef<(() => ActiveContextDescriptor | null) | null>(
    null,
  );
  const [sessionMessages, setSessionMessages] = useState<CurrentSessionMessage[]>([]);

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

  const registerActiveContext = useCallback(
    (getter: () => ActiveContextDescriptor | null) => {
      activeContextRef.current = getter;
      const self = getter;
      return () => {
        // Only clear if we still own the slot. Prevents an old renderer's
        // cleanup from blowing away a new renderer's registration that
        // ran before the cleanup did (React StrictMode / fast switches).
        if (activeContextRef.current === self) {
          activeContextRef.current = null;
        }
      };
    },
    [],
  );

  const appendSessionMessage = useCallback((message: CurrentSessionMessage) => {
    setSessionMessages((prev) => [...prev, message]);
  }, []);

  const clearSessionMessages = useCallback(() => {
    setSessionMessages([]);
  }, []);

  const updateSessionMessage = useCallback(
    (
      id: string,
      patch: Partial<Omit<CurrentSessionMessage, "id" | "role" | "speaker">>,
    ) => {
      setSessionMessages((prev) =>
        prev.map((message) =>
          message.id === id ? { ...message, ...patch } : message,
        ),
      );
    },
    [],
  );

  const value = useMemo<CommandContextValue>(
    () => ({
      registerHandlers,
      getHandlers: () => handlersRef.current,
      registerEntries,
      getEntries: (kind) => entriesRef.current[kind] ?? [],
      registerActiveContext,
      getActiveContext: () => {
        const getter = activeContextRef.current;
        if (!getter) return null;
        try {
          return getter();
        } catch {
          // A renderer's getter should never throw; if it does, treat
          // it as "no active context" rather than crashing the parser.
          return null;
        }
      },
      sessionMessages,
      appendSessionMessage,
      updateSessionMessage,
      clearSessionMessages,
    }),
    [
      appendSessionMessage,
      clearSessionMessages,
      registerHandlers,
      registerEntries,
      registerActiveContext,
      sessionMessages,
      updateSessionMessage,
    ],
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
