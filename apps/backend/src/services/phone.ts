import { randomUUID } from "node:crypto";

import type {
  PhoneAppsResponse,
  PhoneDeviceStatusResponse,
  PhoneLocationResponse,
  PhoneMessagesResponse,
  PhoneProviderId,
  PhoneProviderStatus,
  PhoneSummaryResponse,
  SendMessageRequest,
  SendMessageResult,
  TextMessage,
} from "@waz/contracts";

import type { AppConfig } from "../config.js";
import { AppError, ForbiddenError } from "../errors.js";
import {
  MobileBridgePhoneProvider,
  MockPhoneProvider,
  TwilioPhoneProvider,
  maskPhoneNumber,
  normalizeE164,
  truncateBody,
  type PhoneProvider,
} from "../providers/phone/index.js";

import type { AuditLog } from "./audit.js";
import { authorize, type Principal } from "./permissions.js";

const MESSAGES_HARD_CAP = 50;
const SEND_BODY_HARD_CAP = 1600; // Standard SMS carrier limit.

/**
 * Phone integration service.
 *
 *   1. Risk-classifies each call via `permissions.authorize`. Reads
 *      are low-risk; `phone.message.send` is medium-risk and requires
 *      explicit UI intent (the route handler is the seam).
 *   2. Owns the provider lifecycle. Constructed once per process.
 *   3. Normalises provider data into the typed contracts.
 *   4. Audit-logs every call. Send entries record recipient
 *      (masked), body length, and outcome — never the raw body.
 *
 * Hard rules:
 *
 *   - No scraping / interception. The provider seam only speaks
 *     official carrier APIs, the future Mobile Bridge companion app,
 *     or the mock provider.
 *   - Recipient validation runs in the service layer so a malformed
 *     input never reaches the provider.
 *   - The owner phone number (Wasif's) is read from config only;
 *     never hardcoded.
 */
export class PhoneService {
  private readonly provider: PhoneProvider | null;
  private lastSyncAt: string | null = null;

  constructor(
    private readonly config: AppConfig,
    private readonly audit: AuditLog,
    overrides: { provider?: PhoneProvider } = {},
  ) {
    if (overrides.provider !== undefined) {
      this.provider = overrides.provider;
      return;
    }
    // Tolerate older test fixtures that pre-date the phone config
    // section — they get the same shape as `provider: "none"`.
    const cfg = config.phone ?? {
      provider: "none" as const,
      ownerPhoneNumber: null,
      timeoutMs: 10_000,
      twilio: {
        configured: false,
        accountSid: null,
        authToken: null,
        fromNumber: null,
      },
      mobileBridge: { bridgeUrl: null, bridgeToken: null },
    };
    if (cfg.provider === "mock") {
      this.provider = new MockPhoneProvider({
        ownerPhoneNumber: cfg.ownerPhoneNumber,
        timeoutMs: cfg.timeoutMs,
      });
      return;
    }
    if (cfg.provider === "twilio") {
      this.provider = new TwilioPhoneProvider({
        ownerPhoneNumber: cfg.ownerPhoneNumber,
        timeoutMs: cfg.timeoutMs,
        accountSid: cfg.twilio.accountSid,
        authToken: cfg.twilio.authToken,
        fromNumber: cfg.twilio.fromNumber,
      });
      return;
    }
    if (cfg.provider === "mobile-bridge") {
      this.provider = new MobileBridgePhoneProvider({
        ownerPhoneNumber: cfg.ownerPhoneNumber,
        timeoutMs: cfg.timeoutMs,
        bridgeUrl: cfg.mobileBridge.bridgeUrl,
        bridgeToken: cfg.mobileBridge.bridgeToken,
      });
      return;
    }
    this.provider = null;
  }

  isConfigured(): boolean {
    return this.provider !== null;
  }

  providerId(): PhoneProviderId {
    return this.provider?.id ?? "none";
  }

  // ---- Status ---------------------------------------------------------

  async status(): Promise<PhoneProviderStatus> {
    this.allow("phone.status.read");
    return this.describeStatus();
  }

