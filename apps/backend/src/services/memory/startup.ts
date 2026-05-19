import type {
  ContextSourceReadiness,
  ConversationMessage,
  ConversationSession,
  MemoryRecord,
  MemorySourceSummary,
  StartupContextResponse,
} from "@labz/contracts";

import type { AuditLog } from "../audit.js";
import type { PersonalContextService } from "../personal-context.js";
import { authorize } from "../permissions.js";

import type { ConversationService } from "./conversation.js";
import type { MemoryStoreService } from "./store.js";
import type { WidgetSnapshotService } from "./widget-snapshots.js";
import type { PersonalContextBootstrapService } from "./context-bootstrap.js";

/**
 * Startup-context bundle (ADR-0021).
 *
 * Builds a compact, high-signal context bundle Labz can quote on
 * boot so a new session feels like a continuing relationship.
 * Pulls from:
 *   - Identity (configured owner profile block).
 *   - Durable memory records (ranked by salience + recency).
 *   - The most-recent conversation sessions + a short excerpt each.
 *   - Open project/theme records — surfaced as "open threads".
 *   - Prioritized Drive + diary summaries (from `memory_sources`).
 *   - Widget snapshots (banking / calendar / etc., when written).
 *
 * Hard rules:
 *   - Read-only. No external API calls live in this service; every
 *     source is the local SQLite store. The server awaits the first
 *     personal-context bootstrap before becoming ready; later startup
 *     bundles reuse the local store.
 *   - Returns gracefully degraded data when a source is missing —
 *     never throws. The frontend uses the empty-arrays signal to
 *     skip the corresponding UI block.
 */

const ACTOR = "backend.services.memory.startup";

export class StartupContextService {
  constructor(
    private readonly personalContext: PersonalContextService,
    private readonly conversation: ConversationService,
    private readonly memoryStore: MemoryStoreService,
    private readonly widgetSnapshots: WidgetSnapshotService,
    private readonly audit: AuditLog,
    private readonly contextBootstrap: PersonalContextBootstrapService | null = null,
    private readonly maxConversations: number = 5,
    private readonly maxMessageExcerpt: number = 6,
    private readonly maxDurableRecords: number = 16,
  ) {}

  async build(): Promise<StartupContextResponse> {
    this.allow("labz.context.startup");
    const identity = this.personalContext.identity();
    const notes: string[] = [];

    // Durable memory: top N by salience + recency.
    const durableMemory: MemoryRecord[] = safe(() =>
      this.memoryStore
        .list()
        .slice(0, this.maxDurableRecords),
    ) ?? [];

    // Recent conversations + excerpts.
    const sessions = safe(() => this.conversation.recentSessions(this.maxConversations)) ?? [];
    const recentConversations: StartupContextResponse["recentConversations"] = [];
    for (const session of sessions) {
      const messages = safe(() => this.conversation.sessionMessages(session.id)) ?? [];
      recentConversations.push({
        session,
        excerpt: trimExcerpt(messages, this.maxMessageExcerpt),
      });
    }

    // Open threads — surface project + theme records that have a key
    // and are recent (updated in the last 90 days). Salience-ranked.
    const ninetyDaysAgo = new Date(Date.now() - 90 * 86_400_000).toISOString();
    const openThreads = durableMemory
      .filter(
        (r) =>
          (r.kind === "project" || r.kind === "theme") &&
          r.updatedAt > ninetyDaysAgo,
      )
      .slice(0, 6)
      .map((r) => ({ key: r.key, content: r.content, updatedAt: r.updatedAt }));

    // Prioritized Drive + diary summaries.
    const driveTruth: MemorySourceSummary[] =
      safe(() => [
        ...this.memoryStore
          .listSourcesByKind("drive-corpus")
          .filter((s) => s.externalId !== "__connection__"),
        ...this.memoryStore.listSourcesByKind("truth-objective"),
        ...this.memoryStore.listSourcesByKind("truth-subjective"),
        ...this.memoryStore.listSourcesByKind("diary"),
      ]) ?? [];
    if (driveTruth.length === 0) {
      notes.push(
        "Google Drive memory is not yet populated. Connect Drive and run /api/memory/sync-drive.",
      );
    }

    // Widget snapshots (banking / calendar / etc.).
    const widgetSnapshots = safe(() => this.widgetSnapshots.list()) ?? [];
    const sourceReadiness: ContextSourceReadiness[] =
      safe(() => this.contextBootstrap?.readiness() ?? []) ?? [];
    for (const source of sourceReadiness) {
      if (
        source.state === "not-connected" ||
        source.state === "scope-missing" ||
        source.state === "error" ||
        source.state === "partial"
      ) {
        notes.push(`${source.label}: ${source.reason}`);
      }
    }

    const generatedAt = new Date().toISOString();
    const bundle: StartupContextResponse = {
      generatedAt,
      identity: {
        displayName: identity.displayName,
        primaryEmail: identity.primaryEmail,
      },
      durableMemory,
      recentConversations,
      openThreads,
      driveTruth,
      widgetSnapshots,
      sourceReadiness,
      notes,
    };

    this.audit.append({
      actor: ACTOR,
      actionClass: "labz.context.startup",
      riskClass: "low",
      reversibility: "reversible",
      target: "context:startup",
      outcome: "success",
      detail: {
        op: "build",
        durableMemoryCount: durableMemory.length,
        conversationCount: recentConversations.length,
        driveTruthCount: driveTruth.length,
        widgetSnapshotCount: widgetSnapshots.length,
        sourceStates: sourceReadiness.map((s) => ({
          id: s.id,
          state: s.state,
          indexedRecords: s.indexedRecords,
          indexedSources: s.indexedSources,
        })),
      },
    });
    return bundle;
  }

  private allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "labeeb" }, actionClass);
    if (outcome.decision !== "allow") {
      throw new Error(`startup-context action no longer authorized: ${actionClass}`);
    }
  }
}

function trimExcerpt(
  messages: ConversationMessage[],
  max: number,
): ConversationMessage[] {
  if (messages.length <= max) return messages;
  return messages.slice(messages.length - max);
}

function safe<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

export type { ConversationSession };
