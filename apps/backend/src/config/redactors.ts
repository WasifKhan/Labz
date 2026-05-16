// Per-section config redactors. Mirror the structure of the loaders
// in `loaders.ts`. Every secret-bearing field is replaced by a
// presence boolean. Whenever you add a section to `AppConfig` /
// `loaders.ts`, mirror it here.

import type { AppConfig } from "../config.js";

export function redactDatabase(c: AppConfig["database"]): Record<string, unknown> {
  return {
    url: c.url ? "<redacted>" : null,
    sqlitePath: c.sqlitePath,
  };
}

export function redactLlm(c: AppConfig["llm"]): Record<string, unknown> {
  return {
    openaiConfigured: c.openaiConfigured,
    openaiModel: c.openaiModel,
    openaiMaxOutputTokens: c.openaiMaxOutputTokens,
    openaiTimeoutMs: c.openaiTimeoutMs,
    openaiTtsModel: c.openaiTtsModel,
    openaiTtsVoice: c.openaiTtsVoice,
    openaiTtsFormat: c.openaiTtsFormat,
    openaiTtsTimeoutMs: c.openaiTtsTimeoutMs,
    openaiTtsMaxInputChars: c.openaiTtsMaxInputChars,
  };
}

export function redactGoogle(c: AppConfig["google"]): Record<string, unknown> {
  return {
    configured: c.configured,
    redirectUri: c.redirectUri,
    tokenPath: c.tokenPath,
    successRedirectUrl: c.successRedirectUrl,
    failureRedirectUrl: c.failureRedirectUrl,
    bootstrapRefreshTokenPresent: Boolean(c.bootstrapRefreshToken),
    attachmentsLive: c.attachmentsLive,
  };
}

export function redactJobs(c: AppConfig["jobs"]): Record<string, unknown> {
  return {
    liveFetch: c.liveFetch,
    submissionsAuthorized: c.submissionsAuthorized,
    greenhouseBoardPresent: Boolean(c.greenhouseBoard),
    greenhouseBoardCount: c.greenhouseBoards.length,
    leverCompanyPresent: Boolean(c.leverCompany),
    leverCompanyCount: c.leverCompanies.length,
    ashbyOrgPresent: Boolean(c.ashbyOrg),
    ashbyOrgCount: c.ashbyOrgs.length,
    timeoutMs: c.timeoutMs,
  };
}

export function redactWeather(c: AppConfig["weather"]): Record<string, unknown> {
  return c
    ? {
        provider: c.provider,
        timeoutMs: c.timeoutMs,
        cacheTtlMs: c.cacheTtlMs,
        staleAfterMs: c.staleAfterMs,
      }
    : { provider: "open-meteo" };
}

export function redactBanking(c: AppConfig["banking"]): Record<string, unknown> {
  return {
    provider: c.provider,
    institutionName: c.institutionName,
    accountFilterCount: c.accountFilter?.length ?? 0,
    recentWindowDays: c.recentWindowDays,
    timeoutMs: c.timeoutMs,
    plaid: {
      configured: c.plaid.configured,
      environment: c.plaid.environment,
      clientIdPresent: Boolean(c.plaid.clientId),
      accessTokenPresent: Boolean(c.plaid.accessToken),
    },
  };
}

export function redactPhone(c: AppConfig["phone"]): Record<string, unknown> {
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

export function redactHealth(c: AppConfig["health"]): Record<string, unknown> {
  return c
    ? {
        provider: c.provider,
        timeoutMs: c.timeoutMs,
        appleHealthBridgePresent: Boolean(c.appleHealth.bridgeUrl),
        googleFitConfigured: c.googleFit.configured,
        fitbitConfigured: c.fitbit.configured,
        ouraConfigured: c.oura.configured,
      }
    : { provider: "none" };
}

export function redactSocial(c: AppConfig["social"]): Record<string, unknown> {
  return c
    ? {
        mockProviders: [...c.mockProviders],
        timeoutMs: c.timeoutMs,
        instagramConfigured: c.instagram.configured,
        xConfigured: c.x.configured,
        youtubeConfigured: c.youtube.configured,
      }
    : { mockProviders: [] };
}

export function redactApplicant(
  c: AppConfig["applicant"],
): Record<string, unknown> {
  return {
    // Applicant identity is non-secret; we still avoid echoing the
    // email back into general boot logs.
    firstName: c.firstName,
    lastName: c.lastName,
    emailPresent: Boolean(c.email),
    phonePresent: Boolean(c.phone),
    locationPresent: Boolean(c.location),
    linkedinUrlPresent: Boolean(c.linkedinUrl),
    portfolioUrlPresent: Boolean(c.portfolioUrl),
    githubUrlPresent: Boolean(c.githubUrl),
  };
}

export function redactMemory(
  c: AppConfig["memory"],
): Record<string, unknown> | null {
  if (!c) return null;
  return {
    conversationRetentionDays: c.conversationRetentionDays,
    maxPromptRecords: c.maxPromptRecords,
    maxPromptHistoryMessages: c.maxPromptHistoryMessages,
    extractionEnabled: c.extractionEnabled,
    driveTruthObjectivePresent: Boolean(c.driveTruthObjectiveFolderId),
    driveTruthSubjectivePresent: Boolean(c.driveTruthSubjectiveFolderId),
    driveDiaryPresent: Boolean(c.driveDiaryFolderId),
    embeddings: c.embeddings
      ? {
          enabled: c.embeddings.enabled,
          model: c.embeddings.model,
          dim: c.embeddings.dim,
          batchSize: c.embeddings.batchSize,
        }
      : null,
    scheduler: c.scheduler
      ? {
          driveSyncIntervalMinutes: c.scheduler.driveSyncIntervalMinutes,
          driveSyncAtBoot: c.scheduler.driveSyncAtBoot,
          rollupIntervalMinutes: c.scheduler.rollupIntervalMinutes,
          sessionSummaryIntervalMinutes: c.scheduler.sessionSummaryIntervalMinutes,
        }
      : null,
  };
}

export function redactCaptcha(c: AppConfig["captcha"]): Record<string, unknown> {
  return c
    ? {
        live: c.live,
        provider: c.provider,
        apiKeyPresent: Boolean(c.apiKey),
        timeoutMs: c.timeoutMs,
        allowlistPairs: [...c.allowlist.entries()].map(([action, types]) => ({
          action,
          types: [...types],
        })),
      }
    : { live: false, provider: "none", apiKeyPresent: false };
}

export function redactAuth(c: AppConfig["auth"]): Record<string, unknown> {
  return c
    ? {
        configured: c.configured,
        loginClientIdPresent: Boolean(c.loginClientId),
        loginClientSecretPresent: Boolean(c.loginClientSecret),
        loginCallbackUrl: c.loginCallbackUrl,
        loginPageUrl: c.loginPageUrl,
        postLoginRedirect: c.postLoginRedirect,
        postLoginFailureRedirect: c.postLoginFailureRedirect,
        allowedEmailPresent: Boolean(c.allowedEmail),
        sessionSecretPresent: Boolean(c.sessionSecret),
        cookieName: c.cookieName,
        cookieDomain: c.cookieDomain,
        cookieSecure: c.cookieSecure,
        cookieSameSite: c.cookieSameSite,
        sessionTtlSeconds: c.sessionTtlSeconds,
        appOrigin: c.appOrigin,
        allowedOriginCount: c.allowedOrigins.length,
        devBypass: c.devBypass,
      }
    : { configured: false };
}
