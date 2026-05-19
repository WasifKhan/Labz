import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";

import { openDatabase, type DatabaseHandle } from "../src/db/index.js";
import { InMemoryAuditLog } from "../src/services/audit.js";
import { MemoryStoreService } from "../src/services/memory/store.js";
import { EmbeddingBackfillService } from "../src/services/memory/embed-backfill.js";
import { describeAction } from "../src/services/permissions.js";
import type { EmbeddingProvider } from "../src/providers/openai-embeddings.js";

/**
 * Tests for ADR-0023 — semantic memory retrieval.
 *
 *   - schema_version = 9 (memory_embeddings table available).
 *   - Permissions catalog entries exist.
 *   - Upsert stores an embedding when the embedder is configured.
 *   - retrieveWithSemantics() blends cosine similarity into the rank.
 *   - retrieve() falls back to lexical-only behaviour when embeddings
 *     are disabled.
 *   - Backfill enumerates records missing an embedding row.
 */

/**
 * Deterministic fake embedder for tests. Embeds each text into a
 * unit-length vector keyed by a configured map; unknown text gets a
 * default vector. Cosine similarity falls out naturally from the
 * coordinate choices.
 */
class FakeEmbedder implements EmbeddingProvider {
  readonly id = "test-fake";
  private nextDim = 3;
  constructor(private readonly mapping: Map<string, number[]>) {}
  isConfigured(): boolean {
    return true;
  }
  async embed(input: {
    texts: string[];
    model: string;
    timeoutMs: number;
  }): Promise<{ vectors: number[][]; model: string; dim: number }> {
    const vectors = input.texts.map((t) => {
      const exact = this.mapping.get(t);
      if (exact) return exact;
      for (const [key, value] of this.mapping) {
        if (t.toLowerCase().includes(key.toLowerCase())) return value;
      }
      return [0.01, 0.01, 0.01];
    });
    const dim = vectors[0]?.length ?? this.nextDim;
    return { vectors, model: "fake-embed", dim };
  }
}

describe("ADR-0023 — permissions catalog", () => {
  it("labz.memory.embed.{write,read,backfill} are all low-risk", () => {
    for (const cls of [
      "labz.memory.embed.write",
      "labz.memory.embed.read",
      "labz.memory.embed.backfill",
    ]) {
      const a = describeAction(cls);
      assert.equal(a.riskClass, "low");
      assert.equal(a.requiresFreshApproval, false);
    }
  });
});

describe("MemoryStoreService — embedding storage", () => {
  let db: DatabaseHandle;
  let audit: InMemoryAuditLog;
  let store: MemoryStoreService;

  before(() => {
    db = openDatabase(":memory:");
    audit = new InMemoryAuditLog(200);
    const embedder = new FakeEmbedder(
      new Map([
        ["jobs", [1, 0, 0]],
        ["health", [0, 1, 0]],
      ]),
    );
    store = new MemoryStoreService(db, audit, {
      embedder,
      embeddingConfig: {
        enabled: true,
        model: "fake-embed",
        dim: 3,
        batchSize: 8,
        timeoutMs: 5_000,
        cosineWeight: 50,
      },
    });
  });
  after(() => {
    db.close();
  });

  it("stores an embedding row after upsert", async () => {
    const rec = store.upsert({
      kind: "note",
      content: "Labeeb is in project planning mode this quarter.",
      source: "user",
    });
    // Embedding runs fire-and-forget; await one microtask cycle.
    await new Promise((r) => setImmediate(r));
    const embedding = store.getEmbedding(rec.id);
    assert.ok(embedding, "expected an embedding row");
    assert.equal(embedding!.model, "fake-embed");
    assert.equal(embedding!.dim, 3);
    assert.equal(embedding!.vector.length, 3);
  });

  it("retrieveWithSemantics ranks the project-themed record above an unrelated one", async () => {
    const jobsRec = store.upsert({
      kind: "preference",
      key: "project.current.focus",
      content: "Notes about projects: Labeeb is focused on the Labz local setup.",
      source: "user",
    });
    const healthRec = store.upsert({
      kind: "note",
      content: "health log: Labeeb tracks sleep via his smartwatch every night.",
      source: "user",
    });
    await new Promise((r) => setImmediate(r));

    const results = await store.retrieveWithSemantics({
      queryText: "How is the project planning going?",
      limit: 4,
      includeRecent: false,
    });
    const ids = results.map((r) => r.id);
    assert.ok(ids.includes(jobsRec.id), "project record should match the jobs query");
    if (ids.includes(healthRec.id)) {
      const jobsIdx = ids.indexOf(jobsRec.id);
      const healthIdx = ids.indexOf(healthRec.id);
      assert.ok(jobsIdx < healthIdx, "project record should rank ahead of health record");
    }
  });

  it("retrieve() (no semantics) still falls back to lexical scoring", () => {
    // Should match on the literal word "smartwatch".
    const results = store.retrieve({ keywords: ["smartwatch"], limit: 4, includeRecent: false });
    assert.ok(results.some((r) => r.content.includes("smartwatch")));
  });
});

