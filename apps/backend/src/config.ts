import { config as loadDotenv } from "dotenv";

import { readNumber, readString } from "./config/_env.js";
import {
  loadApplicant,
  loadAuth,
  loadBanking,
  loadCaptcha,
  loadDatabase,
  loadGoogle,
  loadHealth,
  loadJobs,
  loadLlm,
  loadMemory,
  loadPhone,
  loadSocial,
  loadWeather,
} from "./config/loaders.js";
import {
  redactApplicant,
  redactAuth,
  redactBanking,
  redactCaptcha,
  redactDatabase,
  redactGoogle,
  redactHealth,
  redactJobs,
  redactLlm,
  redactMemory,
  redactPhone,
  redactSocial,
  redactWeather,
} from "./config/redactors.js";

loadDotenv();

export interface AppConfig {
  nodeEnv: "development" | "production" | "test";
  host: string;
  port: number;
  corsOrigins: string[];
  database: {
    /** Postgres-style URL; currently unused. Reserved for the eventual Postgres migration. */
    url: string | null;
    /**
     * Path to the SQLite file the backend uses as its durable store.
     * `":memory:"` is used by tests for an ephemeral in-process DB.
     * The default lives in `data/waz.sqlite` next to google-tokens.json
     * inside the persisted `waz-backend-data` volume.
     */
    sqlitePath: string;
  };
  llm: {
    /** Whether OpenAI credentials are present. Does not imply authorization. */
    openaiConfigured: boolean;
    /** Lazily read at use; never logged. */
    openaiApiKey: string | null;
    /** Default model id for the foundation-test chat. */
    openaiModel: string;
    /** Max output tokens cap for the foundation-test chat. */
    openaiMaxOutputTokens: number;
    /** Request timeout in ms for the foundation-test chat. */
    openaiTimeoutMs: number;
    /**
     * Default OpenAI TTS model (ADR-0020). `gpt-4o-mini-tts` is the
     * only model in the catalog that accepts the `instructions`
     * field, which we use to forward the VoiceProfile stylePrompt.
     */
    openaiTtsModel: string;
    /**
     * Default OpenAI TTS voice id (ADR-0020). `ash` is the closest
     * public-catalog match to Waz's "chill, laid-back, young-adult
     * NA male" direction. Public catalog only — no cloned voices.
     */
    openaiTtsVoice: string;
    /** Default audio format. Web `Audio` plays mp3 reliably. */
    openaiTtsFormat: "mp3" | "wav" | "opus" | "aac" | "flac" | "pcm";
    /** Request timeout in ms for /v1/audio/speech. */
    openaiTtsTimeoutMs: number;
    /** Hard server-side cap on per-call text length. */
    openaiTtsMaxInputChars: number;
    /**
     * Active TTS provider for /api/voice/speak. Auto-detected from
     * the configured credentials — ElevenLabs is preferred when
     * `ELEVENLABS_API_KEY` is set (the more expressive catalog, better
     * at the casual, conversational register Waz aims for), otherwise
     * the resolver falls back to OpenAI. Set `WAZ_TTS_PROVIDER=openai`
     * or `=elevenlabs` to force a specific provider. When the selected
     * provider's key is missing, the service stays disabled (503) — we
     * don't silently fall back across providers.
     */
    ttsProvider: "openai" | "elevenlabs";
    /** ElevenLabs API key. Read server-side only, never logged. */
    elevenLabsApiKey: string | null;
    /**
     * Default ElevenLabs model. `eleven_multilingual_v2` is the
     * stable expressive model; `eleven_v3` (alpha) is more emotive
     * and accepts inline audio tags. Override per env when iterating.
     */
    elevenLabsModel: string;
    /**
     * Default ElevenLabs voice id. `nPczCjzI2devNBz1zQrb` is "Brian"
     * — a smooth, casual male voice that reads as a laid-back young-
     * adult NA register (closest catalog match to Waz's direction).
     */
    elevenLabsVoiceId: string;
    /** Request timeout in ms for the ElevenLabs TTS endpoint. */
    elevenLabsTimeoutMs: number;
    /** 0..1; lower = more variation. */
    elevenLabsStability: number;
    /** 0..1; how closely to match the source voice character. */
    elevenLabsSimilarityBoost: number;
    /** 0..1; expressiveness — higher reads more emotive. */
    elevenLabsStyle: number;
    /** Speaker-boost flag — slightly higher fidelity at low cost. */
    elevenLabsSpeakerBoost: boolean;
  };
  google: {
    /** True iff client id + secret + redirect URI are present. */
    configured: boolean;
    /** OAuth client id. Read server-side only. */
    clientId: string | null;
    /** OAuth client secret. Read server-side only. NEVER logged. */
    clientSecret: string | null;
    /** Configured redirect URI; must match the Google OAuth client. */
    redirectUri: string;
    /** Optional refresh token to seed the token store on first boot. */
    bootstrapRefreshToken: string | null;
    /** Absolute path the token file lives at. Mode 0600. */
    tokenPath: string;
    /** Where the browser should land after a successful OAuth callback. */
    successRedirectUrl: string;
    /** Where the browser should land after a failed OAuth callback. */
    failureRedirectUrl: string;
    /**
     * Gmail-attachment kill switch (ADR-0030 §9). Default `false`.
     * When `false`, the upload endpoint and any prepare body carrying
     * `attachments[]` return `403 attachments_not_authorized`. The
     * existing no-attachment send / draft-create flow is unchanged.
     * When `true`, `assertGmailAttachmentInvariants()` runs at boot
     * (heap floor, scope, audit-sink) and refuses to start on
     * misconfiguration.
     */
    attachmentsLive: boolean;
  };
  audit: {
    /** Max entries the in-memory ring buffer retains. */
    bufferSize: number;
  };
  approvals: {
    /** Default TTL applied to a new approval request, in seconds. */
    defaultTtlSeconds: number;
  };
  jobs: {
    /**
     * When false (default), all job providers stay in fixture mode and
     * never call out. When true, providers MAY hit their public, read-
     * only board APIs — never authenticated, never POST. The
     * application stub never submits regardless of this flag.
     */
    liveFetch: boolean;
    /**
     * Hard kill-switch for the submission endpoint. Even when true,
     * submission only records a 'submission-deferred' stub in this
     * slice (CLAUDE.md §12); the flag is here to gate future authorized
     * provider+account pairings.
     */
    submissionsAuthorized: false;
    /** Primary public Greenhouse board slug used in live mode. */
    greenhouseBoard: string | null;
    /**
     * Optional additional Greenhouse board slugs to fan out across in
     * live mode (comma-separated env). Empty when only the primary
     * slug is configured. Including the primary in this list is fine —
     * de-duplicated at runtime.
     */
    greenhouseBoards: string[];
    /** Primary public Lever company slug used in live mode. */
    leverCompany: string | null;
    /** Optional additional Lever company slugs (multi-board fan-out). */
    leverCompanies: string[];
    /** Primary public Ashby org slug used in live mode. */
    ashbyOrg: string | null;
    /** Optional additional Ashby org slugs (multi-board fan-out). */
    ashbyOrgs: string[];
    /** Per-request timeout in ms when live-fetching a provider. */
    timeoutMs: number;
    /**
     * ADR-0018: prefer the Puppeteer-based browser driver for apply
     * when live mode is on. Defaults to true so a Chromium-equipped
     * environment uses it automatically; set `WAZ_APPLY_BROWSER=off`
     * to force the wire-POST fallback. The driver itself lazy-loads
     * Puppeteer; a missing optional dep falls through to the
     * wire-POST path without a startup error.
     */
    browserApplyEnabled: boolean;
  };
  /**
   * Public weather source for ambient home-page status (ADR-0025).
   * Open-Meteo requires no account credentials for this use. The
   * default location is Toronto, Ontario; adding more locations is a
   * config/service extension, not a frontend hard-code.
   */
  weather: {
    provider: "open-meteo" | "none";
    timeoutMs: number;
    cacheTtlMs: number;
    staleAfterMs: number;
  };
  /**
   * Banking integration (CIBC via a Plaid/Flinks-style provider).
   * Read-only by design. ADR-0008 authorizes balance/transaction
   * reads only; money movement (transfers, bill payments) is hard-
   * blocked at the architecture level — see services/banking.ts.
   */
  banking: {
    /**
     * Provider id. "none" means no banking provider is configured
     * at all (homepage card stays in the "not configured" state).
     * "mock" runs an in-process fixture; clearly labeled in the UI
     * and the only mode acceptable for tests.
     */
    provider: "plaid" | "flinks" | "mock" | "none";
    /** Display name surfaced on the UI card. Defaults to "CIBC". */
    institutionName: string;
    /** Optional comma-separated allow-list of provider account ids. */
    accountFilter: string[] | null;
    /** Recent-purchase window in days (clamped 1-90). */
    recentWindowDays: number;
    /** Per-provider request timeout in ms. */
    timeoutMs: number;
    plaid: {
      /** True iff client id + secret + access token are all present. */
      configured: boolean;
      /** Plaid client id. Read server-side only. */
      clientId: string | null;
      /** Plaid client secret. Read server-side only. NEVER logged. */
      clientSecret: string | null;
      /** Plaid environment hostname segment (sandbox/development/production). */
      environment: "sandbox" | "development" | "production";
      /**
       * Durable access token for Wasif's linked institution. Obtained
       * out-of-band via Plaid Link (no in-app link flow in this slice);
       * see docs/integrations/banking-setup.md. Treated as a secret.
       */
      accessToken: string | null;
    };
  };
  /**
   * Phone integration (read-only context + outbound SMS).
   *
   * The owner phone number (Wasif's) is read from env only; never
   * hardcoded. `provider: "none"` leaves the home-page Phone widget
   * in the "not configured" state.
   */
  phone: {
    provider: "mock" | "twilio" | "mobile-bridge" | "none";
    /** Wasif's own number in E.164 form, when configured. */
    ownerPhoneNumber: string | null;
    /** Per-request timeout in ms. */
    timeoutMs: number;
    twilio: {
      configured: boolean;
      accountSid: string | null;
      /** Auth token. Secret — never logged. */
      authToken: string | null;
      fromNumber: string | null;
    };
    mobileBridge: {
      bridgeUrl: string | null;
      /** Pairing bearer token. Secret — never logged. */
      bridgeToken: string | null;
    };
  };
  /**
   * Smartwatch / health integration (read-only sensitive metrics).
   * `provider: "none"` leaves the Health widget in the
   * "not configured" state.
   */
  health: {
    provider:
      | "mock"
      | "apple-health"
      | "google-fit"
      | "fitbit"
      | "garmin"
      | "oura"
      | "none";
    timeoutMs: number;
    appleHealth: { bridgeUrl: string | null };
    googleFit: {
      configured: boolean;
      clientId: string | null;
      clientSecret: string | null;
    };
    fitbit: {
      configured: boolean;
      clientId: string | null;
      clientSecret: string | null;
    };
    oura: {
      configured: boolean;
      clientId: string | null;
      clientSecret: string | null;
    };
  };
  /**
   * Social media integration (read + draft + publish).
   * `mockProviders` is the set of platforms running the mock
   * adapter regardless of real credentials — for local dev so the
   * UI stays populated.
   */
  social: {
    mockProviders: Set<"instagram" | "x" | "youtube">;
    timeoutMs: number;
    instagram: {
      configured: boolean;
      clientId: string | null;
      clientSecret: string | null;
      accessToken: string | null;
    };
    x: {
      configured: boolean;
      clientId: string | null;
      clientSecret: string | null;
      accessToken: string | null;
    };
    youtube: {
      configured: boolean;
      clientId: string | null;
      clientSecret: string | null;
      accessToken: string | null;
    };
  };
  /**
   * Applicant profile used as the seed for the candidate-package
   * review screen. None of these are secrets; all are safe to log.
   * Empty values mean "unknown" — the UI shows them as missing.
   */
  applicant: {
    firstName: string;
    lastName: string;
    email: string;
    phone: string | null;
    location: string | null;
    linkedinUrl: string | null;
    portfolioUrl: string | null;
    githubUrl: string | null;
    /** Free-form salary expectation answer used only when an apply page asks. */
    salaryExpectation?: string | null;
    /** Substring used to detect resume PDFs in Drive (case-insensitive). */
    resumeNameHint: string;
  };
  /**
   * Persistent-memory configuration (ADR-0021). All values have
   * conservative defaults so memory works without any env tuning.
   * Drive truth-folder ids are optional — the sync simply skips
   * folders that are not configured.
   */
  memory: {
    /** Conversation-log retention window in days. Default 365. */
    conversationRetentionDays: number;
    /** Max durable-memory records returned to the chat prompt. */
    maxPromptRecords: number;
    /** Max messages of recent history quoted in the chat prompt. */
    maxPromptHistoryMessages: number;
    /** Hard cap on raw memory content in a single record (chars). */
    maxRecordChars: number;
    /** Default salience for LLM-extracted records (0..100). */
    defaultExtractionSalience: number;
    /** Cap on rolling-summary chars per session. */
    maxSessionSummaryChars: number;
    /** Whether the chat service should run opportunistic LLM extraction. */
    extractionEnabled: boolean;
    /** Folder ids for Drive-backed truth/diary memory. Null = not configured. */
    driveTruthObjectiveFolderId: string | null;
    driveTruthSubjectiveFolderId: string | null;
    driveDiaryFolderId: string | null;
    /** Per-file byte cap when summarizing a Drive document. */
    driveFileByteCap: number;
    /** Max files fetched per folder per sync. */
    driveMaxFilesPerFolder: number;
    /**
     * Semantic-retrieval embeddings (ADR-0023). Opt-in via
     * `WAZ_MEMORY_EMBEDDINGS=true`. When off, retrieval falls back to
     * the ADR-0021 lexical / salience / recency blend.
     */
    embeddings: {
      enabled: boolean;
      model: string;
      dim: number;
      batchSize: number;
      timeoutMs: number;
      /** Weight applied to cosine similarity in the blended score. */
      cosineWeight: number;
    };
    /**
     * Scheduled memory tasks (ADR-0024, ADR-0035). Each interval is
     * in minutes; `0` disables that task. The Drive sync also has a
     * `runAtBoot` toggle so the first pass can fire after startup
     * regardless of interval. ADR-0035 added `gmail-sync` and
     * `embed-backfill` to the registry.
     */
    scheduler: {
      driveSyncIntervalMinutes: number;
      driveSyncAtBoot: boolean;
      gmailSyncIntervalMinutes: number;
      rollupIntervalMinutes: number;
      sessionSummaryIntervalMinutes: number;
      embedBackfillIntervalMinutes: number;
      /** Delay before the first scheduled tick (ms). */
      startupDelayMs: number;
    };
    /**
     * Episodic-to-durable rollup tuning (ADR-0024). The default
     * heuristic promotes a phrase to a durable `theme` record when
     * it appears in `minDistinctSessions` distinct chat sessions
     * inside `windowDays`.
     */
    rollup: {
      windowDays: number;
      minDistinctSessions: number;
      maxMessagesScanned: number;
      promotedSalience: number;
      maxPromotedSalience: number;
    };
    /**
     * Per-session rolling summary (ADR-0024). The chat service
     * refreshes the summary every `refreshEveryMessages` total
     * messages; the scheduler can additionally walk active
     * sessions on an interval.
     */
    summary: {
      refreshEveryMessages: number;
      maxMessagesScanned: number;
    };
  };
  /**
   * CAPTCHA solver (ADR-0019 Band A — `jobs.application.*` only).
   * Off by default. When `live === true` AND a provider + API key are
   * present, the ADR-0018 browser-driver routes detected CAPTCHA
   * challenges through the configured solver before falling back to
   * `needs_user_action`. With `live === false` (or empty API key, or
   * unknown provider), the solver code path is unreachable.
   */
  captcha: {
    live: boolean;
    provider: "2captcha" | "none";
    /** Solver provider API key. Secret — never logged. */
    apiKey: string | null;
    timeoutMs: number;
    /**
     * Per-(parentActionClass, challengeType) allowlist. A pair NOT in
     * this map short-circuits even when the solver is otherwise live.
     */
    allowlist: ReadonlyMap<string, ReadonlySet<string>>;
  };
  /**
   * Application sign-in (ADR-0022). Distinct from the Google API
   * OAuth flow under `google` above — that one grants Waz access to
   * Wasif's Gmail / Drive / Calendar. THIS one decides whether the
   * browser hitting Waz is allowed to see Waz at all.
   *
   * Production hard rules:
   *   - `nodeEnv === "production"` and `configured === false` → boot
   *     refuses (apps/backend/src/server.ts).
   *   - `devBypass === true` is refused at boot in production.
   *   - `allowedEmail` is the ONLY email permitted to authenticate;
   *     every other Google identity is rejected with 403 even if it
   *     successfully completes Google consent.
   */
  auth: {
    /**
     * True iff loginClientId + loginClientSecret + sessionSecret +
     * allowedEmail are all set. When false in production the server
     * refuses to start; in development the auth gate is disabled and
     * a warning is logged.
     */
    configured: boolean;
    /** Google OAuth client id used for *login* (not API access). */
    loginClientId: string | null;
    /** Google OAuth client secret used for *login*. Never logged. */
    loginClientSecret: string | null;
    /** Login callback URL registered with the Google OAuth client. */
    loginCallbackUrl: string;
    /** Where the browser is sent after a successful login. */
    postLoginRedirect: string;
    /** Where the browser is sent after a failed / rejected login. */
    postLoginFailureRedirect: string;
    /** Where unauthenticated browsers are sent (the SPA's /login). */
    loginPageUrl: string;
    /**
     * The single email permitted to access this deployment. Compared
     * case-insensitively after trimming. `null` means "no one is
     * allowed" — a production deploy with `allowedEmail === null`
     * refuses to start.
     */
    allowedEmail: string | null;
    /**
     * HMAC secret for signing session cookies. Must be >= 32 chars in
     * production; shorter values refuse to boot. Never logged.
     */
    sessionSecret: string | null;
    /** Session cookie name. */
    cookieName: string;
    /**
     * Cookie Domain attribute. Null means host-only (the default and
     * recommended for split frontend/backend on a shared parent
     * domain like `.waz.ai`).
     */
    cookieDomain: string | null;
    /** Cookie Secure flag. Forced to true in production. */
    cookieSecure: boolean;
    /**
     * Cookie SameSite policy. "lax" works for top-level Google OAuth
     * redirects; "none" is only valid when `cookieSecure === true`.
     */
    cookieSameSite: "lax" | "strict" | "none";
    /** Session TTL in seconds. Defaults to 7d. */
    sessionTtlSeconds: number;
    /**
     * Origins allowed to issue cross-site requests with credentials.
     * When the frontend is hosted on a different origin from the
     * backend (the production split layout), set
     * `WAZ_APP_ORIGIN=https://<final-domain>` and the backend will
     * include that origin in the CORS allowlist.
     */
    appOrigin: string | null;
    /**
     * Trusted origins for production. Used both for CORS and to
     * reject login-callback redirects that don't match.
     */
    allowedOrigins: string[];
    /**
     * Hard development-only bypass. The middleware skips session
     * validation and decorates the request with a synthetic
     * `{ email: allowedEmail ?? "wasif.k1112@gmail.com" }` principal.
     * REFUSED at boot when `nodeEnv === "production"`. Default: false.
     */
    devBypass: boolean;
  };
}


