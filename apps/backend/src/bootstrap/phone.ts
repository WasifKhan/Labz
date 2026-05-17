import type { AppConfig } from "../config.js";
import type { AuditLog } from "../services/audit.js";
import { PhoneService } from "../services/phone.js";

export function buildPhone(args: {
  config: AppConfig;
  audit: AuditLog;
}): PhoneService {
  return new PhoneService(args.config, args.audit);
}
