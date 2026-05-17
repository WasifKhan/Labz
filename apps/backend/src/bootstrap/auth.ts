import type { FastifyInstance } from "fastify";

import type { AppConfig } from "../config.js";
import {
  assertGmailAttachmentInvariants,
  assertProductionAuthInvariants,
  registerSecurityHooks,
} from "../middleware/security.js";
import type { AuditLog } from "../services/audit.js";
import { AuthService } from "../services/auth/index.js";

export {
  assertGmailAttachmentInvariants,
  assertProductionAuthInvariants,
  registerSecurityHooks,
};

export function buildAuth(config: AppConfig, audit: AuditLog): AuthService {
  return new AuthService(config, audit);
}

export async function installSecurityHooks(
  app: FastifyInstance,
  args: { config: AppConfig; auth: AuthService },
): Promise<void> {
  await registerSecurityHooks(app, args);
}
