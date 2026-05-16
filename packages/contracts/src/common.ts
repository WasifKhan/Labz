// ---------- Common -----------------------------------------------------

export type LayerHealth =
  | "stub"
  | "configured"
  | "not-configured"
  | "ready"
  | "degraded";

export interface LayerStatus {
  name: string;
  status: LayerHealth;
  notes?: string;
}

/** Canonical error response shape for every 4xx / 5xx response. */
export interface ErrorEnvelope {
  error: {
    /** Stable machine-readable code, e.g. "validation_error". */
    code: ErrorCode;
    /** Human-readable, safe-for-display message. Never includes secrets. */
    message: string;
    /** Optional structured detail. Never includes secrets or full payloads. */
    details?: Record<string, unknown>;
    /** Request id for correlation with logs / audit. */
    requestId: string;
  };
}

export type ErrorCode =
  | "validation_error"
  | "not_found"
  | "unauthorized"
  | "forbidden"
  | "approval_required"
  | "rate_limited"
  | "service_unavailable"
  | "upstream_error"
  | "internal_error";

