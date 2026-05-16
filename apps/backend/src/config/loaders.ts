// Per-section config loaders. Each one is the IIFE body that used to
// live inline inside `loadConfig` in `apps/backend/src/config.ts`,
// promoted to a named function so changes to one section don't
// collide with the others in diff review.
//
// Discipline:
//   - Every loader fails closed via the helpers in `_env.ts`.
//   - Every value here is non-secret OR explicitly marked as one in
//     the matching field comment on `AppConfig` in `../config.ts`.
//   - Adding a new section: add the field to `AppConfig`, add the
//     loader here, call it from `loadConfig`, mirror it in
//     `redactors.ts`.

import { resolve } from "node:path";

import type { AppConfig } from "../config.js";

import {
  clampInt,
  mergeSlugs,
  readNumber,
  readOptional,
  readString,
} from "./_env.js";

export function loadGoogle(): AppConfig["google"] {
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
    attachmentsLive:
      (readOptional("WAZ_GMAIL_ATTACHMENTS_LIVE") ?? "").toLowerCase() === "true",
  };
}

export function loadJobs(): AppConfig["jobs"] {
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
}

export function loadWeather(): AppConfig["weather"] {
  const rawProvider = (readOptional("WAZ_WEATHER_PROVIDER") ?? "open-meteo").toLowerCase();
  const provider: AppConfig["weather"]["provider"] =
    rawProvider === "none" ? "none" : "open-meteo";
  return {
    provider,
    timeoutMs: clampInt(readNumber("WAZ_WEATHER_TIMEOUT_MS", 4_000), 500, 30_000),
    cacheTtlMs: clampInt(
      readNumber("WAZ_WEATHER_CACHE_TTL_MS", 5 * 60_000),
      30_000,
      60 * 60_000,
    ),
    staleAfterMs: clampInt(
      readNumber("WAZ_WEATHER_STALE_AFTER_MS", 30 * 60_000),
      60_000,
      6 * 60 * 60_000,
    ),
  };
}

export function loadBanking(): AppConfig["banking"] {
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
}

export function loadPhone(): AppConfig["phone"] {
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
}

export function loadHealth(): AppConfig["health"] {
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
}

export function loadSocial(): AppConfig["social"] {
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
}

