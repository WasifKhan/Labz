import { resolve } from "node:path";

import { config as loadDotenv } from "dotenv";

loadDotenv();

function readString(name: string, fallback?: string): string {
  const value = process.env[name];
  if (value !== undefined && value !== "") return value;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing required environment variable: ${name}`);
}

function readNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Environment variable ${name} must be a number, got "${raw}"`);
  }
  return parsed;
}

function readOptional(name: string): string | null {
  const v = process.env[name];
  return v === undefined || v === "" ? null : v;
}

/**
 * Merge an optional primary slug + an optional comma-separated list
 * of secondary slugs into one de-duplicated array. Preserves input
 * order so the primary appears first when present. Empty / blank
 * entries are dropped.
 */
function mergeSlugs(
  primary: string | null,
  csv: string | null,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const v = raw.trim();
    if (v.length === 0 || seen.has(v)) return;
    seen.add(v);
    out.push(v);
  };
  if (primary) push(primary);
  if (csv) for (const raw of csv.split(",")) push(raw);
  return out;
}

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
    /** Substring used to detect resume PDFs in Drive (case-insensitive). */
    resumeNameHint: string;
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
}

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
    database: {
      url: readOptional("DATABASE_URL"),
      sqlitePath: resolve(
        process.cwd(),
        readString("WAZ_SQLITE_PATH", "data/waz.sqlite"),
      ),
    },
    llm: {
      openaiConfigured: Boolean(readOptional("OPENAI_API_KEY")),
      openaiApiKey: readOptional("OPENAI_API_KEY"),
      openaiModel: readString("OPENAI_MODEL", "gpt-4o-mini"),
      openaiMaxOutputTokens: readNumber("OPENAI_MAX_OUTPUT_TOKENS", 512),
      openaiTimeoutMs: readNumber("OPENAI_TIMEOUT_MS", 30_000),
    },
    google: (() => {
      const clientId = readOptional("GOOGLE_CLIENT_ID");
      const clientSecret = readOptional("GOOGLE_CLIENT_SECRET");
      const redirectUri = readString(
        "GOOGLE_REDIRECT_URI",
        "http://localhost:4000/api/google/auth/callback",
      );
      return {
        configured: Boolean(clientId && clientSecret),
        clientId,
        clientSecret,
        redirectUri,
        bootstrapRefreshToken: readOptional("GOOGLE_REFRESH_TOKEN"),
        tokenPath: resolve(
          process.cwd(),
          readString("GOOGLE_TOKEN_PATH", "data/google-tokens.json"),
        ),
        successRedirectUrl: readString(
          "GOOGLE_SUCCESS_REDIRECT_URL",
          "http://localhost:5173/?google=connected",
        ),
        failureRedirectUrl: readString(
          "GOOGLE_FAILURE_REDIRECT_URL",
          "http://localhost:5173/?google=error",
        ),
      };
    })(),
    audit: {
      bufferSize: readNumber("AUDIT_BUFFER_SIZE", 1000),
    },
    approvals: {
      defaultTtlSeconds: readNumber("APPROVAL_DEFAULT_TTL_SECONDS", 15 * 60),
    },
    jobs: (() => {
      const greenhousePrimary = readOptional("JOB_BOARDS_GREENHOUSE_BOARD");
      const leverPrimary = readOptional("JOB_BOARDS_LEVER_COMPANY");
      const ashbyPrimary = readOptional("JOB_BOARDS_ASHBY_ORG");
      const greenhouseBoards = mergeSlugs(
        greenhousePrimary,
        readOptional("JOB_BOARDS_GREENHOUSE_BOARDS"),
      );
      const leverCompanies = mergeSlugs(
        leverPrimary,
        readOptional("JOB_BOARDS_LEVER_COMPANIES"),
      );
      const ashbyOrgs = mergeSlugs(
        ashbyPrimary,
        readOptional("JOB_BOARDS_ASHBY_ORGS"),
      );
      const browserRaw = (readOptional("WAZ_APPLY_BROWSER") ?? "puppeteer")
        .toLowerCase();
      return {
        liveFetch: (readOptional("JOB_BOARDS_LIVE") ?? "").toLowerCase() === "true",
        submissionsAuthorized: false as const,
        greenhouseBoard: greenhousePrimary,
        greenhouseBoards,
        leverCompany: leverPrimary,
        leverCompanies,
        ashbyOrg: ashbyPrimary,
        ashbyOrgs,
        timeoutMs: readNumber("JOB_BOARDS_TIMEOUT_MS", 5_000),
        browserApplyEnabled: browserRaw !== "off",
      };
    })(),
    banking: (() => {
      const rawProvider = (readOptional("BANKING_PROVIDER") ?? "none").toLowerCase();
      const provider: AppConfig["banking"]["provider"] =
        rawProvider === "plaid" || rawProvider === "flinks" || rawProvider === "mock"
          ? rawProvider
          : "none";
      const plaidClientId = readOptional("PLAID_CLIENT_ID");
      const plaidClientSecret = readOptional("PLAID_CLIENT_SECRET");
      const plaidAccessToken = readOptional("PLAID_ACCESS_TOKEN");
      const rawEnv = (readOptional("PLAID_ENV") ?? "sandbox").toLowerCase();
      const plaidEnvironment: AppConfig["banking"]["plaid"]["environment"] =
        rawEnv === "production" || rawEnv === "development" ? rawEnv : "sandbox";
      const filterRaw = readOptional("BANKING_ACCOUNT_IDS");
      const accountFilter = filterRaw
        ? filterRaw.split(",").map((s) => s.trim()).filter(Boolean)
        : null;
      const windowDaysRaw = readNumber("BANKING_RECENT_WINDOW_DAYS", 14);
      const recentWindowDays = Math.min(
        Math.max(Math.trunc(windowDaysRaw), 1),
        90,
      );
      return {
        provider,
        institutionName: readString("BANKING_INSTITUTION_NAME", "CIBC"),
        accountFilter: accountFilter && accountFilter.length > 0 ? accountFilter : null,
        recentWindowDays,
        timeoutMs: readNumber("BANKING_TIMEOUT_MS", 10_000),
        plaid: {
          configured: Boolean(
            plaidClientId && plaidClientSecret && plaidAccessToken,
          ),
          clientId: plaidClientId,
          clientSecret: plaidClientSecret,
          environment: plaidEnvironment,
          accessToken: plaidAccessToken,
        },
      };
    })(),
    phone: (() => {
      const rawProvider = (readOptional("WAZ_SMS_PROVIDER") ?? "none").toLowerCase();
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
        ownerPhoneNumber: readOptional("WAZ_OWNER_PHONE_NUMBER"),
        timeoutMs: readNumber("WAZ_PHONE_TIMEOUT_MS", 10_000),
        twilio: {
          configured: Boolean(twilioSid && twilioToken && twilioFrom),
          accountSid: twilioSid,
          authToken: twilioToken,
          fromNumber: twilioFrom,
        },
        mobileBridge: {
          bridgeUrl: readOptional("WAZ_MOBILE_BRIDGE_URL"),
          bridgeToken: readOptional("WAZ_MOBILE_BRIDGE_TOKEN"),
        },
      };
    })(),
    health: (() => {
      const rawProvider = (readOptional("WAZ_HEALTH_PROVIDER") ?? "none").toLowerCase();
      const provider: AppConfig["health"]["provider"] =
        rawProvider === "mock" ||
        rawProvider === "apple-health" ||
        rawProvider === "google-fit" ||
        rawProvider === "fitbit" ||
        rawProvider === "garmin" ||
        rawProvider === "oura"
          ? rawProvider
          : "none";
      const googleFitClientId = readOptional("GOOGLE_FIT_CLIENT_ID");
      const googleFitClientSecret = readOptional("GOOGLE_FIT_CLIENT_SECRET");
      const fitbitClientId = readOptional("FITBIT_CLIENT_ID");
      const fitbitClientSecret = readOptional("FITBIT_CLIENT_SECRET");
      const ouraClientId = readOptional("OURA_CLIENT_ID");
      const ouraClientSecret = readOptional("OURA_CLIENT_SECRET");
      return {
        provider,
        timeoutMs: readNumber("WAZ_HEALTH_TIMEOUT_MS", 10_000),
        appleHealth: { bridgeUrl: readOptional("APPLE_HEALTH_BRIDGE_URL") },
        googleFit: {
          configured: Boolean(googleFitClientId && googleFitClientSecret),
          clientId: googleFitClientId,
          clientSecret: googleFitClientSecret,
        },
        fitbit: {
          configured: Boolean(fitbitClientId && fitbitClientSecret),
          clientId: fitbitClientId,
          clientSecret: fitbitClientSecret,
        },
        oura: {
          configured: Boolean(ouraClientId && ouraClientSecret),
          clientId: ouraClientId,
          clientSecret: ouraClientSecret,
        },
      };
    })(),
    social: (() => {
      const mockCsv = readOptional("WAZ_SOCIAL_MOCK_PROVIDERS") ?? "";
      const mock = new Set<"instagram" | "x" | "youtube">();
      for (const raw of mockCsv.split(",")) {
        const v = raw.trim().toLowerCase();
        if (v === "instagram" || v === "x" || v === "youtube") mock.add(v);
      }
      const igId = readOptional("INSTAGRAM_CLIENT_ID");
      const igSecret = readOptional("INSTAGRAM_CLIENT_SECRET");
      const igToken = readOptional("INSTAGRAM_ACCESS_TOKEN");
      const xId = readOptional("X_CLIENT_ID");
      const xSecret = readOptional("X_CLIENT_SECRET");
      const xToken = readOptional("X_ACCESS_TOKEN");
      const ytId = readOptional("YOUTUBE_CLIENT_ID");
      const ytSecret = readOptional("YOUTUBE_CLIENT_SECRET");
      const ytToken = readOptional("YOUTUBE_ACCESS_TOKEN");
      return {
        mockProviders: mock,
        timeoutMs: readNumber("WAZ_SOCIAL_TIMEOUT_MS", 10_000),
        instagram: {
          configured: Boolean(igId && igSecret),
          clientId: igId,
          clientSecret: igSecret,
          accessToken: igToken,
        },
        x: {
          configured: Boolean(xId && xSecret),
          clientId: xId,
          clientSecret: xSecret,
          accessToken: xToken,
        },
        youtube: {
          configured: Boolean(ytId && ytSecret),
          clientId: ytId,
          clientSecret: ytSecret,
          accessToken: ytToken,
        },
      };
    })(),
    applicant: {
      firstName: readString("WAZ_APPLICANT_FIRST_NAME", "Wasif"),
      lastName: readString("WAZ_APPLICANT_LAST_NAME", "Khan"),
      email: readString("WAZ_APPLICANT_EMAIL", "wasif.k1112@gmail.com"),
      phone: readOptional("WAZ_APPLICANT_PHONE"),
      location: readOptional("WAZ_APPLICANT_LOCATION"),
      linkedinUrl: readOptional("WAZ_APPLICANT_LINKEDIN_URL"),
      portfolioUrl: readOptional("WAZ_APPLICANT_PORTFOLIO_URL"),
      githubUrl: readOptional("WAZ_APPLICANT_GITHUB_URL"),
      resumeNameHint: readString("WAZ_APPLICANT_RESUME_HINT", "resume"),
    },
    captcha: (() => {
      const rawProvider = (readOptional("CAPTCHA_SOLVER_PROVIDER") ?? "").toLowerCase();
      const provider: AppConfig["captcha"]["provider"] =
        rawProvider === "2captcha" ? "2captcha" : "none";
      const apiKey = readOptional("CAPTCHA_SOLVER_API_KEY");
      const liveRaw = (readOptional("CAPTCHA_SOLVER_LIVE") ?? "").toLowerCase();
      const live = liveRaw === "true" && provider !== "none" && Boolean(apiKey);
      const rawAllowlist = readOptional("CAPTCHA_SOLVER_ALLOWLIST") ?? "";
      const allowlist = new Map<string, Set<string>>();
      for (const line of rawAllowlist.split(/[,\n]/)) {
        const trimmed = line.trim();
        if (trimmed.length === 0) continue;
        const colonIdx = trimmed.indexOf(":");
        if (colonIdx < 0) continue;
        const action = trimmed.slice(0, colonIdx).trim();
        const types = trimmed.slice(colonIdx + 1).trim();
        if (!action || !types) continue;
        const existing = allowlist.get(action) ?? new Set<string>();
        for (const t of types.split(",")) {
          const v = t.trim().toLowerCase();
          if (v) existing.add(v);
        }
        allowlist.set(action, existing);
      }
      return {
        live,
        provider,
        apiKey,
        timeoutMs: readNumber("CAPTCHA_SOLVER_TIMEOUT_MS", 120_000),
        allowlist: allowlist as ReadonlyMap<string, ReadonlySet<string>>,
      };
    })(),
  };
}

