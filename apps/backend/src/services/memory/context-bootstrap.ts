import type {
  ContextSourceReadiness,
  PersonalContextSyncResponse,
} from "@waz/contracts";

import type { AuditLog } from "../audit.js";
import { authorize } from "../permissions.js";
import type { AppConfig } from "../../config.js";

import type { DriveTruthSyncService } from "./drive-sync.js";
import type { GmailMemorySyncService } from "./gmail-sync.js";
import type { MemoryStoreService } from "./store.js";

const ACTOR = "backend.services.memory.context-bootstrap";

export interface ContextBootstrapLogger {
  info: (obj: Record<string, unknown>, msg: string) => void;
  warn: (obj: Record<string, unknown>, msg: string) => void;
  error: (obj: Record<string, unknown>, msg: string) => void;
}

const noopLogger: ContextBootstrapLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export class PersonalContextBootstrapService {
  private inFlight: Promise<PersonalContextSyncResponse> | null = null;
  private lastStartedAt: string | null = null;
  private lastFinishedAt: string | null = null;

  constructor(
    private readonly config: AppConfig,
    private readonly gmailSync: GmailMemorySyncService,
    private readonly driveSync: DriveTruthSyncService,
    private readonly store: MemoryStoreService,
    private readonly audit: AuditLog,
    private readonly log: ContextBootstrapLogger = noopLogger,
  ) {}

  start(reason = "boot"): Promise<PersonalContextSyncResponse> {
    this.allow("waz.context.startup");
    if (this.inFlight) return this.inFlight;
    this.lastStartedAt = new Date().toISOString();
    this.log.info({ reason }, "memory.context-bootstrap.start");
    this.inFlight = this.run(reason).finally(() => {
      this.inFlight = null;
      this.lastFinishedAt = new Date().toISOString();
    });
    return this.inFlight;
  }

  async syncNow(reason = "manual"): Promise<PersonalContextSyncResponse> {
    return this.start(reason);
  }

  async waitForFirstPass(timeoutMs: number): Promise<void> {
    if (!this.inFlight || timeoutMs <= 0) return;
    await Promise.race([
      this.inFlight.then(() => undefined, () => undefined),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
  }

  readiness(showLoading = true): ContextSourceReadiness[] {
    const gmailSources = this.store
      .listSourcesByKind("gmail")
      .filter((s) => s.externalId !== "__connection__");
    const gmailConnection = this.store.getSource("gmail", "__connection__");
    const truth = [
      ...this.store.listSourcesByKind("truth-objective"),
      ...this.store.listSourcesByKind("truth-subjective"),
    ];
    const diary = this.store.listSourcesByKind("diary");

    const gmailState = showLoading && this.inFlight
      ? "loading"
      : gmailSources.length > 0
        ? hasErrors(gmailSources)
          ? "partial"
          : "ready"
        : gmailConnection?.error
          ? connectionState(gmailConnection.externalRevision)
          : "empty";

    const driveConfigured = hasDriveFolderConfig(this.config);
    const driveState = showLoading && this.inFlight
      ? "loading"
      : truth.length > 0
        ? hasErrors(truth)
          ? "partial"
          : "ready"
        : driveConfigured
          ? "empty"
          : "not-configured";

    const diaryState = showLoading && this.inFlight
      ? "loading"
      : diary.length > 0
        ? hasErrors(diary)
          ? "partial"
          : "ready"
        : driveConfigured
          ? "empty"
          : "not-configured";

    return [
      {
        id: "gmail",
        label: "Gmail",
        state: gmailState,
        indexedRecords: this.store.countRecordsBySource("gmail"),
        indexedSources: gmailSources.length,
        lastIndexedAt: latestProcessedAt(gmailSources),
        reason: reasonForSource(gmailState, gmailConnection?.error ?? null, "Gmail"),
      },
      {
        id: "drive",
        label: "Drive truth",
        state: driveState,
        indexedRecords: this.store.countRecordsBySource("drive"),
        indexedSources: truth.length,
        lastIndexedAt: latestProcessedAt(truth),
        reason: reasonForSource(driveState, firstError(truth), "Drive truth"),
      },
      {
        id: "diary",
        label: "Diary",
        state: diaryState,
        indexedRecords: this.store.countRecordsBySource("diary"),
        indexedSources: diary.length,
        lastIndexedAt: latestProcessedAt(diary),
        reason: reasonForSource(diaryState, firstError(diary), "Diary"),
      },
    ];
  }

  private async run(reason: string): Promise<PersonalContextSyncResponse> {
    const start = Date.now();
    let recordsTouched = 0;
    const errors: string[] = [];
    try {
      const gmail = await this.gmailSync.sync().catch((err) => {
        errors.push(`gmail:${errMessage(err)}`);
        this.log.error({ err }, "memory.context-bootstrap.gmail.failed");
        return null;
      });
      recordsTouched += gmail?.recordsTouched ?? 0;

      const drive = await this.driveSync.sync().catch((err) => {
        errors.push(`drive:${errMessage(err)}`);
        this.log.error({ err }, "memory.context-bootstrap.drive.failed");
        return null;
      });
      recordsTouched += drive?.recordsTouched ?? 0;

      const out = {
        generatedAt: new Date().toISOString(),
        recordsTouched,
        sources: this.readiness(false),
      };
      this.audit.append({
        actor: ACTOR,
        actionClass: "waz.context.startup",
        riskClass: "low",
        reversibility: "reversible",
        target: "context:personal",
        outcome: errors.length > 0 ? "partial" : "success",
        detail: {
          op: "sync",
          reason,
          latencyMs: Date.now() - start,
          recordsTouched,
          errors,
          sources: out.sources.map((s) => ({
            id: s.id,
            state: s.state,
            indexedRecords: s.indexedRecords,
            indexedSources: s.indexedSources,
          })),
        },
      });
      this.log.info(
        { reason, recordsTouched, states: out.sources.map((s) => `${s.id}:${s.state}`) },
        "memory.context-bootstrap.finish",
      );
      return out;
    } catch (err) {
      this.audit.append({
        actor: ACTOR,
        actionClass: "waz.context.startup",
        riskClass: "low",
        reversibility: "reversible",
        target: "context:personal",
        outcome: "failure",
        detail: {
          op: "sync",
          reason,
          latencyMs: Date.now() - start,
          error: errMessage(err),
        },
      });
      throw err;
    }
  }

  private allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);
    if (outcome.decision !== "allow") {
      throw new Error(`context-bootstrap action no longer authorized: ${actionClass}`);
    }
  }
}