  // ---- Reads ----------------------------------------------------------

  async summary(): Promise<PhoneSummaryResponse> {
    this.allow("phone.summary.read");
    const status = await this.describeStatus();
    if (!this.provider) {
      this.note("phone.summary.read", "not-configured", { provider: "none" });
      return { status, summary: null, timestamp: now() };
    }
    try {
      const summary = await this.provider.getSummary();
      this.markSync();
      this.note("phone.summary.read", "ok", {
        provider: this.provider.id,
        unreadCount: summary?.unreadCount ?? 0,
      });
      return { status, summary, timestamp: now() };
    } catch (err) {
      this.note("phone.summary.read", "error", {
        provider: this.provider.id,
        error: safeReason(err),
      });
      return { status, summary: null, timestamp: now() };
    }
  }

  async messages(limit: number): Promise<PhoneMessagesResponse> {
    this.allow("phone.messages.read");
    const status = await this.describeStatus();
    if (!this.provider) {
      this.note("phone.messages.read", "not-configured", { provider: "none" });
      return { status, messages: [], windowSize: 0, timestamp: now() };
    }
    const clamped = Math.max(1, Math.min(limit, MESSAGES_HARD_CAP));
    try {
      const messages = await this.provider.listRecentMessages(clamped);
      this.markSync();
      this.note("phone.messages.read", "ok", {
        provider: this.provider.id,
        returned: messages.length,
      });
      return {
        status,
        messages,
        windowSize: messages.length,
        timestamp: now(),
      };
    } catch (err) {
      this.note("phone.messages.read", "error", {
        provider: this.provider.id,
        error: safeReason(err),
      });
      return { status, messages: [], windowSize: 0, timestamp: now() };
    }
  }

  async location(): Promise<PhoneLocationResponse> {
    this.allow("phone.location.read");
    const status = await this.describeStatus();
    if (!this.provider) {
      this.note("phone.location.read", "not-configured", { provider: "none" });
      return { status, location: null, timestamp: now() };
    }
    try {
      const location = await this.provider.getLocation();
      this.note("phone.location.read", location ? "ok" : "empty", {
        provider: this.provider.id,
        granted: Boolean(location),
      });
      return { status, location, timestamp: now() };
    } catch (err) {
      this.note("phone.location.read", "error", {
        provider: this.provider.id,
        error: safeReason(err),
      });
      return { status, location: null, timestamp: now() };
    }
  }

  async apps(): Promise<PhoneAppsResponse> {
    this.allow("phone.apps.read");
    const status = await this.describeStatus();
    if (!this.provider) {
      this.note("phone.apps.read", "not-configured", { provider: "none" });
      return { status, apps: [], timestamp: now() };
    }
    try {
      const apps = await this.provider.listInstalledApps();
      this.note("phone.apps.read", "ok", {
        provider: this.provider.id,
        count: apps.length,
      });
      return { status, apps, timestamp: now() };
    } catch (err) {
      this.note("phone.apps.read", "error", {
        provider: this.provider.id,
        error: safeReason(err),
      });
      return { status, apps: [], timestamp: now() };
    }
  }

  async deviceStatus(): Promise<PhoneDeviceStatusResponse> {
    this.allow("phone.device.read");
    const status = await this.describeStatus();
    if (!this.provider) {
      this.note("phone.device.read", "not-configured", { provider: "none" });
      return { status, device: null, timestamp: now() };
    }
    try {
      const device = await this.provider.getDeviceStatus();
      this.note("phone.device.read", "ok", {
        provider: this.provider.id,
        present: Boolean(device),
      });
      return { status, device, timestamp: now() };
    } catch (err) {
      this.note("phone.device.read", "error", {
        provider: this.provider.id,
        error: safeReason(err),
      });
      return { status, device: null, timestamp: now() };
    }
  }

  // ---- Send -----------------------------------------------------------

