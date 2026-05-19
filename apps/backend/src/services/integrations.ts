import type {
  IntegrationDescriptor,
  IntegrationsResponse,
  LayerStatus,
} from "@labz/contracts";

import type { AppConfig } from "../config.js";
import type { GoogleService } from "./google/index.js";

/**
 * Integration / service-layer descriptors.
 *
 * Until the runtime is its own process, this service is the
 * read-only view of which connectors exist as specs and which are
 * Authorized via an accepted ADR. The implementations themselves live
 * under `apps/backend/src/providers/` (see scoped READMEs in
 * `runtime/` and `integrations/`).
 *
 * Each integration's status is derived from `AppConfig` plus the
 * authorizing ADR: configuration alone is not authorization. A
 * connector becomes `authorized` once its ADR is accepted; until then
 * its env vars only flip the descriptor between `not-configured` and
 * `configured-not-authorized`.
 */
export class IntegrationsRegistry {
  constructor(
    private readonly config: AppConfig,
    private readonly google: { isConfigured(): boolean } | null = null,
    private readonly banking: {
      isConfigured(): boolean;
      providerId(): "plaid" | "flinks" | "mock" | "none";
    } | null = null,
  ) {}

  list(): IntegrationDescriptor[] {
    const googleConfigured =
      this.google?.isConfigured() ?? this.config.google.configured;
    const bankingProvider =
      this.banking?.providerId() ?? this.config.banking.provider;
    const bankingConfigured = this.banking?.isConfigured() ?? false;
    return [
      {
        id: "google",
        displayName: "Google (Gmail, Calendar, Drive)",
        status: googleConfigured ? "authorized" : "not-configured",
        authorizingAdr: googleConfigured ? "ADR-0004" : null,
        notes: googleConfigured
          ? "Read-only foundation surfaces (Gmail, Calendar, Drive, Docs, Contacts) " +
            "authorized by ADR-0004. Connection status (and token presence) lives at " +
            "GET /api/google/status. Write actions remain forbidden by root CLAUDE.md §12."
          : "Not configured. Set GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET to enable.",
      },
      {
        id: "banking",
        displayName: `Banking (${this.config.banking.institutionName} · read-only)`,
        status: bankingConfigured ? "authorized" : "not-configured",
        authorizingAdr: bankingConfigured ? "ADR-0008" : null,
        notes: bankingConfigured
          ? `Read-only via ${bankingProvider} provider (ADR-0008). Surfaces: ` +
            "accounts, balances, recent transactions, summary. Money movement is " +
            "hard-blocked at the architecture level — no transfer / bill-pay / EFT " +
            "code paths exist, even after approval (root CLAUDE.md §12)."
          : "Not configured. Set BANKING_PROVIDER (plaid|flinks|mock) and the " +
            "matching provider env vars to enable. See docs/integrations/banking.md.",
      },
      {
        id: "openai",
        displayName: "OpenAI (foundation-test chat)",
        status: this.config.llm.openaiConfigured
          ? "authorized"
          : "not-configured",
        authorizingAdr: "ADR-0003",
        notes:
          this.config.llm.openaiConfigured
            ? "Authorized for POST /api/chat only (ADR-0003). " +
              "Server-side only; the frontend never receives the key."
            : "OPENAI_API_KEY not set. /api/chat returns 503 until set.",
      },
      {
        id: "weather",
        displayName: "Weather (Toronto, read-only)",
        status:
          (this.config.weather?.provider ?? "open-meteo") === "none"
            ? "not-configured"
            : "authorized",
        authorizingAdr:
          (this.config.weather?.provider ?? "open-meteo") === "none"
            ? null
            : "ADR-0025",
        notes:
          (this.config.weather?.provider ?? "open-meteo") === "none"
            ? "Disabled. Set LABZ_WEATHER_PROVIDER=open-meteo to enable."
            : "Read-only public current conditions and hourly forecast via Open-Meteo. " +
              "No API key, account, or personal location stream is used.",
      },
      {
        id: "phone",
        displayName: "Phone (read context + outbound SMS)",
        status:
          (this.config.phone?.provider ?? "none") === "none"
            ? "not-configured"
            : "configured-not-authorized",
        authorizingAdr: null,
        notes:
          (this.config.phone?.provider ?? "none") === "none"
            ? "Not configured. Set LABZ_SMS_PROVIDER (mock | twilio | mobile-bridge). " +
              "See docs/integrations/phone.md."
            : `Provider seam available (provider=${this.config.phone?.provider}). ` +
              "Real wire send awaits its ADR; mock provider echoes locally only.",
      },
      {
        id: "health",
        displayName: "Health (smartwatch metrics, sensitive)",
        status:
          (this.config.health?.provider ?? "none") === "none"
            ? "not-configured"
            : "configured-not-authorized",
        authorizingAdr: null,
        notes:
          (this.config.health?.provider ?? "none") === "none"
            ? "Not configured. Set LABZ_HEALTH_PROVIDER " +
              "(mock | apple-health | google-fit | fitbit | oura). " +
              "See docs/integrations/health.md."
            : `Provider seam available (provider=${this.config.health?.provider}). ` +
              "Read-only; sensitive memory. No diagnoses or medical claims surfaced.",
      },
      {
        id: "social",
        displayName: "Social media (Instagram, X, YouTube)",
        status: "configured-not-authorized",
        authorizingAdr: null,
        notes:
          "Provider seam ready for all three platforms. Mock providers " +
          `enabled for: ${
            [...(this.config.social?.mockProviders ?? new Set())].join(", ") || "none"
          }. Real publish awaits per-platform ADRs. See docs/integrations/social.md.`,
      },
    ];
  }

  toResponse(): IntegrationsResponse {
    return {
      integrations: this.list(),
      timestamp: new Date().toISOString(),
    };
  }

  /** Reports the integration seam for /api/status. */
  describe(): LayerStatus {
    const list = this.list();
    const authorized = list.filter((i) => i.status === "authorized");
    const configured = list.filter((i) => i.status === "configured-not-authorized");
    if (authorized.length > 0) {
      return {
        name: "integrations",
        status: "configured",
        notes:
          `${authorized.length} authorized (${authorized.map((i) => i.id).join(", ")}); ` +
          `${configured.length} configured but not authorized.`,
      };
    }
    if (configured.length > 0) {
      return {
        name: "integrations",
        status: "stub",
        notes:
          `Credentials present for: ${configured.map((i) => i.id).join(", ")}. ` +
          "No integration is Authorized — no third-party calls are made.",
      };
    }
    return {
      name: "integrations",
      status: "stub",
      notes: "No third-party credentials present in the local env.",
    };
  }

  authorizedIds(): string[] {
    return this.list()
      .filter((i) => i.status === "authorized")
      .map((i) => i.id);
  }
}
