import type { AppConfig } from "../config.js";
import type { AuditLog } from "../services/audit.js";
import { BankingService } from "../services/banking.js";

export function buildBanking(args: {
  config: AppConfig;
  audit: AuditLog;
}): BankingService {
  return new BankingService(args.config, args.audit);
}
