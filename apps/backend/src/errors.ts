import type { ErrorCode, ErrorEnvelope } from "@labz/contracts";

/**
 * Typed application errors. Routes and services throw these; the
 * Fastify error handler converts them to ErrorEnvelope responses.
 *
 * Hard rule: error messages and details are safe-for-display. They
 * NEVER include secrets, full request bodies, full sensitive payloads,
 * or upstream stack traces. See docs/security/audit-logging.md §3.
 */
export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: ErrorCode;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    statusCode: number,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("validation_error", 400, message, details);
  }
}

export class NotFoundError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("not_found", 404, message, details);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Authentication required") {
    super("unauthorized", 401, message);
  }
}

export class ForbiddenError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("forbidden", 403, message, details);
  }
}

/**
 * Thrown when a route requires a fresh approval for a medium- or
 * high-risk action. Carries the approval id so the client can render
 * the approval surface.
 */
export class ApprovalRequiredError extends AppError {
  constructor(approvalId: string, message: string) {
    super("approval_required", 409, message, { approvalId });
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("service_unavailable", 503, message, details);
  }
}

export class RateLimitedError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("rate_limited", 429, message, details);
  }
}

export class UpstreamError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("upstream_error", 502, message, details);
  }
}

export function toErrorEnvelope(err: AppError, requestId: string): ErrorEnvelope {
  return {
    error: {
      code: err.code,
      message: err.message,
      details: err.details,
      requestId,
    },
  };
}
