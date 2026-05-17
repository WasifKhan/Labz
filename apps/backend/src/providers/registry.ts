/**
 * Shared provider-registration helper.
 *
 * Each of `BankingService`, `HealthService`, `PhoneService`, and
 * `SocialService` resolves a vendor implementation by:
 *
 *   1. honouring an explicit override (test fixtures, runtime swap),
 *   2. dispatching on a discriminated config value (`cfg.provider` or
 *      a per-platform `useMock` flag) to a per-vendor builder, and
 *   3. falling back to `null` when nothing is registered.
 *
 * The per-vendor builders stay per-service: each vendor consumes a
 * different config shape and the unique massaging belongs next to the
 * service that owns it. This helper only owns the override / dispatch
 * / null-fallback skeleton, so each service shrinks to a flat builder
 * map and one `resolveProvider(...)` call.
 *
 * This file lives in `providers/` because it composes vendor adapters,
 * but it imports nothing from `services/`, `routes/`, or `db/` — so
 * the layering rules in the backend CLAUDE.md §13 still hold.
 */
export type ProviderBuilders<TProvider, TId extends string> = Partial<
  Record<TId, () => TProvider | null>
>;

export interface ResolveProviderInput<TProvider, TId extends string> {
  /** Stable id from config (e.g. `"plaid"`, `"twilio"`, `"oura"`). */
  selected: TId | "none";
  /** Optional explicit override — used by test fixtures. */
  override?: TProvider;
  /** Per-vendor builder map. Builders run lazily so unselected vendors are never constructed. */
  builders: ProviderBuilders<TProvider, TId>;
}

/**
 * Resolve a single-vendor provider slot. Returns `null` when the
 * selected id is `"none"`, when no builder is registered for the
 * selected id, or when the builder itself returns `null` (a builder
 * may opt out — see banking's `plaid.configured` check).
 */
export function resolveProvider<TProvider, TId extends string>(
  input: ResolveProviderInput<TProvider, TId>,
): TProvider | null {
  if (input.override !== undefined) return input.override;
  if (input.selected === "none") return null;
  const build = input.builders[input.selected];
  if (!build) return null;
  return build();
}
