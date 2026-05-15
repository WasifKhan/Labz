import type {
  PreferenceSource,
  UserPreference,
} from "@waz/contracts";

import type { DatabaseHandle } from "../db/index.js";
import { ServiceUnavailableError, ValidationError } from "../errors.js";

import type { AuditAppendInput, AuditLog } from "./audit.js";
import { authorize } from "./permissions.js";

/**
 * Durable user-preferences service (ADR-0015).
 *
 * The foundation slice of the durable-memory layer
 * (docs/memory/memory-architecture.md). A flat key/JSON-value store
 * the rest of the backend can call to read or write stable, slow-
 * changing facts about Wasif's standing preferences.
 *
 * Discipline:
 *   - Every call routes through `authorize()` — `preferences.read`,
 *     `.write`, `.delete`. Unknown action classes throw.
 *   - Every call appends an audit entry. The audit entry records the
 *     key, source, note length, value-type metadata, and outcome —
 *     but NOT the value itself (root CLAUDE.md §4 data minimization;
 *     a preference value may be Personal-class).
 *   - `key` must match a conservative ASCII shape so the inspection
 *     surface stays predictable.
 *   - `value` is JSON-encodable; storage round-trips through
 *     JSON.stringify / JSON.parse and rejects undefined / NaN /
 *     Infinity / cycles.
 *
 * Out of scope here (each gets its own ADR):
 *   - Source attribution beyond the `source` enum.
 *   - Retention policies / sensitive-layer isolation.
 *   - Per-key value-shape validation (the caller is trusted; ADR-0015
 *     §3 lists reserved-key shapes as convention, not enforcement).
 *   - Inspection / revocation UI.
 */

const KEY_PATTERN = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/;
const MAX_KEY_LENGTH = 120;
const MAX_VALUE_BYTES = 8_192;
const MAX_NOTE_LENGTH = 280;

const ACTOR = "backend.services.preferences";

export interface PreferencesService {
  list(): UserPreference[];
  get(key: string): UserPreference | null;
  set(input: SetPreferenceInput): { preference: UserPreference; auditId: string };
  delete(key: string): { key: string; deleted: boolean; auditId: string };
}

export interface SetPreferenceInput {
  key: string;
  value: unknown;
  source?: PreferenceSource;
  note?: string;
}

interface DbRow {
  key: string;
  value_json: string;
  source: string;
  note: string;
  updated_at: string;
}

export class SqlitePreferencesService implements PreferencesService {
  constructor(
    private readonly db: DatabaseHandle,
    private readonly audit: AuditLog,
  ) {}

  list(): UserPreference[] {
    this.allow("preferences.read");
    const rows = this.db
      .prepare<[], DbRow>(
        "SELECT key, value_json, source, note, updated_at FROM user_preferences ORDER BY key ASC",
      )
      .all();
    this.appendAudit({
      actor: ACTOR,
      actionClass: "preferences.read",
      riskClass: "low",
      reversibility: "reversible",
      target: "preferences:*",
      outcome: "success",
      detail: { count: rows.length, op: "list" },
    });
    return rows.map(rowToPreference);
  }

  get(key: string): UserPreference | null {
    this.allow("preferences.read");
    const normalized = validateKey(key);
    const row = this.db
      .prepare<[string], DbRow>(
        "SELECT key, value_json, source, note, updated_at FROM user_preferences WHERE key = ?",
      )
      .get(normalized);
    this.appendAudit({
      actor: ACTOR,
      actionClass: "preferences.read",
      riskClass: "low",
      reversibility: "reversible",
      target: `preferences:${normalized}`,
      outcome: "success",
      detail: { op: "get", found: Boolean(row) },
    });
    return row ? rowToPreference(row) : null;
  }

