// Typed contracts between Waz subsystems.
//
// Every public backend endpoint and every cross-subsystem boundary
// is described here. Clients consume these types — they never hand-
// roll request or response shapes. See apps/backend/CLAUDE.md and
// apps/frontend/CLAUDE.md.
//
// File layout: this file is a re-export barrel. The actual types
// live in per-domain files (`common.ts`, `health-status.ts`,
// `google.ts`, `jobs.ts`, `memory.ts`, …). Cross-domain imports
// inside the package use the `.js` suffix because the package is
// authored as ESM and compiles to `.js` outputs.

export * from "./common.js";
export * from "./health-status.js";
export * from "./integrations.js";
export * from "./weather.js";
export * from "./chat.js";
export * from "./chat-focus.js";
export * from "./voice.js";
export * from "./approvals.js";
export * from "./google.js";
export * from "./jobs.js";
export * from "./audit.js";
export * from "./banking.js";
export * from "./preferences.js";
export * from "./phone.js";
export * from "./health-metrics.js";
export * from "./social.js";
export * from "./memory.js";
export * from "./people.js";
export * from "./auth.js";
