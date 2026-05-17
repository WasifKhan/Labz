import type { PersonalContextSyncResponse } from "@waz/contracts";

import type { GoogleService } from "../google/index.js";
import type { AuditLog } from "../audit.js";
import {
  assertMemoryAllow,
  type BackgroundLogger,
  noopBackgroundLogger,
} from "./_logger.js";
import type { MemoryStoreService } from "./store.js";
import type { MemoryTask, MemoryTaskOutcome } from "./_task.js";
import { auditAction } from "../permissions.js";

const ACTOR = "backend.services.memory.gmail-sync";
const SOURCE_KIND = "gmail";

type GoogleMemoryReader = Pick<GoogleService, "listGmailMessagesForMemory">;

/** @deprecated Use `BackgroundLogger` from `./_logger.js` directly. */
export type GmailSyncLogger = BackgroundLogger;

export class GmailMemorySyncService {
  constructor(
    private readonly google: GoogleMemoryReader,
    private readonly store: MemoryStoreService,
    private readonly audit: AuditLog,
    private readonly options: {
      /** @deprecated Gmail corpus sync is intentionally uncapped. */
      maxMessages?: number;
      maxRecordChars?: number;
    } = {},
    private readonly log: BackgroundLogger = noopBackgroundLogger,
  ) {}

  async sync(): Promise<PersonalContextSyncResponse> {
    this.allow("waz.memory.gmail-sync");
    const startedAt = Date.now();
    this.log.info({ source: SOURCE_KIND, mode: "all" }, "memory.gmail-sync.start");

    const listed = await this.google.listGmailMessagesForMemory(
      Number.POSITIVE_INFINITY,
    );
    if (listed.state !== "ok") {
      this.store.upsertSource({
        kind: SOURCE_KIND,
        externalId: "__connection__",
        externalRevision: listed.state,
        label: "Gmail connection",
        summary: listed.reason,
        error: listed.reason,
      });
      auditAction(this.audit, {
        actor: ACTOR,
        actionClass: "waz.memory.gmail-sync",
        target: "gmail:memory",
        outcome: "failure",
        detail: {
          op: "sync",
          state: listed.state,
          reason: listed.reason,
          latencyMs: Date.now() - startedAt,
        },
      });
      this.log.warn(
        { source: SOURCE_KIND, state: listed.state, reason: listed.reason },
        "memory.gmail-sync.unavailable",
      );
      return {
        generatedAt: new Date().toISOString(),
        recordsTouched: 0,
        sources: [
          {
            id: SOURCE_KIND,
            label: "Gmail",
            state:
              listed.state === "not-configured"
                ? "not-configured"
                : listed.state === "scope-missing"
                  ? "scope-missing"
                  : "not-connected",
            indexedRecords: this.store.countRecordsBySource("gmail"),
            indexedSources: this.store.listSourcesByKind(SOURCE_KIND).length,
            lastIndexedAt: latestProcessedAt(this.store.listSourcesByKind(SOURCE_KIND)),
            reason: listed.reason,
          },
        ],
      };
    }

    let processed = 0;
    let skipped = 0;
    let recordsTouched = 0;
    let errors = listed.partialFailures;
    for (const message of listed.items) {
      const existing = this.store.getSource(SOURCE_KIND, message.id);
      if (
        existing &&
        existing.externalModifiedAt === message.receivedAt &&
        !existing.error
      ) {
        skipped++;
        continue;
      }
      try {
        const content = formatGmailMemory(message);
        const chunks = chunkText(content, 3_900);
        this.store.upsertSource({
          kind: SOURCE_KIND,
          externalId: message.id,
          externalModifiedAt: message.receivedAt,
          externalRevision: message.threadId,
          label: message.subject || "(no subject)",
          summary: summariseGmailSource(message),
          byteSize: Buffer.byteLength(message.bodyText || message.snippet || "", "utf8"),
          error: null,
        });
        const keys = chunks.map((_, index) => `gmail.${message.id}.chunk.${index + 1}`);
        chunks.forEach((chunk, index) => {
          this.store.upsert({
            kind: "note",
            key: keys[index]!,
            content: chunks.length > 1
              ? `[chunk ${index + 1}/${chunks.length}] ${chunk}`
              : chunk,
            source: "gmail",
            sourceLabel: `Gmail · ${message.subject || "(no subject)"}`,
            salience: 50,
          });
        });
        this.store.deleteKeyedRecordsByPrefixExcept(
          `gmail.${message.id}.chunk.`,
          keys,
        );
        processed++;
        recordsTouched += chunks.length;
      } catch (err) {
        errors++;
        this.store.upsertSource({
          kind: SOURCE_KIND,
          externalId: message.id,
          externalModifiedAt: message.receivedAt,
          externalRevision: message.threadId,
          label: message.subject || "(no subject)",
          summary: existing?.summary ?? "",
          byteSize: existing?.byteSize ?? 0,
          error: err instanceof Error ? err.message.slice(0, 240) : "Unknown error",
        });
      }
    }

    const sources = this.store.listSourcesByKind(SOURCE_KIND);
    const state = errors > 0 && sources.length > 0 ? "partial" : errors > 0 ? "error" : sources.length > 0 ? "ready" : "empty";
    const reason =
      state === "ready"
        ? `Indexed ${processed}, skipped ${skipped} unchanged.`
        : state === "empty"
          ? "Gmail is connected, but no messages were discovered."
          : `Indexed ${processed}, skipped ${skipped}, failed ${errors}.`;
    auditAction(this.audit, {
      actor: ACTOR,
      actionClass: "waz.memory.gmail-sync",
      target: "gmail:memory",
      outcome: errors > 0 ? "partial" : "success",
      detail: {
        op: "sync",
        discovered: listed.items.length,
        processed,
        skipped,
        errors,
        recordsTouched,
        latencyMs: Date.now() - startedAt,
      },
    });
    this.log.info(
      { source: SOURCE_KIND, discovered: listed.items.length, processed, skipped, errors },
      "memory.gmail-sync.finish",
    );
    return {
      generatedAt: new Date().toISOString(),
      recordsTouched,
      sources: [
        {
          id: SOURCE_KIND,
          label: "Gmail",
          state,
          indexedRecords: this.store.countRecordsBySource("gmail"),
          indexedSources: sources.length,
          lastIndexedAt: latestProcessedAt(sources),
          reason,
        },
      ],
    };
  }

