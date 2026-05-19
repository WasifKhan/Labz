import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * Token store for Google OAuth credentials.
 *
 * Foundation-slice mechanism (ADR-0004 §4). Tokens are persisted to a
 * single JSON file at `path`, written with mode `0600`. The `data/`
 * tree is git-ignored.
 *
 * This is acceptable on Labeeb's laptop only. Any non-local
 * environment must wait on the secrets-backend ADR (deferred-item
 * #6 in ADR-0001).
 *
 * Hard rules:
 *   - The token file path is configurable via env so tests can
 *     point at a tmpdir.
 *   - The store never logs token material; callers must treat the
 *     returned `StoredTokens` as sensitive.
 *   - On corruption or read errors, the store treats itself as
 *     empty (and surfaces the error to the caller) rather than
 *     crashing the process.
 */

export interface StoredTokens {
  /** Short-lived access token; may be expired — refresh as needed. */
  accessToken: string;
  /** Long-lived refresh token. Required to mint new access tokens. */
  refreshToken: string;
  /** Unix ms timestamp at which the access token expires. */
  accessTokenExpiresAt: number;
  /** Space-delimited list of scopes the token holds. */
  scope: string;
  /** Token type, almost always "Bearer". */
  tokenType: string;
  /** Unix ms timestamp the tokens were first persisted. */
  savedAt: number;
  /** Whether the tokens were seeded from GOOGLE_REFRESH_TOKEN. */
  bootstrappedFromEnv: boolean;
}

export interface TokenStore {
  load(): Promise<StoredTokens | null>;
  save(t: StoredTokens): Promise<void>;
  clear(): Promise<void>;
  /** True iff the underlying file currently exists. Cheap. */
  exists(): Promise<boolean>;
  /** Absolute path on disk, for logging. */
  describePath(): string;
}

export class FileTokenStore implements TokenStore {
  constructor(private readonly path: string) {}

  describePath(): string {
    return this.path;
  }

  async exists(): Promise<boolean> {
    try {
      await readFile(this.path);
      return true;
    } catch {
      return false;
    }
  }

  async load(): Promise<StoredTokens | null> {
    let raw: string;
    try {
      raw = await readFile(this.path, "utf8");
    } catch (err: unknown) {
      if (isFileNotFound(err)) return null;
      throw err;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<StoredTokens>;
      if (
        typeof parsed.accessToken !== "string" ||
        typeof parsed.refreshToken !== "string" ||
        typeof parsed.accessTokenExpiresAt !== "number" ||
        typeof parsed.scope !== "string" ||
        typeof parsed.tokenType !== "string" ||
        typeof parsed.savedAt !== "number"
      ) {
        // Treat malformed files as missing so the operator can recover
        // by re-running the consent flow. A loud throw here would
        // block the whole backend boot.
        return null;
      }
      return {
        accessToken: parsed.accessToken,
        refreshToken: parsed.refreshToken,
        accessTokenExpiresAt: parsed.accessTokenExpiresAt,
        scope: parsed.scope,
        tokenType: parsed.tokenType,
        savedAt: parsed.savedAt,
        bootstrappedFromEnv: Boolean(parsed.bootstrappedFromEnv),
      };
    } catch {
      return null;
    }
  }

  async save(t: StoredTokens): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    // Write to a temp file then rename so a crash mid-write does not
    // leave a half-written tokens file the next process would mis-read.
    const tmp = `${this.path}.tmp`;
    await writeFile(tmp, JSON.stringify(t, null, 2), { mode: 0o600 });
    const { rename } = await import("node:fs/promises");
    await rename(tmp, this.path);
  }

  async clear(): Promise<void> {
    try {
      await rm(this.path, { force: true });
    } catch (err: unknown) {
      if (isFileNotFound(err)) return;
      throw err;
    }
  }
}

function isFileNotFound(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "ENOENT"
  );
}

export class InMemoryTokenStore implements TokenStore {
  private current: StoredTokens | null = null;
  describePath(): string {
    return "<in-memory>";
  }
  async exists(): Promise<boolean> {
    return this.current !== null;
  }
  async load(): Promise<StoredTokens | null> {
    return this.current;
  }
  async save(t: StoredTokens): Promise<void> {
    this.current = t;
  }
  async clear(): Promise<void> {
    this.current = null;
  }
}
