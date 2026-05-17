import type { AppConfig } from "../../src/config.js";

/**
 * Shared `AppConfig` factory for tests.
 *
 * Most test files reinvented this factory (~22 copies as of slot 1 of
 * the test-infra dedup sweep). The copies drift from each other — some
 * cast with `as AppConfig` to skirt missing fields like `weather`,
 * `phone`, `health`, `social`, `memory`, `captcha`, `auth`. This
 * helper produces a fully-typed, complete `AppConfig` so callers can
 * pass `overrides` for only the section they care about.
 *
 * Conventions baked in:
 *   - `nodeEnv: "test"` — the auth gate falls open and the
 *     production-only invariants are skipped.
 *   - `sqlitePath: ":memory:"` — ephemeral DB per process.
 *   - Every external integration is disabled (`provider: "none"` /
 *     `configured: false`). Tests that need a live-looking google
 *     connection should pass `{ google: { ... } }` overrides AND
 *     seed a token file via `seedConnectedTokens()` from
 *     `google-auth-mock.ts`.
 *
 * Intentionally tight: there is no "kitchen sink" builder. If a test
 * needs a specific section configured, it spreads its own override
 * into the second argument. Anything else stays at the safe default.
 */
export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const base: AppConfig = {
    nodeEnv: "test",
    host: "127.0.0.1",
    port: 0,
    corsOrigins: ["http://localhost:5173"],
    database: { url: null, sqlitePath: ":memory:" },
    llm: {
      openaiConfigured: false,
      openaiApiKey: null,
      openaiModel: "gpt-4o-mini",
      openaiMaxOutputTokens: 64,
      openaiTimeoutMs: 5_000,
      openaiTtsModel: "gpt-4o-mini-tts",
      openaiTtsVoice: "ash",
      openaiTtsFormat: "mp3",
      openaiTtsTimeoutMs: 5_000,
      openaiTtsMaxInputChars: 1_000,
      ttsProvider: "openai",
      elevenLabsApiKey: null,
      elevenLabsModel: "eleven_multilingual_v2",
      elevenLabsVoiceId: "nPczCjzI2devNBz1zQrb",
      elevenLabsTimeoutMs: 5_000,
      elevenLabsStability: 0.4,
      elevenLabsSimilarityBoost: 0.8,
      elevenLabsStyle: 0.3,
      elevenLabsSpeakerBoost: true,
    },
    google: {
      configured: false,
      clientId: null,
      clientSecret: null,
      redirectUri: "http://localhost:4000/api/google/auth/callback",
      bootstrapRefreshToken: null,
      tokenPath: "/tmp/waz-test-google-tokens.json",
      successRedirectUrl: "http://localhost:5173/?google=connected",
      failureRedirectUrl: "http://localhost:5173/?google=error",
      attachmentsLive: false,
    },
    audit: { bufferSize: 500 },
    approvals: { defaultTtlSeconds: 60 },
    jobs: {
      liveFetch: false,
      submissionsAuthorized: false,
      greenhouseBoard: null,
      leverCompany: null,
      ashbyOrg: null,
      greenhouseBoards: [],
      leverCompanies: [],
      ashbyOrgs: [],
      timeoutMs: 5_000,
      browserApplyEnabled: false,
    },
    weather: {
      provider: "none",
      timeoutMs: 5_000,
      cacheTtlMs: 60_000,
      staleAfterMs: 5 * 60_000,
    },
    banking: {
      provider: "none",
      institutionName: "CIBC",
      accountFilter: null,
      recentWindowDays: 14,
      timeoutMs: 10_000,
      plaid: {
        configured: false,
        clientId: null,
        clientSecret: null,
        environment: "sandbox",
        accessToken: null,
      },
    },
    phone: {
      provider: "none",
      ownerPhoneNumber: null,
      timeoutMs: 5_000,
      twilio: {
        configured: false,
        accountSid: null,
        authToken: null,
        fromNumber: null,
      },
      mobileBridge: { bridgeUrl: null, bridgeToken: null },
    },
    health: {
      provider: "none",
      timeoutMs: 5_000,
      appleHealth: { bridgeUrl: null },
      googleFit: { configured: false, clientId: null, clientSecret: null },
      fitbit: { configured: false, clientId: null, clientSecret: null },
      oura: { configured: false, clientId: null, clientSecret: null },
    },
    social: {
      mockProviders: new Set(),
      timeoutMs: 5_000,
      instagram: {
        configured: false,
        clientId: null,
        clientSecret: null,
        accessToken: null,
      },
      x: {
        configured: false,
        clientId: null,
        clientSecret: null,
        accessToken: null,
      },
      youtube: {
        configured: false,
        clientId: null,
        clientSecret: null,
        accessToken: null,
      },
    },
    applicant: {
      firstName: "Sample",
      lastName: "Applicant",
      email: "sample.applicant@example.invalid",
      phone: null,
      location: null,
      linkedinUrl: null,
      portfolioUrl: null,
      githubUrl: null,
      resumeNameHint: "resume",
    },
    memory: {
      conversationRetentionDays: 365,
      maxPromptRecords: 12,
      maxPromptHistoryMessages: 12,
      maxRecordChars: 4_000,
      defaultExtractionSalience: 40,
      maxSessionSummaryChars: 1_200,
      extractionEnabled: false,
      driveTruthObjectiveFolderId: null,
      driveTruthSubjectiveFolderId: null,
      driveDiaryFolderId: null,
      driveFileByteCap: 200_000,
      driveMaxFilesPerFolder: 50,
      embeddings: {
        enabled: false,
        model: "text-embedding-3-small",
        dim: 1536,
        batchSize: 32,
        timeoutMs: 10_000,
        cosineWeight: 0.5,
      },
      scheduler: {
        driveSyncIntervalMinutes: 0,
        driveSyncAtBoot: false,
        rollupIntervalMinutes: 0,
        sessionSummaryIntervalMinutes: 0,
        startupDelayMs: 0,
      },
      rollup: {
        windowDays: 14,
        minDistinctSessions: 3,
        maxMessagesScanned: 500,
        promotedSalience: 55,
        maxPromotedSalience: 80,
      },
      summary: {
        refreshEveryMessages: 5,
        maxMessagesScanned: 50,
      },
    },
    captcha: {
      live: false,
      provider: "none",
      apiKey: null,
      timeoutMs: 30_000,
      allowlist: new Map(),
    },
    auth: {
      configured: false,
      loginClientId: null,
      loginClientSecret: null,
      loginCallbackUrl: "http://localhost:4000/api/auth/google/callback",
      postLoginRedirect: "http://localhost:5173/",
      postLoginFailureRedirect: "http://localhost:5173/login?err=auth",
      loginPageUrl: "http://localhost:5173/login",
      allowedEmail: null,
      sessionSecret: null,
      cookieName: "waz_session",
      cookieDomain: null,
      cookieSecure: false,
      cookieSameSite: "lax",
      sessionTtlSeconds: 7 * 24 * 60 * 60,
      appOrigin: null,
      allowedOrigins: [],
      devBypass: false,
    },
  };
  return { ...base, ...overrides };
}
