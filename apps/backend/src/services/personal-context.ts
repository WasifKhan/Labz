import type {
  PersonalContextSource,
  PersonalContextSourceState,
  PersonalContextStatus,
  UserPreference,
} from "@labz/contracts";

import type { AppConfig } from "../config.js";
import type { GoogleService } from "./google/index.js";
import type { PreferencesService } from "./preferences.js";

/**
 * Personal-context resolver — Labeeb-first identity seam (ADR-0007).
 *
 * Owns two responsibilities at the foundation slice:
 *
 *   1. Expose the canonical Labeeb identity record (display name +
 *      primary email) loaded from the local environment. This is
 *      what the chat system prompt embeds so the LLM stops behaving
 *      like a generic assistant.
 *
 *   2. Report per-source readiness for the home page. Each source
 *      has a stable id, a human label, a state enum that distinguishes
 *      `not-configured` / `not-connected` / `scope-missing` / `ready`,
 *      and a `required` flag. The frontend uses the aggregate to
 *      decide whether to render the load-time error state instead of
 *      letting individual panels silently degrade (root CLAUDE.md §5.5).
 *
 * Future personal-fact resolution (DOB, hometown, …) will plug into
 * this module as a `resolveFact(kind)` method. The current slice
 * does not pull real facts from Drive/Gmail; the chat prompt simply
 * names the sources Labz can reach so the LLM does not refuse to
 * answer personal questions outright.
 *
 * Out of scope here:
 *   - Memory writes (Personal Context and Memory agent's purview).
 *   - Authorization decisions (delegated to permissions.ts).
 *   - Side-effecting reads — every source query is read-only and
 *     already audit-logged by the underlying service.
 */
export class PersonalContextService {
  constructor(
    private readonly config: AppConfig,
    private readonly google: GoogleService,
    private readonly preferences: PreferencesService | null = null,
  ) {}

  /**
   * Read durable user preferences for prompt-time hydration (ADR-0015).
   * Returns [] when the preferences service is not wired in (e.g.
   * in older tests). Read failures are swallowed — a broken
   * preferences store must never break a chat or draft call.
   */
  listPreferences(): UserPreference[] {
    if (!this.preferences) return [];
    try {
      return this.preferences.list();
    } catch {
      return [];
    }
  }

  /** The Labeeb identity record. Non-secret, safe to render server-side. */
  identity(): LabeebIdentity {
    const displayName = formatDisplayName(
      this.config.applicant.firstName,
      this.config.applicant.lastName,
    );
    const primaryEmail = this.config.applicant.email.trim();
    return {
      displayName: displayName || null,
      primaryEmail: primaryEmail || null,
      identityLoaded: Boolean(displayName && primaryEmail),
    };
  }

  /**
   * Per-source readiness for the home page. The Google sources are
   * marked required because the home page surfaces them as the
   * baseline personal-context panels; OpenAI is required because the
   * chat surface depends on it.
   */
  async describe(): Promise<PersonalContextStatus> {
    const identity = this.identity();
    const sources: PersonalContextSource[] = [];

    sources.push(toSource("identity", "Identity", {
      state: identity.identityLoaded ? "ready" : "not-configured",
      required: true,
      reason: identity.identityLoaded
        ? `Loaded as ${identity.displayName} <${identity.primaryEmail}>.`
        : "Identity not loaded. Set LABZ_OWNER_FIRST_NAME / LABZ_OWNER_LAST_NAME / LABZ_OWNER_EMAIL in .env.",
    }));

    sources.push(toSource("llm.openai", "Chat model", {
      state: this.config.llm.openaiConfigured ? "ready" : "not-configured",
      required: (this.config.llm.promptProvider ?? "openai") === "openai",
      reason: this.config.llm.openaiConfigured
        ? `OpenAI configured (model ${this.config.llm.openaiModel}).`
        : (this.config.llm.promptProvider ?? "openai") === "openai"
          ? "PROMPT_PROVIDER=openai but OPENAI_API_KEY is not set. /api/chat returns 503."
          : "PROMPT_PROVIDER=none. Chat is intentionally disabled.",
    }));

    const ttsReady =
      this.config.llm.ttsProvider === "elevenlabs"
        ? Boolean(this.config.llm.elevenLabsApiKey)
        : this.config.llm.openaiConfigured;
    sources.push(toSource("voice.tts", "Voice / TTS", {
      state: ttsReady ? "ready" : "not-configured",
      required: false,
      reason: ttsReady
        ? `Voice provider ${this.config.llm.voiceProvider}; TTS provider ${this.config.llm.ttsProvider}.`
        : this.config.llm.ttsProvider === "elevenlabs"
          ? "TTS_PROVIDER=elevenlabs but ELEVENLABS_API_KEY is not set. Voice playback falls back or stays disabled."
          : "OpenAI TTS needs OPENAI_API_KEY. Voice playback falls back or stays disabled.",
    }));

    sources.push(toSource("auth.login", "App login", {
      state: this.config.auth?.configured ? "ready" : "not-configured",
      required: false,
      reason: this.config.auth?.configured
        ? `AUTH_PROVIDER=${this.config.auth.provider ?? "google"} configured for ${this.config.auth.allowedEmail}.`
        : "Local development uses loopback bypass. Set AUTH_PROVIDER=google plus AUTH_* values to test login.",
    }));

    // Google read-only foundation surfaces. We ask GoogleService for
    // its current status once and derive per-surface state from the
    // returned shape rather than making three round-trips.
    let googleSummary: GoogleSummary;
    try {
      googleSummary = await summarizeGoogle(this.google);
    } catch (err) {
      googleSummary = {
        connected: false,
        state: "error",
        reason: formatGoogleStatusError(err),
        enabledSurfaces: new Set(),
        identityEmail: null,
      };
    }

    sources.push(toSource("google.identity", "Google account", {
      state: googleSummary.state === "ready" ? "ready" : googleSummary.state,
      required: false,
      reason: googleSummary.reason,
    }));
    sources.push(toSource("google.gmail", "Gmail (read)", {
      state: deriveSurfaceState(googleSummary, "gmail"),
      required: false,
      reason: deriveSurfaceReason(googleSummary, "gmail"),
    }));
    sources.push(toSource("google.calendar", "Calendar (read)", {
      state: deriveSurfaceState(googleSummary, "calendar"),
      required: false,
      reason: deriveSurfaceReason(googleSummary, "calendar"),
    }));
    sources.push(toSource("google.drive", "Drive (read)", {
      state: deriveSurfaceState(googleSummary, "drive"),
      required: false,
      reason: deriveSurfaceReason(googleSummary, "drive"),
    }));

    const allReady = sources.every((s) => !s.required || s.state === "ready");
    const layerState = allReady
      ? "ready"
      : sources.some((s) => s.required && s.state === "error")
        ? "degraded"
        : "not-configured";

    return {
      name: "personal",
      status: layerState,
      notes: allReady
        ? `Labeeb-first identity ready. Sources: ${sources.length}.`
        : "One or more required sources are not ready. See sources[] for which.",
      identityLoaded: identity.identityLoaded,
      displayName: identity.displayName,
      primaryEmail: identity.primaryEmail,
      sources,
    };
  }
}

