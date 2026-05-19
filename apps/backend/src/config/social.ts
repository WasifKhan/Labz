import type { AppConfig } from "../config.js";

import { readNumber, readOptional } from "./_env.js";

export type SocialConfig = AppConfig["social"];

export function loadSocial(): SocialConfig {
  const mockCsv = readOptional("LABZ_SOCIAL_MOCK_PROVIDERS") ?? "";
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
    timeoutMs: readNumber("LABZ_SOCIAL_TIMEOUT_MS", 10_000),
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

export function redactSocial(c: SocialConfig): Record<string, unknown> {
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
