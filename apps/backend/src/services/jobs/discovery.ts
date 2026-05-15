import type { JobListing, JobProviderStatus } from "@waz/contracts";

import type { AuditLog } from "../audit.js";
import type { JobProvider } from "../../providers/jobs/index.js";

import type { CanonicalJobRepository } from "./canonical.js";
import type { JobUrlValidator } from "./url-validator.js";

/**
 * Maximum time the discovery pipeline will wait for URL validation
 * probes to settle before returning. Picked to be larger than a
 * single probe's 5-second timeout but small enough that a slow ATS
 * cannot stall the refresh response. Verdicts that miss the
 * deadline land in the cache and surface on the next read.
 */
const URL_VALIDATION_DEADLINE_MS = 6_000;

/**
 * JobDiscoveryService — pulls listings from every registered job
 * provider, normalizes them into the shared JobListing shape, hands
 * them to the canonical dedup repository, and emits an audit entry
 * per provider.
 *
 * Read-only against providers (ADR-0005). Never POSTs. The fan-out is
 * parallel; provider-level failures degrade silently into fixtures
 * because each `JobProvider.listJobs()` already falls back internally.
 */
export class JobDiscoveryService {
  constructor(
    private readonly providers: Map<string, JobProvider>,
    private readonly canonical: CanonicalJobRepository,
    private readonly audit: AuditLog,
    /**
     * Optional URL validator. Discovery primes the cache for every
     * non-fixture sighting it sees so the next read-path materialize()
     * has a fresh verdict. Validation runs fire-and-forget — discovery
     * never blocks on it.
     */
    private readonly urlValidator?: JobUrlValidator,
  ) {}

  /**
   * Refresh every provider in parallel and upsert canonical rows.
   * Returns a small summary suitable for the API response. Does not
   * itself filter applied jobs — that's the caller's job (the
   * available endpoint composes this with the application repo).
   */
  async refreshAll(perProvider: number): Promise<{
    listingsByProvider: Record<string, JobListing[]>;
    providerStatus: JobProviderStatus[];
    liveFetchUsed: boolean;
    fetched: number;
    newlyDiscovered: number;
  }> {
    let liveFetchUsed = false;
    let newlyDiscovered = 0;
    const listingsByProvider: Record<string, JobListing[]> = {};
    const providerStatus: JobProviderStatus[] = [];
    /**
     * Set of distinct live URLs encountered this cycle. Populated as
     * we walk each provider's listings; consumed at the bottom as a
     * Promise.allSettled fan-out so the first read carries fresh
     * `urlValid` verdicts. Deduped by `Set` so two canonical jobs
     * sharing the same URL probe once.
     */
    const urlsToValidate = new Set<string>();

    const tasks = [...this.providers.values()].map(async (provider) => {
      const { listings, liveFetchUsed: live, fetchNote } =
        await provider.listJobs(perProvider);
      const state = await provider.describeState();
      return { provider, listings, live, fetchNote, state };
    });
    const results = await Promise.all(tasks);

    for (const { provider, listings, live, fetchNote, state } of results) {
      if (live) liveFetchUsed = true;
      listingsByProvider[provider.id] = listings;
      providerStatus.push({
        id: provider.id,
        displayName: provider.displayName,
        state: state.state,
        mode: provider.mode,
        liveBoardSlug: provider.liveBoardSlug,
        notes: state.notes,
        listingsAuthorized: true,
        submissionsAuthorized: false,
      });
      let createdInThisProvider = 0;
      for (const listing of listings) {
        const { created } = this.canonical.upsertFromListing(listing);
        if (created) createdInThisProvider += 1;
        // Collect live (non-fixture) URLs for the validator fan-out
        // below. Fixtures advertise invented org slugs and would
        // always 404, which would pollute the cache and waste
        // outbound requests.
        if (this.urlValidator && !listing.fixture) {
          urlsToValidate.add(listing.url);
        }
      }
      newlyDiscovered += createdInThisProvider;
      this.audit.append({
        actor: `backend.services.jobs.discovery.${provider.id}`,
        actionClass: "jobs.discovery.refresh",
        riskClass: "low",
        reversibility: "reversible",
        target: `jobs:${provider.id}`,
        outcome: "success",
        detail: {
          mode: provider.mode,
          live,
          requested: perProvider,
          returned: listings.length,
          created: createdInThisProvider,
          note: fetchNote,
        },
      });
    }

    // Fan out URL validation in parallel under a global timeout. The
    // validator dedups concurrent calls per URL, so re-discovering the
    // same posting on a later refresh is cheap. We swallow individual
    // probe failures (the validator already caches them as "broken")
    // and bound the whole fan-out by `URL_VALIDATION_DEADLINE_MS` so a
    // slow ATS cannot block the discovery response. URLs that don't
    // settle in time stay in the in-flight map and resolve on the
    // next read; the verdict will be visible to the very next caller.
    if (this.urlValidator && urlsToValidate.size > 0) {
      const probes = [...urlsToValidate].map((u) =>
        this.urlValidator!.validate(u).catch(() => undefined),
      );
      await Promise.race([
        Promise.allSettled(probes),
        new Promise<void>((resolve) =>
          setTimeout(resolve, URL_VALIDATION_DEADLINE_MS),
        ),
      ]);
    }

    const fetched = Object.values(listingsByProvider).reduce(
      (n, l) => n + l.length,
      0,
    );
    return {
      listingsByProvider,
      providerStatus,
      liveFetchUsed,
      fetched,
      newlyDiscovered,
    };
  }
}