  set(input: SetPreferenceInput): {
    preference: UserPreference;
    auditId: string;
  } {
    this.allow("preferences.write");
    const key = validateKey(input.key);
    const source = validateSource(input.source ?? "user");
    const note = validateNote(input.note ?? "");
    const valueJson = encodeValue(input.value);

    const updatedAt = new Date().toISOString();
    this.db
      .prepare<[string, string, string, string, string]>(
        "INSERT INTO user_preferences (key, value_json, source, note, updated_at) " +
          "VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT(key) DO UPDATE SET " +
          "  value_json = excluded.value_json, " +
          "  source = excluded.source, " +
          "  note = excluded.note, " +
          "  updated_at = excluded.updated_at",
      )
      .run(key, valueJson, source, note, updatedAt);

    const entry = this.appendAudit({
      actor: ACTOR,
      actionClass: "preferences.write",
      riskClass: "low",
      reversibility: "reversible",
      target: `preferences:${key}`,
      outcome: "success",
      detail: {
        op: "set",
        source,
        valueType: classifyValue(input.value),
        valueBytes: valueJson.length,
        noteLength: note.length,
      },
    });

    return {
      preference: {
        key,
        value: JSON.parse(valueJson) as unknown,
        source,
        note,
        updatedAt,
      },
      auditId: entry.id,
    };
  }

  delete(key: string): { key: string; deleted: boolean; auditId: string } {
    this.allow("preferences.delete");
    const normalized = validateKey(key);
    const result = this.db
      .prepare<[string]>("DELETE FROM user_preferences WHERE key = ?")
      .run(normalized);
    const deleted = result.changes > 0;
    const entry = this.appendAudit({
      actor: ACTOR,
      actionClass: "preferences.delete",
      riskClass: "low",
      reversibility: "reversible",
      target: `preferences:${normalized}`,
      outcome: "success",
      detail: { op: "delete", deleted },
    });
    return { key: normalized, deleted, auditId: entry.id };
  }

  private allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);
    if (outcome.decision !== "allow") {
      throw new ServiceUnavailableError(
        "Preferences action no longer authorized at low-risk tier.",
        { actionClass, decision: outcome.decision },
      );
    }
  }

  private appendAudit(input: AuditAppendInput) {
    return this.audit.append(input);
  }
}

function rowToPreference(row: DbRow): UserPreference {
  return {
    key: row.key,
    value: JSON.parse(row.value_json) as unknown,
    source: validateSource(row.source),
    note: row.note,
    updatedAt: row.updated_at,
  };
}

function validateKey(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new ValidationError("preference key must be a string");
  }
  const key = raw.trim();
  if (key.length === 0) throw new ValidationError("preference key is empty");
  if (key.length > MAX_KEY_LENGTH) {
    throw new ValidationError(
      `preference key exceeds ${MAX_KEY_LENGTH} characters`,
    );
  }
  if (!KEY_PATTERN.test(key)) {
    throw new ValidationError(
      "preference key must match [a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)*",
      { key },
    );
  }
  return key;
}

function validateSource(raw: unknown): PreferenceSource {
  if (raw === "user" || raw === "inferred" || raw === "system") return raw;
  throw new ValidationError(
    "preference source must be one of: user, inferred, system",
    { received: typeof raw === "string" ? raw : typeof raw },
  );
}

function validateNote(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new ValidationError("preference note must be a string");
  }
  const trimmed = raw.trim();
  if (trimmed.length > MAX_NOTE_LENGTH) {
    throw new ValidationError(
      `preference note exceeds ${MAX_NOTE_LENGTH} characters`,
    );
  }
  return trimmed;
}

function encodeValue(value: unknown): string {
  if (value === undefined) {
    throw new ValidationError("preference value cannot be undefined");
  }
  let json: string;
  try {
    json = JSON.stringify(value, (_k, v) => {
      if (typeof v === "number" && !Number.isFinite(v)) {
        throw new ValidationError(
          "preference value cannot contain non-finite numbers",
        );
      }
      return v;
    });
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    throw new ValidationError(
      "preference value is not JSON-encodable (cycle or non-serialisable)",
    );
  }
  if (typeof json !== "string") {
    throw new ValidationError("preference value is not JSON-encodable");
  }
  if (json.length > MAX_VALUE_BYTES) {
    throw new ValidationError(
      `preference value exceeds ${MAX_VALUE_BYTES} bytes`,
      { bytes: json.length },
    );
  }
  return json;
}

function classifyValue(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}
