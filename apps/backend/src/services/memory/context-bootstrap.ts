import type {
  ContextSourceReadiness,
  PersonalContextSyncResponse,
} from "@waz/contracts";

import type { AuditLog } from "../audit.js";
import { auditAction, authorize } from "../permissions.js";
import type { AppConfig } from "../../config.js";

import {
  type BackgroundLogger,
  noopBackgroundLogger,
} from "./_logger.js";
import type { DriveTruthSyncService } from "./drive-sync.js";
import type { GmailMemorySyncService } from "./gmail-sync.js";
import type { MemoryStoreService } from "./store.js";

const ACTOR = "backend.services.memory.context-bootstrap";
const STARTUP_GMAIL_TIMEOUT_MS = 45_000;
const STARTUP_DRIVE_TIMEOUT_MS = 120_000;

/** @deprecated Use `BackgroundLogger` from `./_logger.js` directly. */
export type ContextBootstrapLogger = BackgroundLogger;

export class PersonalContextBootstrapService {
  private inFlight: Promise<PersonalContextSyncResponse> | null = null;
  private readonly loadingSources = new Set<"gmail" | "drive">();
  private lastStartedAt: string | null = null;
  private lastFinishedAt: string | null = null;
  private lastResult: PersonalContextSyncResponse | null = null;

  constructor(
    private readonly config: AppConfig,
    private readonly gmailSync: GmailMemorySyncService,
    private readonly driveSync: DriveTruthSyncService,
    private readonly store: MemoryStoreService,
    private readonly audit: AuditLog,
    private readonly log: BackgroundLogger = noopBackgroundLogger,
  ) {}

  start(
    reason = "boot",
    opts: { force?: boolean } = {},
  ): Promise<PersonalContextSyncResponse> {
    this.allow("waz.context.startup");
    if (this.inFlight) return this.inFlight;
    if (!opts.force && this.lastResult) return Promise.resolve(this.lastResult);
    this.lastStartedAt = new Date().toISOString();
    this.log.info({ reason }, "memory.context-bootstrap.start");
    this.inFlight = this.run(reason)
      .then((result) => {
        this.lastResult = result;
        return result;
      })
      .finally(() => {
        this.inFlight = null;
        this.lastFinishedAt = new Date().toISOString();
      });
    return this.inFlight;
  }

  async syncNow(reason = "manual"): Promise<PersonalContextSyncResponse> {
    return this.start(reason, { force: true });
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
    const driveCorpus = this.store
      .listSourcesByKind("drive-corpus")
      .filter((s) => s.externalId !== "__connection__");
    const diaryCorpus = driveCorpus.filter((s) => s.externalRevision === "core.diary");
    const truth = [
      ...driveCorpus.filter((s) => s.externalRevision !== "core.diary"),
      ...this.store.listSourcesByKind("truth-objective"),
      ...this.store.listSourcesByKind("truth-subjective"),
    ];
    const driveConnection = this.store.getSource("drive-corpus", "__connection__");
    const diary = [
      ...diaryCorpus,
      ...this.store.listSourcesByKind("diary"),
    ];

    const gmailState = gmailSources.length > 0
        ? hasErrors(gmailSources)
          ? "partial"
          : "ready"
        : showLoading && this.loadingSources.has("gmail")
          ? "loading"
        : gmailConnection?.error
          ? connectionState(gmailConnection.externalRevision)
          : "empty";

    const driveState = truth.length > 0
        ? hasErrors(truth)
          ? "partial"
          : "ready"
        : showLoading && this.loadingSources.has("drive")
          ? "loading"
        : driveConnection?.error
          ? connectionState(driveConnection.externalRevision)
          : "empty";

    const diaryState = diary.length > 0
        ? hasErrors(diary)
          ? "partial"
          : "ready"
        : showLoading && this.loadingSources.has("drive")
          ? "loading"
        : driveConnection?.error
          ? connectionState(driveConnection.externalRevision)
          : "empty";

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
        reason: reasonForSource(driveState, firstError(truth) ?? driveConnection?.error ?? null, "Drive"),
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
      this.loadingSources.add("gmail");
      this.loadingSources.add("drive");
      const gmailTask = withTimeout(
        this.gmailSync.sync().catch((err) => {
          errors.push(`gmail:${errMessage(err)}`);
          this.log.error({ err }, "memory.context-bootstrap.gmail.failed");
          return null;
        }),
        STARTUP_GMAIL_TIMEOUT_MS,
        () => {
          const msg = `Gmail memory sync exceeded ${STARTUP_GMAIL_TIMEOUT_MS}ms during startup; continuing with local memory and leaving Gmail marked as errored.`;
          errors.push(`gmail:${msg}`);
          this.log.warn({ timeoutMs: STARTUP_GMAIL_TIMEOUT_MS }, "memory.context-bootstrap.gmail.timeout");
          this.store.upsertSource({
            kind: "gmail",
            externalId: "__connection__",
            externalRevision: "timeout",
            label: "Gmail memory sync",
            summary: msg,
            error: msg,
          });
          return null;
        },
      ).finally(() => {
        this.loadingSources.delete("gmail");
      });

      const driveTask = withTimeout(
        this.driveSync.sync().catch((err) => {
          errors.push(`drive:${errMessage(err)}`);
          this.log.error({ err }, "memory.context-bootstrap.drive.failed");
          return null;
        }),
        STARTUP_DRIVE_TIMEOUT_MS,
        () => {
          const msg = `Google Drive priority sync exceeded ${STARTUP_DRIVE_TIMEOUT_MS}ms during startup; continuing with local memory and surfacing Drive as errored.`;
          errors.push(`drive:${msg}`);
          this.log.warn({ timeoutMs: STARTUP_DRIVE_TIMEOUT_MS }, "memory.context-bootstrap.drive.timeout");
          this.store.upsertSource({
            kind: "drive-corpus",
            externalId: "__connection__",
            externalRevision: "timeout",
            label: "Google Drive priority set",
            summary: msg,
            error: msg,
          });
          return null;
        },
      ).finally(() => {
        this.loadingSources.delete("drive");
      });

      const [gmail, drive] = await Promise.all([gmailTask, driveTask]);
      recordsTouched += gmail?.recordsTouched ?? 0;
      recordsTouched += drive?.recordsTouched ?? 0;

      const out = {
        generatedAt: new Date().toISOString(),
        recordsTouched,
        sources: this.readiness(false),
      };
      auditAction(this.audit, {
        actor: ACTOR,
        actionClass: "waz.context.startup",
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
      auditAction(this.audit, {
        actor: ACTOR,
        actionClass: "waz.context.startup",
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
  if (raw === "timeout") return "error";
  return "not-connected";
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message.slice(0, 240) : "Unknown error";
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout: () => T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(onTimeout());
    }, timeoutMs);
    timer.unref?.();

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}
