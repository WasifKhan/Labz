import type {
  DeviceStatus,
  InstalledApp,
  PhoneLocationSnapshot,
  PhonePermissionState,
  PhoneProviderId,
  PhoneSummary,
  SendMessageRequest,
  TextMessage,
} from "@labz/contracts";

/**
 * Common interface implemented by every phone provider (Twilio, the
 * future Labz Mobile Bridge companion agent, the mock provider). The
 * backend never reaches into provider HTTP details — it goes through
 * `services/phone.ts`, which owns audit, permissioning, and shape
 * minimisation.
 *
 * Hard rules implementers MUST honour (root CLAUDE.md §5 / §12):
 *
 * 1. **No silent reads.** Every read method passes through the
 *    service layer, which gates it on the relevant permission and
 *    audit-logs each call. Providers receive credentials only via
 *    their constructor; tokens never appear in audit entries.
 * 2. **Sends are intent-driven.** `sendMessage` is only called from
 *    a route handler that has just received an explicit UI click;
 *    providers MUST NOT silently retry on the user's behalf.
 * 3. **No scraping.** Implementations must use official APIs or a
 *    user-installed companion app — never screen capture, push-
 *    notification interception, or undocumented private APIs.
 * 4. **Output minimisation.** Map provider JSON into the typed
 *    contract shapes. Body previews are truncated; raw attachment
 *    bytes never flow upward.
 */
export interface PhoneProvider {
  readonly id: PhoneProviderId;
  readonly displayName: string;

  /** Lightweight self-describe; never makes a paid API call. */
  describeState(): Promise<{ ok: boolean; note: string }>;

  /** Per-permission state for the home page. */
  listPermissions(): Promise<PhonePermissionState[]>;

  /** Recent SMS/MMS messages, most-recent first. */
  listRecentMessages(limit: number): Promise<TextMessage[]>;

  /** Current device snapshot. */
  getDeviceStatus(): Promise<DeviceStatus | null>;

  /**
   * Coarse location snapshot. Returns `null` if the location
   * permission is not granted; never falls back to a stored cache.
   */
  getLocation(): Promise<PhoneLocationSnapshot | null>;

  /** Installed-app metadata, when the platform exposes it. */
  listInstalledApps(): Promise<InstalledApp[]>;

  /** Compact aggregate for the home page rail card. */
  getSummary(): Promise<PhoneSummary | null>;

  /**
   * Send a plain-text SMS/MMS. Implementations MUST NOT retry; a
   * failure surfaces upward verbatim so the audit log captures the
   * real outcome. The reason string MUST be safe-for-display.
   */
  sendMessage(input: SendMessageRequest): Promise<ProviderSendResult>;
}

export interface ProviderSendResult {
  /** Provider-side id when the send succeeded. */
  providerMessageId: string | null;
  state: "sent" | "queued" | "failed" | "blocked";
  reason: string;
  /** Echoed for the UI; the service layer mints the outbound row id. */
  bodyPreview: string;
  truncated: boolean;
}

/**
 * Configuration the provider needs at construction. Each concrete
 * provider may extend this with provider-specific fields.
 */
export interface PhoneProviderBaseConfig {
  /** Labeeb's own phone number in E.164 form (or null when unset). */
  ownerPhoneNumber: string | null;
  /** Per-request timeout in ms. */
  timeoutMs: number;
  /** Optional fetch override (used in tests). */
  fetchImpl?: typeof fetch;
}

/** Mask a phone number — keep last 4 digits, replace the rest with •. */
export function maskPhoneNumber(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length <= 4) return digits;
  const last4 = digits.slice(-4);
  return `•••• ${last4}`;
}

/**
 * Validate an E.164 number. Returns the normalized form (always starting
 * with `+`) or `null` if invalid. Empty/whitespace -> null.
 */
export function normalizeE164(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withPlus = trimmed.startsWith("+") ? trimmed : `+${trimmed}`;
  // E.164: + followed by 8-15 digits.
  if (!/^\+[1-9]\d{7,14}$/.test(withPlus)) return null;
  return withPlus;
}

/** Truncate a message body for previewing. */
export function truncateBody(
  raw: string,
  cap = 280,
): { preview: string; truncated: boolean } {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed.length <= cap) return { preview: collapsed, truncated: false };
  return { preview: `${collapsed.slice(0, cap - 1)}…`, truncated: true };
}
