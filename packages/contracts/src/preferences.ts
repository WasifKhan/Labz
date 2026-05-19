// ---------- User preferences (ADR-0015) -------------------------------

/**
 * Source of a durable preference write:
 *   - `user`     — explicit instruction from Labeeb (typed / spoken).
 *   - `inferred` — derived by Labz from observed behaviour; needs
 *                  confirmation before it's used to shape sends.
 *   - `system`   — set by app boot from config (rare; reserved).
 */
export type PreferenceSource = "user" | "inferred" | "system";

export interface UserPreference {
  /** Stable, dotted key. Last write wins. */
  key: string;
  /** JSON-decoded value. Free-form per key. */
  value: unknown;
  /** Where this preference came from. */
  source: PreferenceSource;
  /** Human-readable label for inspection. May be empty. */
  note: string;
  /** ISO timestamp of the most recent write. */
  updatedAt: string;
}

export interface UserPreferencesResponse {
  preferences: UserPreference[];
  timestamp: string;
}

export interface SetUserPreferenceRequest {
  /** JSON-encodable value. Validated server-side per key shape. */
  value: unknown;
  /** Defaults to `user` when omitted. */
  source?: PreferenceSource;
  /** Optional human note ("min comp 250K CAD, annual"). */
  note?: string;
}

export interface SetUserPreferenceResponse {
  preference: UserPreference;
  auditId: string;
  timestamp: string;
}

export interface DeleteUserPreferenceResponse {
  key: string;
  deleted: boolean;
  auditId: string;
  timestamp: string;
}