export function loadMemory(): AppConfig["memory"] {
  const extractionRaw = (readOptional("WAZ_MEMORY_EXTRACTION") ?? "true").toLowerCase();
  return {
    conversationRetentionDays: clampInt(
      readNumber("WAZ_MEMORY_CONVERSATION_RETENTION_DAYS", 365),
      7,
      3650,
    ),
    maxPromptRecords: clampInt(readNumber("WAZ_MEMORY_MAX_PROMPT_RECORDS", 12), 0, 64),
    maxPromptHistoryMessages: clampInt(
      readNumber("WAZ_MEMORY_MAX_PROMPT_HISTORY", 8),
      0,
      64,
    ),
    maxRecordChars: clampInt(readNumber("WAZ_MEMORY_MAX_RECORD_CHARS", 480), 80, 4_000),
    defaultExtractionSalience: clampInt(
      readNumber("WAZ_MEMORY_DEFAULT_SALIENCE", 60),
      0,
      100,
    ),
    maxSessionSummaryChars: clampInt(
      readNumber("WAZ_MEMORY_MAX_SESSION_SUMMARY_CHARS", 1_200),
      200,
      8_000,
    ),
    extractionEnabled: extractionRaw !== "false" && extractionRaw !== "off",
    driveTruthObjectiveFolderId: readOptional("WAZ_DRIVE_TRUTH_OBJECTIVE_FOLDER_ID"),
    driveTruthSubjectiveFolderId: readOptional("WAZ_DRIVE_TRUTH_SUBJECTIVE_FOLDER_ID"),
    driveDiaryFolderId: readOptional("WAZ_DRIVE_DIARY_FOLDER_ID"),
    driveFileByteCap: clampInt(readNumber("WAZ_DRIVE_FILE_BYTE_CAP", 64_000), 1_024, 1_000_000),
    driveMaxFilesPerFolder: clampInt(
      readNumber("WAZ_DRIVE_MAX_FILES_PER_FOLDER", 50),
      1,
      200,
    ),
    embeddings: (() => {
      const enabledRaw = (readOptional("WAZ_MEMORY_EMBEDDINGS") ?? "true").toLowerCase();
      return {
        enabled: enabledRaw !== "false" && enabledRaw !== "off",
        model: readString("OPENAI_EMBEDDING_MODEL", "text-embedding-3-small"),
        dim: clampInt(readNumber("OPENAI_EMBEDDING_DIM", 1536), 8, 8_192),
        batchSize: clampInt(readNumber("WAZ_MEMORY_EMBED_BATCH_SIZE", 16), 1, 128),
        timeoutMs: clampInt(readNumber("OPENAI_EMBEDDING_TIMEOUT_MS", 15_000), 1_000, 120_000),
        cosineWeight: clampInt(
          readNumber("WAZ_MEMORY_RETRIEVE_COSINE_WEIGHT", 50),
          0,
          200,
        ),
      };
    })(),
    scheduler: {
      driveSyncIntervalMinutes: clampInt(
        readNumber("WAZ_MEMORY_DRIVE_SYNC_INTERVAL_MINUTES", 0),
        0,
        10_080,
      ),
      driveSyncAtBoot:
        (readOptional("WAZ_MEMORY_DRIVE_SYNC_AT_BOOT") ?? "false").toLowerCase() === "true",
      rollupIntervalMinutes: clampInt(
        readNumber("WAZ_MEMORY_ROLLUP_INTERVAL_MINUTES", 0),
        0,
        10_080,
      ),
      sessionSummaryIntervalMinutes: clampInt(
        readNumber("WAZ_MEMORY_SUMMARY_INTERVAL_MINUTES", 0),
        0,
        10_080,
      ),
      startupDelayMs: clampInt(
        readNumber("WAZ_MEMORY_SCHEDULER_STARTUP_DELAY_MS", 5_000),
        0,
        600_000,
      ),
    },
    rollup: {
      windowDays: clampInt(readNumber("WAZ_MEMORY_ROLLUP_WINDOW_DAYS", 14), 1, 365),
      minDistinctSessions: clampInt(
        readNumber("WAZ_MEMORY_ROLLUP_MIN_SESSIONS", 3),
        2,
        50,
      ),
      maxMessagesScanned: clampInt(
        readNumber("WAZ_MEMORY_ROLLUP_MAX_MESSAGES", 500),
        10,
        10_000,
      ),
      promotedSalience: clampInt(readNumber("WAZ_MEMORY_ROLLUP_SALIENCE", 55), 0, 100),
      maxPromotedSalience: clampInt(
        readNumber("WAZ_MEMORY_ROLLUP_MAX_SALIENCE", 80),
        0,
        100,
      ),
    },
    summary: {
      refreshEveryMessages: clampInt(
        readNumber("WAZ_MEMORY_SUMMARY_REFRESH_EVERY", 4),
        1,
        100,
      ),
      maxMessagesScanned: clampInt(
        readNumber("WAZ_MEMORY_SUMMARY_MAX_MESSAGES", 24),
        2,
        200,
      ),
    },
  };
}

export function loadCaptcha(): AppConfig["captcha"] {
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
}

