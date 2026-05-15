import type {
  ApplicantContact,
  ApplicationDocumentRef,
  CustomAnswer,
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

  /**
   * Perform the real third-party POST against the provider's public
   * embed-style submit endpoint (ADR-0017). Implementations:
   *
   *   - Build a multipart/form-data body from the supplied applicant
   *     contact + resume blob (when present) + custom answers.
   *   - Never send any stored API credential. The endpoints are the
   *     embedding-intended public surface every provider exposes.
   *   - Return a structured `ProviderSubmitOutcome` describing the
   *     wire result; never throw on 4xx/5xx, never return the raw
   *     provider response body.
   *
   * The service layer's `JobsService.submitApplication` is the only
   * caller and gates the call behind `JOB_BOARDS_LIVE=true`. The
   * provider can assume the caller has already authorized the wire.
   */
  submitApplication(input: ProviderSubmitInput): Promise<ProviderSubmitOutcome>;
}

export interface ProviderSubmitInput {
  /** Provider's own identifier — `<slug>::<id>` stamping is supported. */
  externalId: string;
  contact: ApplicantContact;
  /**
   * Resume bytes if the caller could fetch them; otherwise a
   * by-reference document. When `bytes` is null and `ref` has a
   * `webViewLink`, the provider may forward the link as a URL field
   * where its endpoint accepts one.
   */
  resume: {
    bytes: Uint8Array | null;
    ref: ApplicationDocumentRef | null;
  };
  /** Optional cover-letter blob. */
  coverLetter: {
    bytes: Uint8Array | null;
    ref: ApplicationDocumentRef | null;
  };
  customAnswers: CustomAnswer[];
}

export interface ProviderSubmitOutcome {
  /** True iff the HTTP response was 2xx. */
  ok: boolean;
  httpStatus: number | null;
  /** Short opaque label like `"greenhouse:embedded-apply"`. */
  endpointShape: string;
  /** Short safe-for-display reason. */
  reason: string;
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
  /** Primary public board / company slug used when `mode === "live"`. */
  liveBoardSlug: string | null;
  /**
   * Optional additional public slugs to fan-out across in live mode.
   * When supplied AND longer than 1, the provider lists across every
   * slug and merges the results. The first slug is the "primary" used
   * for backwards-compatible single-board behaviour (detail fetches
   * without an embedded board prefix fall back to the primary).
   *
   * Listings produced from a non-primary board encode the board slug
   * into the externalId as `<slug>::<id>` so the per-job detail fetch
   * later knows which board to query. Fixtures keep their existing
   * externalId shape.
   */
  liveBoardSlugs?: string[];
  /** Request timeout in ms. */
  timeoutMs: number;
  /** Optional override for the fetch implementation (used in tests). */
  fetchImpl?: typeof fetch;
}
