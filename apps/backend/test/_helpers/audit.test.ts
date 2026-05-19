import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AuditEntry } from "@labz/contracts";

import { buildTestApp } from "./app.js";
import {
  readAudit,
  findAudit,
  assertAuditContains,
  assertAuditNotContains,
} from "./audit.js";

/**
 * Smoke tests for the audit-log helpers.
 *
 * `readAudit` is exercised against a live in-process Fastify; the
 * find / assert helpers are exercised against synthetic entries so
 * the test is independent of any specific action class.
 */
describe("_helpers/audit readAudit", () => {
  it("returns the typed entries array from GET /api/audit", async () => {
    const { app, teardown } = await buildTestApp();
    try {
      const entries = await readAudit(app);
      assert.ok(Array.isArray(entries));
      // The fresh server may have emitted a few boot-time entries
      // (e.g. permissions catalog initialization). The shape contract
      // is what matters here.
      for (const e of entries) {
        assert.equal(typeof e.id, "string");
        assert.equal(typeof e.actionClass, "string");
        assert.equal(typeof e.timestamp, "string");
      }
    } finally {
      await teardown();
    }
  });

  it("honors the limit option", async () => {
    const { app, teardown } = await buildTestApp();
    try {
      const entries = await readAudit(app, { limit: 1 });
      assert.ok(entries.length <= 1);
    } finally {
      await teardown();
    }
  });
});

describe("_helpers/audit findAudit / assertAuditContains", () => {
  function entry(
    actionClass: string,
    outcome: AuditEntry["outcome"] = "success",
  ): AuditEntry {
    return {
      id: `${actionClass}:${outcome}`,
      timestamp: new Date().toISOString(),
      actor: "test",
      actionClass,
      riskClass: "low",
      reversibility: "reversible",
      target: "test",
      outcome,
      detail: {},
    };
  }

  it("findAudit returns the matching entry or undefined", () => {
    const entries = [entry("labz.a"), entry("labz.b", "denied")];
    assert.equal(findAudit(entries, { actionClass: "labz.a" })?.actionClass, "labz.a");
    assert.equal(
      findAudit(entries, { actionClass: "labz.b", outcome: "denied" })?.outcome,
      "denied",
    );
    assert.equal(findAudit(entries, { actionClass: "labz.missing" }), undefined);
  });

  it("assertAuditContains throws with a useful message when no match exists", () => {
    const entries = [entry("labz.a"), entry("labz.b")];
    assert.throws(
      () => assertAuditContains(entries, { actionClass: "labz.missing" }),
      /audit log missing entry/,
    );
    // Returns the matched entry when present.
    const hit = assertAuditContains(entries, { actionClass: "labz.a" });
    assert.equal(hit.actionClass, "labz.a");
  });

  it("assertAuditNotContains throws when a matching entry exists", () => {
    const entries = [entry("labz.a")];
    assert.throws(
      () => assertAuditNotContains(entries, { actionClass: "labz.a" }),
      /unexpectedly contained/,
    );
    // No throw for the negative case.
    assertAuditNotContains(entries, { actionClass: "labz.missing" });
  });
});