export function loadAuth(nodeEnv: AppConfig["nodeEnv"]): AppConfig["auth"] {
  const isProd = nodeEnv === "production";
  const loginClientId =
    readOptional("AUTH_GOOGLE_CLIENT_ID") ?? readOptional("WAZ_AUTH_GOOGLE_CLIENT_ID");
  const loginClientSecret =
    readOptional("AUTH_GOOGLE_CLIENT_SECRET") ?? readOptional("WAZ_AUTH_GOOGLE_CLIENT_SECRET");
  const sessionSecret = readOptional("AUTH_SESSION_SECRET") ?? readOptional("WAZ_SESSION_SECRET");
  const allowedEmailRaw = readOptional("WAZ_ALLOWED_EMAIL");
  const allowedEmail = allowedEmailRaw ? allowedEmailRaw.trim().toLowerCase() : null;
  const appOrigin = readOptional("WAZ_APP_ORIGIN");
  const allowedOriginsCsv = readOptional("WAZ_ALLOWED_ORIGINS") ?? "";
  const allowedOrigins: string[] = [];
  const seenOrigin = new Set<string>();
  const pushOrigin = (raw: string) => {
    const v = raw.trim().replace(/\/$/, "");
    if (!v || seenOrigin.has(v)) return;
    seenOrigin.add(v);
    allowedOrigins.push(v);
  };
  if (appOrigin) pushOrigin(appOrigin);
  for (const raw of allowedOriginsCsv.split(",")) pushOrigin(raw);

  const loginCallbackUrl = readString(
    "AUTH_LOGIN_CALLBACK_URL",
    appOrigin
      ? `${appOrigin.replace(/\/$/, "")}/api/auth/google/callback`
      : "http://localhost:4000/api/auth/google/callback",
  );
  const loginPageUrl = readString(
    "AUTH_LOGIN_PAGE_URL",
    appOrigin ? `${appOrigin.replace(/\/$/, "")}/login` : "http://localhost:5173/login",
  );
  const postLoginRedirect = readString(
    "AUTH_POST_LOGIN_REDIRECT",
    appOrigin ? `${appOrigin.replace(/\/$/, "")}/` : "http://localhost:5173/",
  );
  const postLoginFailureRedirect = readString(
    "AUTH_POST_LOGIN_FAILURE_REDIRECT",
    appOrigin
      ? `${appOrigin.replace(/\/$/, "")}/access-denied`
      : "http://localhost:5173/access-denied",
  );

  const cookieDomain = readOptional("AUTH_COOKIE_DOMAIN");
  const cookieSecureRaw = readOptional("AUTH_COOKIE_SECURE");
  const cookieSecure = cookieSecureRaw
    ? cookieSecureRaw.toLowerCase() === "true"
    : isProd;
  const sameSiteRaw = (readOptional("AUTH_COOKIE_SAMESITE") ?? "lax").toLowerCase();
  const cookieSameSite: AppConfig["auth"]["cookieSameSite"] =
    sameSiteRaw === "strict" || sameSiteRaw === "none" ? sameSiteRaw : "lax";

  const sessionTtlSeconds = clampInt(
    readNumber("AUTH_SESSION_TTL_SECONDS", 7 * 24 * 60 * 60),
    5 * 60,
    30 * 24 * 60 * 60,
  );

  const devBypassRaw = (readOptional("WAZ_ENABLE_DEV_AUTH_BYPASS") ?? "").toLowerCase();
  const devBypass = devBypassRaw === "true";

  const sessionSecretOk = Boolean(sessionSecret && sessionSecret.length >= 32);
  const configured = Boolean(
    loginClientId && loginClientSecret && sessionSecretOk && allowedEmail,
  );

  return {
    configured,
    loginClientId,
    loginClientSecret,
    loginCallbackUrl,
    postLoginRedirect,
    postLoginFailureRedirect,
    loginPageUrl,
    allowedEmail,
    sessionSecret,
    cookieName: readString("AUTH_COOKIE_NAME", "waz_session"),
    cookieDomain,
    cookieSecure,
    cookieSameSite,
    sessionTtlSeconds,
    appOrigin,
    allowedOrigins,
    devBypass,
  };
}

export function loadApplicant(): AppConfig["applicant"] {
  return {
    firstName: readString("WAZ_APPLICANT_FIRST_NAME", "Wasif"),
    lastName: readString("WAZ_APPLICANT_LAST_NAME", "Khan"),
    email: readString("WAZ_APPLICANT_EMAIL", "wasif.k1112@gmail.com"),
    phone: readOptional("WAZ_APPLICANT_PHONE"),
    location: readOptional("WAZ_APPLICANT_LOCATION"),
    linkedinUrl: readOptional("WAZ_APPLICANT_LINKEDIN_URL"),
    portfolioUrl: readOptional("WAZ_APPLICANT_PORTFOLIO_URL"),
    githubUrl: readOptional("WAZ_APPLICANT_GITHUB_URL"),
    resumeNameHint: readString("WAZ_APPLICANT_RESUME_HINT", "resume"),
  };
}

