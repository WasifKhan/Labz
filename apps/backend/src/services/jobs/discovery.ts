import type { JobListing, JobProviderStatus } from "@waz/contracts";

import type { AuditLog } from "../audit.js";
import type { JobProvider } from "../../providers/jobs/index.js";

import type { CanonicalJobRepository } from "./canonical.js";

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
