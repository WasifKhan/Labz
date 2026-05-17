import type { AppConfig } from "../config.js";
import type { SpeechProvider } from "../providers/openai-speech.js";
import type { AuditLog } from "../services/audit.js";
import { OpenAiVoiceService, type VoiceService } from "../services/voice.js";

export function buildVoice(args: {
  config: AppConfig;
  speech: SpeechProvider;
  audit: AuditLog;
}): VoiceService {
  return new OpenAiVoiceService(args.config, args.speech, args.audit);
}