/**
 * Build the typed `AppConfig` from the current process environment.
 * Each section's read logic lives in `config/loaders.ts` so changes to
 * one section don't collide with others in diff review. Adding a new
 * section: define the field on `AppConfig`, add a loader in
 * `loaders.ts`, mirror it in `redactors.ts`, wire it in here.
 */
export function loadConfig(): AppConfig {
  const nodeEnv = readString("NODE_ENV", "development") as AppConfig["nodeEnv"];
  return {
    nodeEnv,
    host: readString("BACKEND_HOST", "0.0.0.0"),
    port: readNumber("BACKEND_PORT", 4000),
    corsOrigins: readString("BACKEND_CORS_ORIGINS", "http://localhost:5173")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    database: loadDatabase(),
    llm: loadLlm(),
    google: loadGoogle(),
    audit: { bufferSize: readNumber("AUDIT_BUFFER_SIZE", 1000) },
    approvals: {
      defaultTtlSeconds: readNumber("APPROVAL_DEFAULT_TTL_SECONDS", 15 * 60),
    },
    jobs: loadJobs(),
    weather: loadWeather(),
    banking: loadBanking(),
    phone: loadPhone(),
    health: loadHealth(),
    social: loadSocial(),
    applicant: loadApplicant(),
    memory: loadMemory(),
    captcha: loadCaptcha(),
    auth: loadAuth(nodeEnv),
  };
}

/** Returns a copy of config with secrets masked. Use whenever config is logged. */
export function redactConfig(c: AppConfig): Record<string, unknown> {
  return {
    nodeEnv: c.nodeEnv,
    host: c.host,
    port: c.port,
    corsOrigins: c.corsOrigins,
    database: redactDatabase(c.database),
    llm: redactLlm(c.llm),
    google: redactGoogle(c.google),
    audit: c.audit,
    approvals: c.approvals,
    jobs: redactJobs(c.jobs),
    weather: redactWeather(c.weather),
    banking: redactBanking(c.banking),
    phone: redactPhone(c.phone),
    health: redactHealth(c.health),
    social: redactSocial(c.social),
    applicant: redactApplicant(c.applicant),
    memory: redactMemory(c.memory),
    captcha: redactCaptcha(c.captcha),
    auth: redactAuth(c.auth),
  };
}