function hasDriveFolderConfig(config: AppConfig): boolean {
  const mem = config.memory;
  if (!mem) return false;
  return Boolean(
    mem.driveTruthObjectiveFolderId ||
      mem.driveTruthSubjectiveFolderId ||
      mem.driveDiaryFolderId,
  );
}

function latestProcessedAt(sources: Array<{ processedAt: string }>): string | null {
  return sources.map((s) => s.processedAt).filter(Boolean).sort().at(-1) ?? null;
}

function hasErrors(sources: Array<{ error: string | null }>): boolean {
  return sources.some((s) => Boolean(s.error));
}

function firstError(sources: Array<{ error: string | null }>): string | null {
  return sources.find((s) => s.error)?.error ?? null;
}

function reasonForSource(
  state: ContextSourceReadiness["state"],
  error: string | null,
  label: string,
): string {
  if (state === "loading") return `${label} context is loading.`;
  if (state === "ready") return `${label} context indexed.`;
  if (state === "partial") return `${label} indexed with some failures: ${error ?? "see logs"}.`;
  if (state === "not-connected") return error ?? `${label} is unavailable or not connected.`;
  if (state === "not-configured") return `${label} source is not configured.`;
  if (state === "empty") return `${label} is available, but no records are indexed yet.`;
  return error ?? `${label} context failed.`;
}

function connectionState(raw: string | null): ContextSourceReadiness["state"] {
  if (raw === "not-configured" || raw === "scope-missing" || raw === "not-connected") {
    return raw;
  }
  return "not-connected";
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message.slice(0, 240) : "Unknown error";
}
