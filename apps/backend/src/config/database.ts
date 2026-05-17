import { resolve } from "node:path";

import type { AppConfig } from "../config.js";

import { readOptional, readString } from "./_env.js";

export type DatabaseConfig = AppConfig["database"];

export function loadDatabase(): DatabaseConfig {
  return {
    url: readOptional("DATABASE_URL"),
    sqlitePath: resolve(
      process.cwd(),
      readString("WAZ_SQLITE_PATH", "data/waz.sqlite"),
    ),
  };
}

export function redactDatabase(c: DatabaseConfig): Record<string, unknown> {
  return {
    url: c.url ? "<redacted>" : null,
    sqlitePath: c.sqlitePath,
  };
}
