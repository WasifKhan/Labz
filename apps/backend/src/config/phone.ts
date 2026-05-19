import type { AppConfig } from "../config.js";

import { readNumber, readOptional } from "./_env.js";

export type PhoneConfig = AppConfig["phone"];

export function loadPhone(): PhoneConfig {
  const rawProvider = (readOptional("LABZ_SMS_PROVIDER") ?? "none").toLowerCase();
  const provider: AppConfig["phone"]["provider"] =
    rawProvider === "mock" ||
    rawProvider === "twilio" ||
    rawProvider === "mobile-bridge"
      ? rawProvider
      : "none";
  const twilioSid = readOptional("TWILIO_ACCOUNT_SID");
  const twilioToken = readOptional("TWILIO_AUTH_TOKEN");
  const twilioFrom = readOptional("TWILIO_FROM_NUMBER");
  return {
    provider,
    ownerPhoneNumber: readOptional("LABZ_OWNER_PHONE_NUMBER"),
    timeoutMs: readNumber("LABZ_PHONE_TIMEOUT_MS", 10_000),
    twilio: {
      configured: Boolean(twilioSid && twilioToken && twilioFrom),
      accountSid: twilioSid,
      authToken: twilioToken,
      fromNumber: twilioFrom,
    },
    mobileBridge: {
      bridgeUrl: readOptional("LABZ_MOBILE_BRIDGE_URL"),
      bridgeToken: readOptional("LABZ_MOBILE_BRIDGE_TOKEN"),
    },
  };
}

export function redactPhone(c: PhoneConfig): Record<string, unknown> {
  return c
    ? {
        provider: c.provider,
        ownerPhoneNumberPresent: Boolean(c.ownerPhoneNumber),
        timeoutMs: c.timeoutMs,
        twilioConfigured: c.twilio.configured,
        mobileBridgeUrlPresent: Boolean(c.mobileBridge.bridgeUrl),
      }
    : { provider: "none" };
}
