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
    /** Public Greenhouse board slug used in live mode. */
    greenhouseBoard: string | null;
    /** Public Lever company slug used in live mode. */
    leverCompany: string | null;
    /** Public Ashby org slug used in live mode. */
    ashbyOrg: string | null;
    /** Per-request timeout in ms when live-fetching a provider. */
    timeoutMs: number;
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
    jobs: {
      liveFetch: (readOptional("JOB_BOARDS_LIVE") ?? "").toLowerCase() === "true",
      submissionsAuthorized: false,
      greenhouseBoard: readOptional("JOB_BOARDS_GREENHOUSE_BOARD"),
      leverCompany: readOptional("JOB_BOARDS_LEVER_COMPANY"),
      ashbyOrg: readOptional("JOB_BOARDS_ASHBY_ORG"),
      timeoutMs: readNumber("JOB_BOARDS_TIMEOUT_MS", 5_000),
    },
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
    applicant: {
      firstName: readString("WAZ_APPLICANT_FIRST_NAME", "Wasif"),
      lastName: readString("WAZ_APPLICANT_LAST_NAME", "K"),
      email: readString("WAZ_APPLICANT_EMAIL", "wasif.k1112@gmail.com"),
      phone: readOptional("WAZ_APPLICANT_PHONE"),
      location: readOptional("WAZ_APPLICANT_LOCATION"),
      linkedinUrl: readOptional("WAZ_APPLICANT_LINKEDIN_URL"),
      portfolioUrl: readOptional("WAZ_APPLICANT_PORTFOLIO_URL"),
      githubUrl: readOptional("WAZ_APPLICANT_GITHUB_URL"),
      resumeNameHint: readString("WAZ_APPLICANT_RESUME_HINT", "resume"),
    },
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
      leverCompanyPresent: Boolean(c.jobs.leverCompany),
      ashbyOrgPresent: Boolean(c.jobs.ashbyOrg),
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
  };
}