  /**
   * Validate + dispatch an outbound SMS. The action class
   * `phone.message.send` is registered in `permissions.ts` and lives
   * behind the standard low/medium risk gate. Validation runs
   * BEFORE the provider call so a malformed input never reaches the
   * wire.
   */
  async sendMessage(input: SendMessageRequest): Promise<SendMessageResult> {
    this.allow("phone.message.send");
    if (!this.provider) {
      throw new ForbiddenError(
        "Phone provider is not configured. Set WAZ_SMS_PROVIDER in .env.",
        { hint: "see docs/integrations/phone.md" },
      );
    }
    const recipient = normalizeE164(input.toPhoneNumber);
    if (!recipient) {
      throw new AppError(
        "validation_error",
        400,
        "Recipient phone number must be E.164 (e.g. +14165551234).",
        { field: "toPhoneNumber" },
      );
    }
    const body = (input.body ?? "").trim();
    if (!body) {
      throw new AppError("validation_error", 400, "Body must not be empty.", {
        field: "body",
      });
    }
    if (body.length > SEND_BODY_HARD_CAP) {
      throw new AppError(
        "validation_error",
        400,
        `Body exceeds ${SEND_BODY_HARD_CAP}-character hard cap.`,
        { field: "body", length: body.length },
      );
    }

    const result = await this.provider.sendMessage({
      toPhoneNumber: recipient,
      toDisplayName: input.toDisplayName,
      body,
    });
    const row: TextMessage = {
      id: result.providerMessageId ?? `out-${randomUUID()}`,
      direction: "outgoing",
      contact: {
        displayName: input.toDisplayName ?? null,
        phoneNumberMasked: maskPhoneNumber(recipient),
      },
      bodyPreview: result.bodyPreview || truncateBody(body).preview,
      truncated: result.truncated || body.length > 280,
      receivedAt: now(),
      read: true,
    };
    const entry = this.audit.append({
      actor: "user:wasif",
      actionClass: "phone.message.send",
      riskClass: "low",
      reversibility: "irreversible",
      target: `phone:${maskPhoneNumber(recipient)}`,
      outcome: result.state === "sent" || result.state === "queued"
        ? "success"
        : "failure",
      detail: {
        provider: this.provider.id,
        state: result.state,
        bodyLength: body.length,
        reason: result.reason,
      },
    });
    return {
      auditId: entry.id,
      providerMessageId: result.providerMessageId,
      state: result.state,
      reason: result.reason,
      message: row,
      timestamp: now(),
    };
  }

  // ---- Internal -------------------------------------------------------

  private allow(actionClass: string): void {
    const principal: Principal = { kind: "user", id: "wasif" };
    const outcome = authorize(principal, actionClass);
    if (outcome.decision !== "allow") {
      throw new ForbiddenError(outcome.reason ?? "Action denied.", {
        actionClass,
        decision: outcome.decision,
      });
    }
  }

  private async describeStatus(): Promise<PhoneProviderStatus> {
    if (!this.provider) {
      return {
        provider: "none",
        displayName: "No phone provider",
        connected: false,
        lastSyncAt: null,
        permissions: [],
        note: "Set WAZ_SMS_PROVIDER (mock | twilio | mobile-bridge) to enable.",
      };
    }
    const state = await this.provider.describeState();
    const permissions = await this.provider.listPermissions();
    return {
      provider: this.provider.id,
      displayName: this.provider.displayName,
      connected: state.ok,
      lastSyncAt: this.lastSyncAt,
      permissions,
      note: state.note,
    };
  }

  private markSync(): void {
    this.lastSyncAt = now();
  }

  private note(
    actionClass: string,
    outcome: "ok" | "empty" | "error" | "not-configured",
    detail: Record<string, unknown>,
  ): void {
    this.audit.append({
      actor: "user:wasif",
      actionClass,
      riskClass: "low",
      reversibility: "reversible",
      target: `phone:${this.provider?.id ?? "none"}`,
      outcome: outcome === "ok" || outcome === "empty" ? "success" : "failure",
      detail,
    });
  }
}

function now(): string {
  return new Date().toISOString();
}

function safeReason(err: unknown): string {
  if (err instanceof Error) {
    const m = err.message;
    if (m.length > 200) return `${m.slice(0, 200)}…`;
    return m;
  }
  return "unknown error";
}
