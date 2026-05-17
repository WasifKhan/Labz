import type { AppConfig } from "../config.js";
import type { AuditLog } from "../services/audit.js";
import { SocialService } from "../services/social.js";

export function buildSocial(args: {
  config: AppConfig;
  audit: AuditLog;
}): SocialService {
  return new SocialService(args.config, args.audit);
}
