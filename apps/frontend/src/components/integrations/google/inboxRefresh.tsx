import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import type { ReactNode } from "react";

/**
 * Cross-component signal: a successful reply (or any other Gmail
 * mutation that changes inbox state) should refetch the rail's
 * Gmail list so the unread tab reflects the new state immediately.
 *
 * Consumed by `useGoogleRail` (re-fires its `gmail` fetches when the
 * key bumps) and triggered by renderers that mutate Gmail state
 * (e.g. `GmailMessageRenderer` after a confirmed send).
 *
 * Lives in its own module to keep `GoogleWorkspace.tsx` shell-shaped
 * and to break what would otherwise be a circular import between
 * `useGoogleRail.ts` and the shell (the hook consumes this context;
 * the shell renders both the provider and the rails that use it).
 */
interface InboxRefreshContextValue {
  /** Monotonic counter; bumps drive re-fetch of inbox snippets. */
  refreshKey: number;
  /** Bump the key so any inbox listeners refetch. */
  requestRefresh: () => void;
}

const InboxRefreshContext = createContext<InboxRefreshContextValue>({
  refreshKey: 0,
  requestRefresh: () => {},
});

export function InboxRefreshProvider({ children }: { children: ReactNode }) {
  const [refreshKey, setRefreshKey] = useState(0);
  const requestRefresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);
  const value = useMemo(
    () => ({ refreshKey, requestRefresh }),
    [refreshKey, requestRefresh],
  );
  return (
    <InboxRefreshContext.Provider value={value}>
      {children}
    </InboxRefreshContext.Provider>
  );
}

export function useInboxRefresh(): InboxRefreshContextValue {
  return useContext(InboxRefreshContext);
}