describe("MemoryStoreService — embeddings disabled", () => {
  let db: DatabaseHandle;
  let audit: InMemoryAuditLog;
  let store: MemoryStoreService;
  before(() => {
    db = openDatabase(":memory:");
    audit = new InMemoryAuditLog(200);
    store = new MemoryStoreService(db, audit, {
      embedder: null,
      embeddingConfig: {
        enabled: false,
        model: "x",
        dim: 0,
        batchSize: 8,
        timeoutMs: 1_000,
        cosineWeight: 50,
      },
    });
  });
  after(() => db.close());

  it("upsert + retrieveWithSemantics still work; no embedding row written", async () => {
    const rec = store.upsert({
      kind: "fact",
      content: "Labeeb's primary email is labeeb@tilt.app.",
      source: "user",
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(store.getEmbedding(rec.id), null);
    const out = await store.retrieveWithSemantics({
      queryText: "what's my email?",
      keywords: ["email"],
      limit: 5,
    });
    assert.ok(out.length >= 1);
  });
});

describe("EmbeddingBackfillService", () => {
  let db: DatabaseHandle;
  let audit: InMemoryAuditLog;
  let embedder: FakeEmbedder;
  let store: MemoryStoreService;
  let backfill: EmbeddingBackfillService;

  before(() => {
    db = openDatabase(":memory:");
    audit = new InMemoryAuditLog(200);
    embedder = new FakeEmbedder(new Map([["thing", [0.1, 0.2, 0.3]]]));
    store = new MemoryStoreService(db, audit, {
      embedder,
      embeddingConfig: {
        enabled: true,
        model: "fake-embed",
        dim: 3,
        batchSize: 8,
        timeoutMs: 5_000,
        cosineWeight: 50,
      },
    });
    backfill = new EmbeddingBackfillService(store, audit);
  });
  after(() => db.close());

  it("backfills records that were inserted before embeddings turned on", async () => {
    // Insert a record while we pretend the embedder is missing — by
    // bypassing the store's auto-embed path. Easiest: insert via the
    // store but first stash the embedding row, then drop it.
    const rec = store.upsert({
      kind: "note",
      content: "A thing worth remembering.",
      source: "user",
    });
    await new Promise((r) => setImmediate(r));
    // Drop the embedding so the backfill has something to do.
    db.prepare("DELETE FROM memory_embeddings WHERE record_id = ?").run(rec.id);
    assert.equal(store.getEmbedding(rec.id), null);

    const result = await backfill.run(50);
    assert.ok(result.total >= 1);
    assert.ok(result.embedded >= 1, "backfill should have embedded the dropped row");
    assert.ok(store.getEmbedding(rec.id) !== null);
  });
});
