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
  type PhoneProvider,
  type PhoneProviderBaseConfig,
  type ProviderSendResult,
} from "./types.js";

/**
 * Labz Mobile Bridge — placeholder for a user-installed companion
 * agent (iOS Shortcuts / Android app) that brokers SMS, location,
 * apps-list, and device-status from Labeeb's phone to Labz. The
 * concrete wire protocol is intentionally deferred.
 *
 * Current state: every read returns an empty result and the
 * permissions list reports "needs companion app" so the UI can
 * surface a clear call to action.
 *
 * When the bridge protocol lands, this provider will speak a small
 * JSON-over-HTTPS API rooted at `LABZ_MOBILE_BRIDGE_URL`, with a
 * bearer token negotiated during pairing. The interface above is
 * deliberately narrow so this drop-in works without touching the
 * service layer.
 */
export class MobileBridgePhoneProvider implements PhoneProvider {
  readonly id = "mobile-bridge" as const;
  readonly displayName = "Labz Mobile Bridge";

  constructor(
    private readonly cfg: MobileBridgeProviderConfig & PhoneProviderBaseConfig,
  ) {}

  async describeState(): Promise<{ ok: boolean; note: string }> {
    if (!this.cfg.bridgeUrl) {
      return {
        ok: false,
        note:
          "Mobile bridge URL not set. Install the Labz companion app and " +
          "set LABZ_MOBILE_BRIDGE_URL to enable.",
      };
    }
    return {
      ok: false,
      note:
        "Mobile bridge URL configured but pairing protocol is not yet " +
        "implemented in this slice.",
    };
  }

  async listPermissions(): Promise<PhonePermissionState[]> {
    return [
      perm("messages.read", "Read SMS / MMS", false, "Pair the Labz companion app to enable."),
      perm("messages.send", "Send SMS / MMS", false, "Pair the Labz companion app to enable."),
      perm("location.read", "Read coarse location", false, "Pair the Labz companion app to enable."),
      perm("apps.read", "Read installed apps", false, "Pair the Labz companion app to enable."),
      perm("device.status", "Read device status", false, "Pair the Labz companion app to enable."),
    ];
  }

  async listRecentMessages(_limit: number): Promise<TextMessage[]> {
    return [];
  }

  async getDeviceStatus(): Promise<DeviceStatus | null> {
    return null;
  }

  async getLocation(): Promise<PhoneLocationSnapshot | null> {
    return null;
  }

  async listInstalledApps(): Promise<InstalledApp[]> {
    return [];
  }

  async getSummary(): Promise<PhoneSummary | null> {
    return null;
  }

  async sendMessage(_input: SendMessageRequest): Promise<ProviderSendResult> {
    return {
      providerMessageId: null,
      state: "blocked",
      reason:
        "Mobile bridge pairing not complete; sending will be available " +
        "after the companion app is installed and authorized.",
      bodyPreview: "",
      truncated: false,
    };
  }
}

export interface MobileBridgeProviderConfig {
  /** Base URL the companion app exposes locally (e.g. `http://192.168.1.7:9050`). */
  bridgeUrl: string | null;
  /** Bearer token issued during pairing. Secret — never logged. */
  bridgeToken: string | null;
}

function perm(
  id: PhonePermissionState["id"],
  label: string,
  granted: boolean,
  reason: string,
): PhonePermissionState {
  return { id, label, granted, reason };
}
