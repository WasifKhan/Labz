import type { DatabaseHandle } from "../../db/index.js";
import { ValidationError } from "../../errors.js";

import type { AuditLog } from "../audit.js";
import { authorize } from "../permissions.js";

/**
 * Last-known compact widget state (ADR-0021).
 *
 * Lets the startup-context bundle quote "you had 12 unread emails
 * and 3 open job applications last time" without re-fetching every
 * panel synchronously on boot. Writes come from the route layer
 * after each successful widget data fetch; reads are pull-only on
 * startup.
 */

const ACTOR = "backend.services.memory.widget-snapshots";
const MAX_PAYLOAD_BYTES = 8_192;

interface SnapshotRow {
  key: string;
  payload_json: string;
  captured_at: string;
}

export interface WidgetSnapshot {
  key: string;
  payload: unknown;
  capturedAt: string;
}

export class WidgetSnapshotService {
  constructor(
    private readonly db: DatabaseHandle,
    private readonly audit: AuditLog,
  ) {}

  set(key: string, payload: unknown): void {
    this.allow("waz.widget.snapshot.write");
    if (typeof key !== "string" || !key.trim()) {
      throw new ValidationError("widget snapshot key must be a non-empty string");
    }
    const k = key.trim().slice(0, 80);
    let json: string;
    try {
      json = JSON.stringify(payload);
    } catch {
      throw new ValidationError("widget snapshot payload must be JSON-encodable");
    }
    if (typeof json !== "string") {
      throw new ValidationError("widget snapshot payload must be JSON-encodable");
    }
    if (json.length > MAX_PAYLOAD_BYTES) {
      // Truncate quietly — these are best-effort snapshots, not the
      // system of record. The full payload is whatever the upstream
      // route returned.
      json = json.slice(0, MAX_PAYLOAD_BYTES);
    }
    const now = new Date().toISOString();
    this.db
      .prepare<[string, string, string]>(
        "INSERT INTO widget_snapshots (key, payload_json, captured_at) VALUES (?, ?, ?) " +
          "ON CONFLICT(key) DO UPDATE SET payload_json = excluded.payload_json, captured_at = excluded.captured_at",
      )
      .run(k, json, now);
    this.audit.append({
      actor: ACTOR,
      actionClass: "waz.widget.snapshot.write",
      riskClass: "low",
      reversibility: "reversible",
      target: `widget-snapshot:${k}`,
      outcome: "success",
      detail: { op: "set", payloadBytes: json.length },
    });
  }

  list(): WidgetSnapshot[] {
    this.allow("waz.memory.read");
    const rows = this.db
      .prepare<[], SnapshotRow>(
        "SELECT key, payload_json, captured_at FROM widget_snapshots ORDER BY captured_at DESC",
      )
      .all();
    return rows.map((r) => ({
      key: r.key,
      payload: safeJson(r.payload_json),
      capturedAt: r.captured_at,
    }));
  }

  private allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);
    if (outcome.decision !== "allow") {
      throw new Error(`widget-snapshot action no longer authorized: ${actionClass}`);
    }
  }
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
