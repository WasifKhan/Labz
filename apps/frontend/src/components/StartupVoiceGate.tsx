import { useCallback, useEffect, useState, type ReactNode } from "react";

import {
  validateStartupVoice,
  type StartupVoiceGateState,
} from "../lib/voice/startup";

const STARTUP_VOICE_BOOT_GRACE_MS = 750;

export function StartupVoiceGate({ children }: { children: ReactNode }) {
  const gate = useStartupVoiceGate();

  if (gate.state.status === "ready") return <>{children}</>;

  const needsAction =
    gate.state.status === "audio-blocked" ||
    gate.state.status === "permission-needed";
  const canRetry = gate.state.status !== "checking";
  const title = titleFor(gate.state);
  const message = messageFor(gate.state);

  return (
    <main className="auth-screen voice-startup-screen" aria-labelledby="voice-startup-title">
      <div className="auth-card voice-startup-card">
        <div className="auth-brand" aria-hidden="true">Waz</div>
        <h1 id="voice-startup-title" className="auth-title">{title}</h1>
        <p className="auth-sub">{message}</p>
        {gate.state.status !== "checking" ? (
          <p className="voice-startup-status">
            Voice state: <span>{gate.state.status}</span>
          </p>
        ) : null}
        {canRetry ? (
          <button
            type="button"
            className="auth-button"
            onClick={gate.retry}
            disabled={gate.retrying}
          >
            {needsAction ? "Enable Waz voice" : "Retry voice startup"}
          </button>
        ) : null}
      </div>
    </main>
  );
}

function useStartupVoiceGate() {
  const [state, setState] = useState<StartupVoiceGateState>({ status: "checking" });
  const [retrying, setRetrying] = useState(false);

  const run = useCallback(async (userInitiated = false) => {
    if (userInitiated) setRetrying(true);
    if (!userInitiated) setState({ status: "checking" });
    try {
      setState(await validateStartupVoice({ userInitiated }));
    } catch {
      setState({
        status: "unknown-failure",
        adapterId: "unknown",
        message: "Waz voice startup failed for an unknown reason.",
      });
    } finally {
      if (userInitiated) setRetrying(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void run(false);
    }, STARTUP_VOICE_BOOT_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [run]);

  return {
    state,
    retrying,
    retry: () => void run(true),
  };
}

function titleFor(state: StartupVoiceGateState): string {
  switch (state.status) {
    case "checking":
      return "Starting Waz voice";
    case "ready":
      return "Waz voice ready";
    case "audio-blocked":
      return "Enable Waz voice";
    case "permission-needed":
      return "Voice permission needed";
    case "provider-failure":
      return "Voice provider failed";
    case "playback-failure":
      return "Voice playback failed";
    case "no-adapter":
      return "Voice unavailable";
    case "unknown-failure":
      return "Voice startup failed";
  }
}

function messageFor(state: StartupVoiceGateState): string {
  if (state.status === "checking") {
    return "Waz is validating speech playback before opening the command center.";
  }
  if (state.status === "ready") return "Waz can speak.";
  return state.message;
}
