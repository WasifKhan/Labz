import { useEffect, type ReactNode } from "react";

import { validateStartupVoice } from "../lib/voice/startup";

export function StartupVoiceGate({ children }: { children: ReactNode }) {
  useEffect(() => {
    void validateStartupVoice({ userInitiated: false }).catch(() => {
      // Best-effort startup announcement. Text UI still wins.
    });
  }, []);

  return <>{children}</>;
}
