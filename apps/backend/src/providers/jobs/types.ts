import type {
  JobDetail,
  JobListing,
  JobProviderId,
  JobProviderMode,
  JobProviderState,
} from "@waz/contracts";

/**
 * Common interface implemented by every job-board provider
 * (Greenhouse, Lever, Ashby, …). The backend never calls providers
 * directly — it goes through `services/jobs.ts`, which owns audit,
 * permissioning, and shape-minimisation. This interface is the seam.
 *
 * Hard rules implementers must honour:
 *
 * 1. Read-only. No method on this interface ever performs a write
 *    against the third-party. Submissions stay in the application
 *    service stub.
 * 2. Public endpoints only. Providers must never accept or read
 *    credentials. Live mode uses publicly-documented job-board
 *    endpoints meant for embedding on a careers page.
 * 3. Polite fetches. A single request, short timeout, no retries.
 *    If the upstream fails or the response shape drifts, fall back
 *    to fixtures and report `degraded`. Never blast the API.
 * 4. Output minimisation. Map upstream JSON into the typed contract
 *    shapes; never let raw upstream payloads flow upward.
 */
export interface JobProvider {
  readonly id: JobProviderId;
  readonly displayName: string;

  /** True iff `mode === "live"` and a board slug is configured. */
  readonly mode: JobProviderMode;
  readonly liveBoardSlug: string | null;

  /**
   * Best-effort current state. Implementations may ping a lightweight
   * endpoint or simply self-describe — the service layer audit-logs
   * the result either way.
   */
  describeState(): Promise<{ state: JobProviderState; notes: string }>;

  /**
   * Return up to `limit` listings. Implementations MUST fall back to
   * fixtures if a live fetch fails for any reason.
   */
  listJobs(limit: number): Promise<ProviderListResult>;

  /**
   * Return the full job detail. `externalId` is the provider's own
   * identifier (the part after `${provider}:` in `JobListing.id`).
   * Falls back to the fixture's detail when live fetch fails.
   */
  getJob(externalId: string): Promise<ProviderDetailResult | null>;
}

export interface ProviderListResult {
  listings: JobListing[];
  /** True iff at least one listing came from a live fetch. */
  liveFetchUsed: boolean;
  /** Free-form note for the audit log; never includes a raw payload. */
  fetchNote: string;
}

export interface ProviderDetailResult {
  detail: JobDetail;
  liveFetchUsed: boolean;
  fetchNote: string;
}

export interface ProviderConfig {
  mode: JobProviderMode;
  /** Public board / company slug used when `mode === "live"`. */
  liveBoardSlug: string | null;
  /** Request timeout in ms. */
  timeoutMs: number;
  /** Optional override for the fetch implementation (used in tests). */
  fetchImpl?: typeof fetch;
}