  private allow(actionClass: string): void {
    assertMemoryAllow(actionClass, "gmail-sync");
  }
}

/**
 * `MemoryTask` adapter (ADR-0035). Wraps `GmailMemorySyncService.sync()`
 * in the uniform scheduler contract. Read-only against Gmail under the
 * existing ADR-0009 §1 scope — no new credential or wider scope.
 */
export function gmailSyncMemoryTask(service: GmailMemorySyncService): MemoryTask {
  return {
    name: "gmail-sync",
    intervalEnvKey: "WAZ_MEMORY_GMAIL_SYNC_INTERVAL_MINUTES",
    async run(): Promise<MemoryTaskOutcome> {
      const out = await service.sync();
      const gmail = out.sources.find((s) => s.id === SOURCE_KIND);
      return {
        recordsTouched: out.recordsTouched,
        state: gmail?.state ?? "unknown",
        indexedRecords: gmail?.indexedRecords ?? 0,
        indexedSources: gmail?.indexedSources ?? 0,
      };
    },
  };
}

function formatGmailMemory(
  message: {
    fromName: string;
    fromAddress: string;
    subject: string;
    receivedAt: string;
    snippet: string;
    bodyText: string;
  },
): string {
  const body = (message.bodyText || message.snippet || "").replace(/\s+/g, " ").trim();
  return [
    `Email from ${message.fromName || message.fromAddress || "unknown sender"} <${message.fromAddress}>`,
    `received ${message.receivedAt}`,
    `subject "${message.subject || "(no subject)"}"`,
    body ? `body: ${body}` : "body: (empty)",
  ].join("; ");
}

function summariseGmailSource(message: {
  fromName: string;
  subject: string;
  receivedAt: string;
  snippet: string;
}): string {
  const snippet = message.snippet ? ` — ${message.snippet.slice(0, 180)}` : "";
  return `${message.receivedAt} · ${message.fromName || "unknown sender"} · ${message.subject || "(no subject)"}${snippet}`;
}

function latestProcessedAt(sources: Array<{ processedAt: string }>): string | null {
  const first = sources
    .map((s) => s.processedAt)
    .filter(Boolean)
    .sort()
    .at(-1);
  return first ?? null;
}

function chunkText(text: string, maxChars: number): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const chunks: string[] = [];
  for (let i = 0; i < trimmed.length; i += maxChars) {
    chunks.push(trimmed.slice(i, i + maxChars));
  }
  return chunks;
}
