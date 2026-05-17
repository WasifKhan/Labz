import type { AppConfig } from "../config.js";
import type { AuditLog } from "../services/audit.js";
import { HealthService } from "../services/health.js";

export function buildHealth(args: {
  config: AppConfig;
  audit: AuditLog;
}): HealthService {
  return new HealthService(args.config, args.audit);
}
