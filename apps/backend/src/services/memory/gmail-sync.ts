import type { PersonalContextSyncResponse } from "@waz/contracts";

import type { GoogleService } from "../google.js";
import type { AuditLog } from "../audit.js";
import { authorize } from "../permissions.js";

import type { MemoryStoreService } from "./store.js";

const ACTOR = "backend.services.memory.gmail-sync";
const SOURCE_KIND = "gmail";

type GoogleMemoryReader = Pick<GoogleService, "listGmailMessagesForMemory">;

export interface GmailSyncLogger {
  info: (obj: Record<string, unknown>, msg: string) => void;
  warn: (obj: Record<string, unknown>, msg: string) => void;
  error: (obj: Record<string, unknown>, msg: string) => void;
}

const noopLogger: GmailSyncLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export class GmailMemorySyncService {
  constructor(
    private readonly google: GoogleMemoryReader,
    private readonly store: MemoryStoreService,
    private readonly audit: AuditLog,
    private readonly options: {
      maxMessages?: number;
      maxRecordChars?: number;
    } = {},
    private readonly log: GmailSyncLogger = noopLogger,
  ) {}

  async sync(): Promise<PersonalContextSyncResponse> {
    this.allow("waz.memory.gmail-sync");
    const startedAt = Date.now();
    const limit = Math.max(1, Math.min(25, Math.trunc(this.options.maxMessages ?? 10)));
    this.log.info({ source: SOURCE_KIND, limit }, "memory.gmail-sync.start");

    const listed = await this.google.listGmailMessagesForMemory(limit);
    if (listed.state !== "ok") {
      this.store.upsertSource({
        kind: SOURCE_KIND,
        externalId: "__connection__",
        externalRevision: listed.state,
        label: "Gmail connection",
        summary: listed.reason,
        error: listed.reason,
      });
      this.audit.append({
        actor: ACTOR,
        actionClass: "waz.memory.gmail-sync",
        riskClass: "low",
        reversibility: "reversible",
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
        const content = formatGmailMemory(message, this.options.maxRecordChars ?? 1_200);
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
        this.store.upsert({
          kind: "note",
          key: `gmail.${message.id}`,
          content,
          source: "gmail",
          sourceLabel: `Gmail · ${message.subject || "(no subject)"}`,
          salience: 50,
        });
        processed++;
        recordsTouched++;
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
          ? "Gmail is connected, but no recent messages were discovered."
          : `Indexed ${processed}, skipped ${skipped}, failed ${errors}.`;
    this.audit.append({
      actor: ACTOR,
      actionClass: "waz.memory.gmail-sync",
      riskClass: "low",
      reversibility: "reversible",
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
    const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);
    if (outcome.decision !== "allow") {
      throw new Error(`gmail-sync action no longer authorized: ${actionClass}`);
    }
  }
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
  maxChars: number,
): string {
  const body = (message.bodyText || message.snippet || "").replace(/\s+/g, " ").trim();
  const text = [
    `Email from ${message.fromName || message.fromAddress || "unknown sender"} <${message.fromAddress}>`,
    `received ${message.receivedAt}`,
    `subject "${message.subject || "(no subject)"}"`,
    body ? `body: ${body}` : "body: (empty)",
  ].join("; ");
  return text.length > maxChars ? `${text.slice(0, Math.max(0, maxChars - 1))}…` : text;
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