/** Returns a copy of config with secrets masked. Use whenever config is logged. */
export function redactConfig(c: AppConfig): Record<string, unknown> {
  return {
    nodeEnv: c.nodeEnv,
    host: c.host,
    port: c.port,
    corsOrigins: c.corsOrigins,
    database: {
      url: c.database.url ? "<redacted>" : null,
      sqlitePath: c.database.sqlitePath,
    },
    llm: {
      openaiConfigured: c.llm.openaiConfigured,
      openaiModel: c.llm.openaiModel,
      openaiMaxOutputTokens: c.llm.openaiMaxOutputTokens,
      openaiTimeoutMs: c.llm.openaiTimeoutMs,
    },
    google: {
      configured: c.google.configured,
      redirectUri: c.google.redirectUri,
      tokenPath: c.google.tokenPath,
      successRedirectUrl: c.google.successRedirectUrl,
      failureRedirectUrl: c.google.failureRedirectUrl,
      bootstrapRefreshTokenPresent: Boolean(c.google.bootstrapRefreshToken),
    },
    audit: c.audit,
    approvals: c.approvals,
    jobs: {
      liveFetch: c.jobs.liveFetch,
      submissionsAuthorized: c.jobs.submissionsAuthorized,
      greenhouseBoardPresent: Boolean(c.jobs.greenhouseBoard),
      greenhouseBoardCount: c.jobs.greenhouseBoards.length,
      leverCompanyPresent: Boolean(c.jobs.leverCompany),
      leverCompanyCount: c.jobs.leverCompanies.length,
      ashbyOrgPresent: Boolean(c.jobs.ashbyOrg),
      ashbyOrgCount: c.jobs.ashbyOrgs.length,
      timeoutMs: c.jobs.timeoutMs,
    },
    banking: {
      provider: c.banking.provider,
      institutionName: c.banking.institutionName,
      accountFilterCount: c.banking.accountFilter?.length ?? 0,
      recentWindowDays: c.banking.recentWindowDays,
      timeoutMs: c.banking.timeoutMs,
      plaid: {
        configured: c.banking.plaid.configured,
        environment: c.banking.plaid.environment,
        clientIdPresent: Boolean(c.banking.plaid.clientId),
        accessTokenPresent: Boolean(c.banking.plaid.accessToken),
      },
    },
    phone: c.phone
      ? {
          provider: c.phone.provider,
          ownerPhoneNumberPresent: Boolean(c.phone.ownerPhoneNumber),
          timeoutMs: c.phone.timeoutMs,
          twilioConfigured: c.phone.twilio.configured,
          mobileBridgeUrlPresent: Boolean(c.phone.mobileBridge.bridgeUrl),
        }
      : { provider: "none" },
    health: c.health
      ? {
          provider: c.health.provider,
          timeoutMs: c.health.timeoutMs,
          appleHealthBridgePresent: Boolean(c.health.appleHealth.bridgeUrl),
          googleFitConfigured: c.health.googleFit.configured,
          fitbitConfigured: c.health.fitbit.configured,
          ouraConfigured: c.health.oura.configured,
        }
      : { provider: "none" },
    social: c.social
      ? {
          mockProviders: [...c.social.mockProviders],
          timeoutMs: c.social.timeoutMs,
          instagramConfigured: c.social.instagram.configured,
          xConfigured: c.social.x.configured,
          youtubeConfigured: c.social.youtube.configured,
        }
      : { mockProviders: [] },
    applicant: {
      // Applicant identity is non-secret; we still avoid echoing
      // the email back into general boot logs.
      firstName: c.applicant.firstName,
      lastName: c.applicant.lastName,
      emailPresent: Boolean(c.applicant.email),
      phonePresent: Boolean(c.applicant.phone),
      locationPresent: Boolean(c.applicant.location),
      linkedinUrlPresent: Boolean(c.applicant.linkedinUrl),
      portfolioUrlPresent: Boolean(c.applicant.portfolioUrl),
      githubUrlPresent: Boolean(c.applicant.githubUrl),
    },
    captcha: c.captcha
      ? {
          live: c.captcha.live,
          provider: c.captcha.provider,
          apiKeyPresent: Boolean(c.captcha.apiKey),
          timeoutMs: c.captcha.timeoutMs,
          allowlistPairs: [...c.captcha.allowlist.entries()].map(
            ([action, types]) => ({
              action,
              types: [...types],
            }),
          ),
        }
      : { live: false, provider: "none", apiKeyPresent: false },
  };
}
