import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Google OAuth token mock for tests.
 *
 * Seeds a `tokens.json` file in the shape the GoogleOAuthService
 * reads on boot. Tests that need a "connected" Google state can call
 * `seedConnectedTokens()` and point `config.google.tokenPath` at the
 * returned path.
 *
 * INVENTED data only — `fake-access-token` / `fake-refresh-token` are
 * non-real strings that will fail any real Google call. Live Google
 * tokens never enter the test tree.
 */

/** Default Google API scope set for ADR-0009 §1. */
const DEFAULT_SCOPE_SET =
  "openid email profile " +
  "https://www.googleapis.com/auth/gmail.modify " +
  "https://www.googleapis.com/auth/gmail.send " +
  "https://www.googleapis.com/auth/calendar " +
  "https://www.googleapis.com/auth/drive " +
  "https://www.googleapis.com/auth/documents " +
  "https://www.googleapis.com/auth/contacts";

export interface SeededTokens {
  /** Directory holding the tokens file (caller should `rmSync` in teardown). */
  dir: string;
  /** Absolute path to the tokens.json file. */
  tokenPath: string;
  /** Wraps `rmSync(dir, { recursive: true, force: true })`. */
  cleanup: () => void;
}

export interface SeedTokensOptions {
  /** Override the OAuth scope string. Defaults to ADR-0009 §1. */
  scope?: string;
  /** Override the access token string. Defaults to `"fake-access-token"`. */
  accessToken?: string;
  /** Override the refresh token string. Defaults to `"fake-refresh-token"`. */
  refreshToken?: string;
  /**
   * Set the `accessTokenExpiresAt` field, in ms since epoch. Defaults
   * to 1 hour in the future so the OAuth service does not attempt a
   * refresh during the test.
   */
  accessTokenExpiresAt?: number;
  /** Mark the token as bootstrapped from env. Defaults to `false`. */
  bootstrappedFromEnv?: boolean;
}

/**
 * Write a fully-formed `tokens.json` to a fresh temp directory and
 * return the path. Caller invokes `cleanup()` in `after(...)`.
 */
export function seedConnectedTokens(
  options: SeedTokensOptions = {},
): SeededTokens {
  const dir = mkdtempSync(join(tmpdir(), "labz-test-google-"));
  const tokenPath = join(dir, "tokens.json");
  const payload = {
    accessToken: options.accessToken ?? "fake-access-token",
    refreshToken: options.refreshToken ?? "fake-refresh-token",
    accessTokenExpiresAt:
      options.accessTokenExpiresAt ?? Date.now() + 60 * 60 * 1000,
    scope: options.scope ?? DEFAULT_SCOPE_SET,
    tokenType: "Bearer",
    savedAt: Date.now(),
    bootstrappedFromEnv: options.bootstrappedFromEnv ?? false,
  };
  writeFileSync(tokenPath, JSON.stringify(payload), { mode: 0o600 });
  return {
    dir,
    tokenPath,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Allocate a fresh, empty token directory without seeding a token
 * file. Useful when the test wants the OAuth service to start in the
 * `disconnected` state but still needs a writable `tokenPath`.
 */
export function freshTokenDir(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "labz-test-google-empty-"));
  return {
    dir,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
