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
  truncateBody,
  type PhoneProvider,
  type PhoneProviderBaseConfig,
  type ProviderSendResult,
} from "./types.js";

/**
 * Twilio-style outbound SMS provider. Stubbed at this slice — the
 * concrete wire format and credential plumbing land in a follow-up
 * once Labeeb explicitly authorises live SMS sending. Current state:
 *
 *   - `describeState` reports "not configured" unless an Account SID
 *     and Auth Token are present.
 *   - Read methods return empty results — Twilio is an outbound-only
 *     provider; inbound visibility comes from the Mobile Bridge.
 *   - `sendMessage` returns `state: "blocked"` and a clear reason
 *     until the live-send code path is authorised.
 *
 * When live sending is authorised, the wire call is a single POST
 * against `Accounts/{sid}/Messages.json` with `From`/`To`/`Body`
 * form fields. That code is intentionally deferred — adding it
 * without the matching ADR violates root CLAUDE.md §12.
 */
export class TwilioPhoneProvider implements PhoneProvider {
  readonly id = "twilio" as const;
  readonly displayName = "Twilio SMS";

  constructor(
    private readonly cfg: TwilioProviderConfig & PhoneProviderBaseConfig,
  ) {}

  async describeState(): Promise<{ ok: boolean; note: string }> {
    if (!this.cfg.accountSid || !this.cfg.authToken || !this.cfg.fromNumber) {
      return {
        ok: false,
        note:
          "Twilio credentials incomplete — set TWILIO_ACCOUNT_SID, " +
          "TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER to enable.",
      };
    }
    return {
      ok: true,
      note:
        "Twilio credentials present. Sending is gated on an ADR + a " +
        "fresh approval; reads are not supported by this provider.",
    };
  }

  async listPermissions(): Promise<PhonePermissionState[]> {
    const configured = Boolean(
      this.cfg.accountSid && this.cfg.authToken && this.cfg.fromNumber,
    );
    return [
      {
        id: "messages.send",
        label: "Send SMS / MMS",
        granted: configured,
        reason: configured
          ? "Twilio outbound configured but sending is awaiting authorization."
          : "Twilio credentials not set.",
      },
      {
        id: "messages.read",
        label: "Read SMS / MMS",
        granted: false,
        reason: "Twilio is outbound-only; inbound visibility needs the Mobile Bridge.",
      },
      {
        id: "location.read",
        label: "Read coarse location",
        granted: false,
        reason: "Not provided by Twilio.",
      },
      {
        id: "apps.read",
        label: "Read installed apps",
        granted: false,
        reason: "Not provided by Twilio.",
      },
      {
        id: "device.status",
        label: "Read device status",
        granted: false,
        reason: "Not provided by Twilio.",
      },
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

  async sendMessage(input: SendMessageRequest): Promise<ProviderSendResult> {
    const { preview, truncated } = truncateBody(input.body);
    // CLAUDE.md §12: real SMS send remains unauthorised. This stub
    // records the intent in the audit log via the service layer but
    // does NOT actually POST to Twilio. When sending is authorised,
    // the live code path lives behind an ADR and an approval gate.
    return {
      providerMessageId: null,
      state: "blocked",
      reason:
        "Real SMS sending is not yet authorised. Add the Twilio-send ADR " +
        "and route this action through the approvals API to unblock.",
      bodyPreview: preview,
      truncated,
    };
  }
}

export interface TwilioProviderConfig {
  /** `AC…` account SID. */
  accountSid: string | null;
  /** Twilio auth token. Secret — never logged. */
  authToken: string | null;
  /** Sender phone number in E.164 form. */
  fromNumber: string | null;
}