export interface LabeebIdentity {
  displayName: string | null;
  primaryEmail: string | null;
  identityLoaded: boolean;
}

interface GoogleSummary {
  connected: boolean;
  state: PersonalContextSourceState;
  reason: string;
  enabledSurfaces: Set<string>;
  identityEmail: string | null;
}

async function summarizeGoogle(google: GoogleService): Promise<GoogleSummary> {
  const s = await google.status();
  if (s.state === "not-configured") {
    return {
      connected: false,
      state: "not-configured",
      reason: s.reason,
      enabledSurfaces: new Set(),
      identityEmail: null,
    };
  }
  if (s.state === "disconnected") {
    return {
      connected: false,
      state: "not-connected",
      reason: s.reason,
      enabledSurfaces: new Set(),
      identityEmail: null,
    };
  }
  if (s.state === "error") {
    return {
      connected: false,
      state: "error",
      reason: s.reason,
      enabledSurfaces: new Set(),
      identityEmail: null,
    };
  }
  const enabled = new Set(
    s.surfaces.filter((x) => x.enabled).map((x) => x.id),
  );
  return {
    connected: true,
    state: "ready",
    reason: s.identity?.email
      ? `Connected as ${s.identity.email}.`
      : "Connected.",
    enabledSurfaces: enabled,
    identityEmail: s.identity?.email ?? null,
  };
}

function deriveSurfaceState(
  summary: GoogleSummary,
  surface: "gmail" | "calendar" | "drive",
): PersonalContextSourceState {
  if (!summary.connected) {
    // When Google is not configured / not connected / errored, every
    // surface inherits that state — the frontend already shows the
    // top-level reason in the Google identity row.
    if (summary.state === "ready") return "ready";
    return summary.state;
  }
  return summary.enabledSurfaces.has(surface) ? "ready" : "scope-missing";
}

function deriveSurfaceReason(summary: GoogleSummary, surface: string): string {
  if (!summary.connected) return summary.reason;
  if (summary.enabledSurfaces.has(surface)) {
    return `${capitalize(surface)} scope granted.`;
  }
  return `Connected, but the ${surface} scope is not granted on the stored token. Re-run consent to enable.`;
}

function toSource(
  id: string,
  label: string,
  body: { state: PersonalContextSourceState; required: boolean; reason: string },
): PersonalContextSource {
  return {
    id,
    label,
    state: body.state,
    required: body.required,
    reason: body.reason,
  };
}

function formatDisplayName(first: string, last: string): string {
  const f = first.trim();
  const l = last.trim();
  if (f && l) return `${f} ${l}`;
  return f || l || "";
}

function capitalize(s: string): string {
  return s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1);
}

/**
 * Produce a human-useful reason when `google.status()` itself throws.
 * The two common cases are a raw network failure (the backend can't
 * reach `oauth2.googleapis.com` — DNS, VPN, firewall) and an upstream
 * 5xx. We distinguish them so the home page doesn't mis-render a
 * network outage as a permissions problem.
 */
function formatGoogleStatusError(err: unknown): string {
  if (!err || typeof err !== "object") return "Google status unavailable.";
  const visited = new Set<unknown>();
  let cursor: unknown = err;
  while (cursor && typeof cursor === "object" && !visited.has(cursor)) {
    visited.add(cursor);
    const code = (cursor as { code?: unknown }).code;
    if (typeof code === "string") {
      const upper = code.toUpperCase();
      if (
        upper === "ETIMEDOUT" ||
        upper === "ENOTFOUND" ||
        upper === "ECONNREFUSED" ||
        upper === "ENETUNREACH" ||
        upper === "EHOSTUNREACH" ||
        upper === "EAI_AGAIN"
      ) {
        return `Backend cannot reach Google (${upper}). Check the backend's outbound network — under Docker, restart Docker Desktop and disable any VPN that captures 172.x routes.`;
      }
    }
    cursor = (cursor as { cause?: unknown }).cause;
  }
  const message = (err as { message?: unknown }).message;
  if (typeof message === "string" && message.toLowerCase().includes("fetch failed")) {
    return "Backend cannot reach Google (network unreachable from backend). Check the backend's outbound network — under Docker, restart Docker Desktop and disable any VPN that captures 172.x routes.";
  }
  return "Google status unavailable.";
}
