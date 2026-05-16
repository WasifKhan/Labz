// ---------- Phone (read-only context + outbound SMS) ------------------
//
// The Phone integration adds permissioned visibility into recent
// messages, device status, location, and installed-app metadata,
// plus an outbound `phone.message.send` flow. Every read is
// audit-logged; every send requires either an explicit user click
// against a configured outbound provider (Twilio-style) or a future
// companion Mobile Bridge agent. There is no scraping, screen
// capture, or implicit interception — the integration is opt-in
// and revocable (root CLAUDE.md §5).

export type PhoneProviderId = "mock" | "twilio" | "mobile-bridge" | "none";

export type PhonePermissionId =
  | "messages.read"
  | "messages.send"
  | "location.read"
  | "apps.read"
  | "device.status";

/** Per-permission state surfaced on the home page and detail panel. */
export interface PhonePermissionState {
  id: PhonePermissionId;
  label: string;
  /** Whether the permission has been granted on the device side. */
  granted: boolean;
  /** Short, safe-for-display reason for the current state. */
  reason: string;
}

export interface PhoneProviderStatus {
  provider: PhoneProviderId;
  /** Display label for the provider. */
  displayName: string;
  /** True when the underlying provider is reachable and connected. */
  connected: boolean;
  /** Last successful sync time, when known. */
  lastSyncAt: string | null;
  /** Per-capability permission states. */
  permissions: PhonePermissionState[];
  /** Short, safe-for-display note. Never includes secrets. */
  note: string;
}

export interface TextMessageContact {
  /** Display name for the other party, when available. */
  displayName: string | null;
  /** E.164 number, masked except for the last 4 when sensitive. */
  phoneNumberMasked: string;
}

export type TextMessageDirection = "incoming" | "outgoing";

export interface TextMessage {
  id: string;
  direction: TextMessageDirection;
  contact: TextMessageContact;
  /** Short body preview — no attachments or media bytes. */
  bodyPreview: string;
  /** Truncation marker when bodyPreview was clipped. */
  truncated: boolean;
  receivedAt: string;
  /** SMS+MMS read state. Null when unknown. */
  read: boolean | null;
}

export interface PhoneLocationSnapshot {
  capturedAt: string;
  /** Coarse label — "home", "near work", "in transit", etc. */
  coarseLabel: string;
  /** Optional precise lat/lon; omitted unless precise sharing is enabled. */
  preciseLat: number | null;
  preciseLng: number | null;
  /** Accuracy radius in meters when known. */
  accuracyMeters: number | null;
}

export interface InstalledApp {
  id: string;
  name: string;
  /** "communication", "productivity", … */
  category: string | null;
  lastOpenedAt: string | null;
}

export interface DeviceStatus {
  model: string | null;
  osVersion: string | null;
  batteryPercent: number | null;
  batteryState: "charging" | "discharging" | "unknown";
  onWifi: boolean | null;
  onCellular: boolean | null;
  lastSeenAt: string | null;
  doNotDisturb: boolean | null;
}

export interface PhoneSummary {
  unreadCount: number;
  lastMessage: TextMessage | null;
  device: Pick<
    DeviceStatus,
    "batteryPercent" | "batteryState" | "doNotDisturb" | "lastSeenAt"
  > | null;
  location: { coarseLabel: string; capturedAt: string } | null;
}

export interface PhoneSummaryResponse {
  status: PhoneProviderStatus;
  summary: PhoneSummary | null;
  timestamp: string;
}

export interface PhoneMessagesResponse {
  status: PhoneProviderStatus;
  messages: TextMessage[];
  windowSize: number;
  timestamp: string;
}

export interface PhoneLocationResponse {
  status: PhoneProviderStatus;
  location: PhoneLocationSnapshot | null;
  timestamp: string;
}

export interface PhoneAppsResponse {
  status: PhoneProviderStatus;
  apps: InstalledApp[];
  timestamp: string;
}

export interface PhoneDeviceStatusResponse {
  status: PhoneProviderStatus;
  device: DeviceStatus | null;
  timestamp: string;
}

export interface SendMessageRequest {
  /**
   * Recipient phone number. Must already be in E.164 form. Server
   * rejects malformed numbers before any provider call.
   */
  toPhoneNumber: string;
  toDisplayName?: string;
  /** Plain-text body. No HTML, no attachments in this slice. */
  body: string;
}

export interface SendMessageResult {
  auditId: string;
  providerMessageId: string | null;
  state: "sent" | "queued" | "failed" | "blocked";
  reason: string;
  /** Echoed for the UI to render the outbound row. */
  message: TextMessage;
  timestamp: string;
}

