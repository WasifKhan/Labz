import type { FastifyInstance } from "fastify";

import { registerAttachmentRoutes } from "./attachment.js";
import { registerAuthRoutes } from "./auth.js";
import { registerCalendarRoutes } from "./calendar.js";
import { registerContactsRoutes } from "./contacts.js";
import { registerDocsRoutes } from "./docs.js";
import { registerDriveRoutes } from "./drive.js";
import { registerGmailReadRoutes } from "./gmail-read.js";
import { registerGmailWriteRoutes } from "./gmail-write.js";

export async function registerGoogleRoutes(app: FastifyInstance): Promise<void> {
  // Registration order: auth → attachment → gmail-read → gmail-write
  // → calendar → drive → docs → contacts. Order matters for Fastify
  // schema collision detection.
  await registerAuthRoutes(app);
  await registerAttachmentRoutes(app);
  await registerGmailReadRoutes(app);
  await registerGmailWriteRoutes(app);
  await registerCalendarRoutes(app);
  await registerDriveRoutes(app);
  await registerDocsRoutes(app);
  await registerContactsRoutes(app);
}
