import { getVoiceAgent } from "./agent";
import type { VoiceValidationResult } from "./adapters/types";

export type StartupVoiceGateState =
  | { status: "checking" }
  | { status: "ready"; adapterId: string }
  | { status: "permission-needed"; adapterId: string; message: string }
  | { status: "audio-blocked"; adapterId: string; message: string }
  | { status: "provider-failure"; adapterId: string; message: string }
  | { status: "playback-failure"; adapterId: string; message: string }
  | { status: "no-adapter"; adapterId: string; message: string }
  | { status: "unknown-failure"; adapterId: string; message: string };

export interface StartupVoiceValidatorOptions {
  readonly userInitiated?: boolean;
  /**
   * Override the utterance used to validate playback. Callers
   * (e.g. LabzHeader) pass the wakeup greeting so the audio the user
   * hears on unlock is the personalized line, not a placeholder.
   */
  readonly text?: string;
}

export type StartupVoiceValidator = (
  opts?: StartupVoiceValidatorOptions,
) => Promise<StartupVoiceGateState>;

const STARTUP_VALIDATION_TEXT = "Hey, I'm here now.";

let readyAdapterId: string | null = null;
let validationInFlight: Promise<StartupVoiceGateState> | null = null;
let validatorOverride: StartupVoiceValidator | null = null;

export async function validateStartupVoice(
  opts: StartupVoiceValidatorOptions = {},
): Promise<StartupVoiceGateState> {
  if (readyAdapterId) return { status: "ready", adapterId: readyAdapterId };
  if (validationInFlight) return validationInFlight;
  validationInFlight = runStartupValidation(opts).finally(() => {
    validationInFlight = null;
  });
  return validationInFlight;
}

export function startupVoiceReady(): boolean {
  return Boolean(readyAdapterId);
}

async function runStartupValidation(
  opts: StartupVoiceValidatorOptions,
): Promise<StartupVoiceGateState> {
  if (validatorOverride) {
    const state = await validatorOverride(opts);
    if (state.status === "ready") readyAdapterId = state.adapterId;
    return state;
  }

  const result = await getVoiceAgent().validateStartup(
    opts.text?.trim() || STARTUP_VALIDATION_TEXT,
    { userInitiated: opts.userInitiated },
  );
  const state = toGateState(result);
  if (state.status === "ready") readyAdapterId = state.adapterId;
  return state;
}

export function __resetStartupVoiceForTests(): void {
  readyAdapterId = null;
  validationInFlight = null;
  validatorOverride = null;
}

export function __setStartupVoiceValidatorForTests(
  validator: StartupVoiceValidator | null,
): void {
  validatorOverride = validator;
  readyAdapterId = null;
}

function toGateState(result: VoiceValidationResult): StartupVoiceGateState {
  switch (result.status) {
    case "ready":
      return { status: "ready", adapterId: result.adapterId };
    case "permission-needed":
      return {
        status: "permission-needed",
        adapterId: result.adapterId,
        message: "Labz needs browser permission before voice can start.",
      };
    case "audio-blocked":
      return {
        status: "audio-blocked",
        adapterId: result.adapterId,
        message: "The browser blocked startup audio until you enable Labz voice.",
      };
    case "provider-failure":
      return {
        status: "provider-failure",
        adapterId: result.adapterId,
        message: "Labz could not synthesize startup speech.",
      };
    case "playback-failure":
      return {
        status: "playback-failure",
        adapterId: result.adapterId,
        message: "Labz received audio but could not play it.",
      };
    case "no-adapter":
      return {
        status: "no-adapter",
        adapterId: result.adapterId,
        message: "This browser does not expose a usable Labz voice adapter.",
      };
    case "unknown-failure":
      return {
        status: "unknown-failure",
        adapterId: result.adapterId,
        message: "Labz voice startup failed for an unknown reason.",
      };
  }
}
