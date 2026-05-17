// Façade — the actual implementations live in the three per-domain
// submodules. See ./_attachment-limits.ts (caps/rate-limit constants
// + the StageFailureCode union), ./_attachment-mime.ts (allowlist /
// sniffing / sanitization helpers), and ./_attachment-handle-store.ts
// (the `AttachmentStageService` class — the ADR-0030 §3.1 single-path
// handle store).
//
// External consumers continue to import from this path; the public
// surface is identical (StageFailureCode, AttachmentStageInput,
// AttachmentStageServiceDependencies, AttachmentStageError,
// AttachmentStageService, sanitizeFilename, canonicaliseMime,
// detectOoxmlMacroPart, ATTACHMENT_STAGE_LIMITS, plus the
// ValidationError / NotFoundError re-exports kept for tests).

export * from "./_attachment-limits.js";
export * from "./_attachment-mime.js";
export * from "./_attachment-handle-store.js";
export { ValidationError, NotFoundError } from "../../errors.js";
