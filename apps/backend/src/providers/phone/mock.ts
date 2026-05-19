import { randomUUID } from "node:crypto";

import type {
  DeviceStatus,
  InstalledApp,
  PhoneLocationSnapshot,
  PhonePermissionState,
  PhoneSummary,
  SendMessageRequest,
  TextMessage,
} from "@labz/contracts";

import {
  maskPhoneNumber,
  truncateBody,
  type PhoneProvider,
  type PhoneProviderBaseConfig,
  type ProviderSendResult,
} from "./types.js";

/**
 * In-process phone provider for local development and tests. Returns
 * clearly-invented data so the UI can exercise the success path
 * without ever touching a real device. The service-layer health
 * surface labels this state as test-mode; the home-page rail must
 * show a "Mock" pill so it's never confused with real SMS.
 */
export class MockPhoneProvider implements PhoneProvider {
  readonly id = "mock" as const;
  readonly displayName = "Labz Mock Phone";

  /** Outbound messages staged in this process (rendered in the UI). */
  private readonly outbound: TextMessage[] = [];

  constructor(private readonly cfg: PhoneProviderBaseConfig) {}

  async describeState(): Promise<{ ok: boolean; note: string }> {
    return {
      ok: true,
      note: "Mock phone provider — INVENTED fixtures, never a real device.",
    };
  }

  async listPermissions(): Promise<PhonePermissionState[]> {
    // In mock mode, every permission is granted so the UI shows the
    // full success path; the provider id reveals it's mock.
    return [
      perm("messages.read", "Read SMS / MMS", true, "Mock fixtures only."),
      perm("messages.send", "Send SMS / MMS", true, "Mock send echoes locally."),
      perm("location.read", "Read coarse location", true, "Mock fixture."),
      perm("apps.read", "Read installed apps", true, "Mock fixture."),
      perm("device.status", "Read device status", true, "Mock fixture."),
    ];
  }

  async listRecentMessages(limit: number): Promise<TextMessage[]> {
    const all = [...FIXTURE_MESSAGES, ...this.outbound];
    all.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
    return all.slice(0, Math.max(1, Math.min(limit, 50)));
  }

  async getDeviceStatus(): Promise<DeviceStatus | null> {
    return {
      model: "iPhone 15 Pro",
      osVersion: "iOS 18.4",
      batteryPercent: 72,
      batteryState: "discharging",
      onWifi: true,
      onCellular: true,
      lastSeenAt: minutesAgo(2),
      doNotDisturb: false,
    };
  }

  async getLocation(): Promise<PhoneLocationSnapshot | null> {
    return {
      capturedAt: minutesAgo(4),
      coarseLabel: "Home neighbourhood",
      preciseLat: null,
      preciseLng: null,
      accuracyMeters: 350,
    };
  }

  async listInstalledApps(): Promise<InstalledApp[]> {
    return [
      { id: "slack", name: "Slack", category: "communication", lastOpenedAt: minutesAgo(12) },
      { id: "gmail", name: "Gmail", category: "communication", lastOpenedAt: minutesAgo(45) },
      { id: "spotify", name: "Spotify", category: "media", lastOpenedAt: minutesAgo(120) },
      { id: "notion", name: "Notion", category: "productivity", lastOpenedAt: minutesAgo(180) },
      { id: "maps", name: "Google Maps", category: "navigation", lastOpenedAt: minutesAgo(310) },
      { id: "linkedin", name: "LinkedIn", category: "social", lastOpenedAt: minutesAgo(720) },
    ];
  }

  async getSummary(): Promise<PhoneSummary> {
    const messages = await this.listRecentMessages(5);
    const unread = messages.filter((m) => m.read === false && m.direction === "incoming");
    const device = await this.getDeviceStatus();
    const location = await this.getLocation();
    return {
      unreadCount: unread.length,
      lastMessage: messages[0] ?? null,
      device: device
        ? {
            batteryPercent: device.batteryPercent,
            batteryState: device.batteryState,
            doNotDisturb: device.doNotDisturb,
            lastSeenAt: device.lastSeenAt,
          }
        : null,
      location: location
        ? { coarseLabel: location.coarseLabel, capturedAt: location.capturedAt }
        : null,
    };
  }

  async sendMessage(input: SendMessageRequest): Promise<ProviderSendResult> {
    // The service layer has already validated the recipient. We mint
    // an outbound row so the UI sees an echo in the next /messages
    // poll, but mark the provider state "queued" because nothing real
    // shipped.
    const { preview, truncated } = truncateBody(input.body);
    const row: TextMessage = {
      id: `mock-out-${randomUUID()}`,
      direction: "outgoing",
      contact: {
        displayName: input.toDisplayName ?? null,
        phoneNumberMasked: maskPhoneNumber(input.toPhoneNumber),
      },
      bodyPreview: preview,
      truncated,
      receivedAt: new Date().toISOString(),
      read: true,
    };
    this.outbound.unshift(row);
    if (this.outbound.length > 50) this.outbound.length = 50;
    return {
      providerMessageId: row.id,
      state: "queued",
      reason: "Mock provider echoed the message locally; no real SMS was sent.",
      bodyPreview: preview,
      truncated,
    };
  }
}

function perm(
  id: PhonePermissionState["id"],
  label: string,
  granted: boolean,
  reason: string,
): PhonePermissionState {
  return { id, label, granted, reason };
}

function minutesAgo(min: number): string {
  return new Date(Date.now() - min * 60_000).toISOString();
}

const FIXTURE_MESSAGES: TextMessage[] = [
  {
    id: "mock-001",
    direction: "incoming",
    contact: {
      displayName: "Sara (Recruiter, Acme)",
      phoneNumberMasked: maskPhoneNumber("+14165551234"),
    },
    bodyPreview:
      "Quick check — are you free for a 30 min intro Thursday at 2pm?",
    truncated: false,
    receivedAt: minutesAgo(11),
    read: false,
  },
  {
    id: "mock-002",
    direction: "outgoing",
    contact: {
      displayName: "Mom",
      phoneNumberMasked: maskPhoneNumber("+19055557788"),
    },
    bodyPreview: "Landed safely, talk later ❤",
    truncated: false,
    receivedAt: minutesAgo(70),
    read: true,
  },
  {
    id: "mock-003",
    direction: "incoming",
    contact: {
      displayName: null,
      phoneNumberMasked: maskPhoneNumber("+12025550199"),
    },
    bodyPreview:
      "Your Uber driver is arriving — Toyota Camry, plate 4XR-921.",
    truncated: false,
    receivedAt: minutesAgo(180),
    read: true,
  },
  {
    id: "mock-004",
    direction: "incoming",
    contact: {
      displayName: "Jay",
      phoneNumberMasked: maskPhoneNumber("+15145550022"),
    },
    bodyPreview:
      "Tomorrow's review pushed to 4pm. Bringing the new mocks.",
    truncated: false,
    receivedAt: minutesAgo(300),
    read: true,
  },
  {
    id: "mock-005",
    direction: "incoming",
    contact: {
      displayName: "Bank",
      phoneNumberMasked: maskPhoneNumber("+18005551212"),
    },
    bodyPreview:
      "Verification code 481923. Do not share. Expires in 10 minutes.",
    truncated: false,
    receivedAt: minutesAgo(640),
    read: true,
  },
];