export function loadLlm(): AppConfig["llm"] {
  // Provider selection mirrors Aiza: explicit WAZ_TTS_PROVIDER wins;
  // otherwise auto-detect — prefer ElevenLabs when its key is set
  // (the operator opted in by configuring it), fall back to OpenAI.
  const ttsProviderRaw = (readOptional("WAZ_TTS_PROVIDER") ?? "").trim().toLowerCase();
  const elevenLabsKey = readOptional("ELEVENLABS_API_KEY");
  let ttsProvider: AppConfig["llm"]["ttsProvider"];
  if (ttsProviderRaw === "elevenlabs") {
    ttsProvider = "elevenlabs";
  } else if (ttsProviderRaw === "openai") {
    ttsProvider = "openai";
  } else {
    ttsProvider = elevenLabsKey ? "elevenlabs" : "openai";
  }
  return {
    openaiConfigured: Boolean(readOptional("OPENAI_API_KEY")),
    openaiApiKey: readOptional("OPENAI_API_KEY"),
    openaiModel: readString("OPENAI_MODEL", "gpt-4o-mini"),
    openaiMaxOutputTokens: readNumber("OPENAI_MAX_OUTPUT_TOKENS", 512),
    openaiTimeoutMs: readNumber("OPENAI_TIMEOUT_MS", 30_000),
    openaiTtsModel: readString("OPENAI_TTS_MODEL", "gpt-4o-mini-tts"),
    // Default to "ballad" — warmer, storyteller-style masculine read
    // that reads laid-back rather than "clear assistant" (the
    // perception that came with "ash"). Override via OPENAI_TTS_VOICE
    // if a future preset wants "verse" / "echo" / etc.
    openaiTtsVoice: readString("OPENAI_TTS_VOICE", "ballad"),
    openaiTtsFormat: (() => {
      const raw = readString("OPENAI_TTS_FORMAT", "mp3").trim().toLowerCase();
      const allowed = ["mp3", "wav", "opus", "aac", "flac", "pcm"] as const;
      return (allowed as readonly string[]).includes(raw)
        ? (raw as (typeof allowed)[number])
        : "mp3";
    })(),
    openaiTtsTimeoutMs: readNumber("OPENAI_TTS_TIMEOUT_MS", 30_000),
    openaiTtsMaxInputChars: readNumber("OPENAI_TTS_MAX_INPUT_CHARS", 1_000),
    ttsProvider,
    elevenLabsApiKey: readOptional("ELEVENLABS_API_KEY"),
    elevenLabsModel: readString("ELEVENLABS_TTS_MODEL", "eleven_multilingual_v2"),
    // "Brian" — public-catalog smooth/casual male, closest match to
    // Waz's laid-back young-adult NA register.
    elevenLabsVoiceId: readString("ELEVENLABS_VOICE_ID", "nPczCjzI2devNBz1zQrb"),
    elevenLabsTimeoutMs: readNumber("ELEVENLABS_TIMEOUT_MS", 30_000),
    elevenLabsStability: clamp01(
      readFloatOrDefault("ELEVENLABS_STABILITY", 0.4),
    ),
    elevenLabsSimilarityBoost: clamp01(
      readFloatOrDefault("ELEVENLABS_SIMILARITY_BOOST", 0.75),
    ),
    elevenLabsStyle: clamp01(readFloatOrDefault("ELEVENLABS_STYLE", 0.6)),
    elevenLabsSpeakerBoost:
      (readOptional("ELEVENLABS_SPEAKER_BOOST") ?? "true").toLowerCase() !== "false",
  };
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

function readFloatOrDefault(name: string, fallback: number): number {
  const raw = readOptional(name);
  if (!raw) return fallback;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? n : fallback;
}

export function loadDatabase(): AppConfig["database"] {
  return {
    url: readOptional("DATABASE_URL"),
    sqlitePath: resolve(
      process.cwd(),
      readString("WAZ_SQLITE_PATH", "data/waz.sqlite"),
    ),
  };
}
