import type { DriveTruthSyncResponse } from "@waz/contracts";

import type { AppConfig } from "../../config.js";

import type { AuditLog } from "../audit.js";
import type { GoogleService } from "../google.js";
import { authorize } from "../permissions.js";
import type { LlmProvider } from "../../providers/openai.js";

import type { MemoryStoreService } from "./store.js";

/**
 * Drive truth-folder + diary sync (ADR-0021).
 *
 * Wasif keeps three high-signal personal-context folders in Google
 * Drive:
 *   - Truth objective — biographical facts, history, durable
 *     factual context.
 *   - Truth subjective — values, opinions, self-perception, ongoing
 *     reflections.
 *   - Diary — dated entries, recent reflections, current state of
 *     mind.
 *
 * Each folder's id is configured via env (see `config.memory`).
 * This service reads each folder's leaf files via the existing
 * Drive read scope, summarises the changed ones into the durable
 * memory store, and records change-detection metadata so unchanged
 * files are skipped on the next pass.
 *
 * Hard rules:
 *   - Read-only against Drive. The integration scope is the same
 *     one Wasif granted for the Drive panel.
 *   - Change detection uses `(file.id, file.modifiedTime)` from the
 *     Drive metadata response. When a file's modifiedTime is
 *     unchanged since the last memory_sources row, the file is
 *     skipped — no fresh fetch, no LLM call, no rewrite.
 *   - Sync failures degrade per folder, not per process. A bad
 *     folder id surfaces as `state: "error"`; the others still run.
 */

const ACTOR = "backend.services.memory.drive-sync";
const TRUTH_OBJECTIVE = "truth-objective";
const TRUTH_SUBJECTIVE = "truth-subjective";
const DIARY = "diary";

type FolderKind =
  | typeof TRUTH_OBJECTIVE
  | typeof TRUTH_SUBJECTIVE
  | typeof DIARY;

interface FolderConfig {
  kind: FolderKind;
  folderId: string | null;
  memoryKind: "fact" | "preference" | "note";
  defaultSalience: number;
  promptHint: string;
}

export interface DriveSyncLogger {
  info: (obj: Record<string, unknown>, msg: string) => void;
  warn: (obj: Record<string, unknown>, msg: string) => void;
  error: (obj: Record<string, unknown>, msg: string) => void;
}

const noopLogger: DriveSyncLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export class DriveTruthSyncService {
  constructor(
    private readonly config: AppConfig,
    private readonly google: GoogleService,
    private readonly store: MemoryStoreService,
    private readonly audit: AuditLog,
    private readonly llm: LlmProvider | null,
    private readonly log: DriveSyncLogger = noopLogger,
  ) {}

  async sync(): Promise<DriveTruthSyncResponse> {
    this.allow("waz.memory.drive-sync");
    const folders: FolderConfig[] = [
      {
        kind: TRUTH_OBJECTIVE,
        folderId: this.config.memory?.driveTruthObjectiveFolderId ?? null,
        memoryKind: "fact",
        defaultSalience: 80,
        promptHint:
          "These notes are STABLE biographical / factual context about Wasif. Extract durable facts.",
      },
      {
        kind: TRUTH_SUBJECTIVE,
        folderId: this.config.memory?.driveTruthSubjectiveFolderId ?? null,
        memoryKind: "preference",
        defaultSalience: 75,
        promptHint:
          "These notes are Wasif's values, opinions, and self-perception. Extract preferences, themes, and standing instructions.",
      },
      {
        kind: DIARY,
        folderId: this.config.memory?.driveDiaryFolderId ?? null,
        memoryKind: "note",
        defaultSalience: 55,
        promptHint:
          "These are recent diary entries. Surface the salient mood, current projects, unresolved threads, and recent decisions. Skip ephemeral noise.",
      },
    ];

    let recordsTouched = 0;
    const folderResults: DriveTruthSyncResponse["folders"] = [];
    for (const f of folders) {
      const result = await this.syncFolder(f);
      folderResults.push(result.summary);
      recordsTouched += result.recordsTouched;
    }
    const generatedAt = new Date().toISOString();
    this.audit.append({
      actor: ACTOR,
      actionClass: "waz.memory.drive-sync",
      riskClass: "low",
      reversibility: "reversible",
      target: "drive:memory",
      outcome: "success",
      detail: {
        op: "sync",
        recordsTouched,
        folders: folderResults.map((f) => ({
          kind: f.kind,
          state: f.state,
          processed: f.processed,
          skipped: f.skipped,
          errors: f.errors,
        })),
      },
    });
    return { folders: folderResults, recordsTouched, generatedAt };
  }

  private async syncFolder(f: FolderConfig): Promise<{
    summary: DriveTruthSyncResponse["folders"][number];
    recordsTouched: number;
  }> {
    const folderId = (f.folderId ?? "").trim();
    if (!folderId) {
      this.log.info(
        { source: f.kind, state: "not-configured" },
        "memory.drive-sync.folder.skipped",
      );
      return {
        summary: {
          kind: f.kind,
          folderId: "",
          state: "not-configured",
          reason: `WAZ_DRIVE_${envSuffixFor(f.kind)}_FOLDER_ID is not set; this folder is skipped.`,
          processed: 0,
          skipped: 0,
          errors: 0,
        },
        recordsTouched: 0,
      };
    }
    const limit = this.config.memory?.driveMaxFilesPerFolder ?? 50;
    let files;
    try {
      this.log.info(
        { source: f.kind, folderId, limit },
        "memory.drive-sync.folder.list",
      );
      files = await this.google.listFolderFilesForMemory(folderId, limit);
    } catch (err) {
      this.log.error(
        { source: f.kind, folderId, err },
        "memory.drive-sync.folder.list.failed",
      );
      return {
        summary: {
          kind: f.kind,
          folderId,
          state: "error",
          reason: errMessage(err),
          processed: 0,
          skipped: 0,
          errors: 1,
        },
        recordsTouched: 0,
      };
    }
    if (files.state !== "ok") {
      this.log.warn(
        { source: f.kind, folderId, state: files.state, reason: files.reason },
        "memory.drive-sync.folder.unavailable",
      );
      return {
        summary: {
          kind: f.kind,
          folderId,
          state: "not-connected",
          reason: files.reason,
          processed: 0,
          skipped: 0,
          errors: 0,
        },
        recordsTouched: 0,
      };
    }
    let processed = 0;
    let skipped = 0;
    let errors = 0;
    let recordsTouched = 0;
    for (const file of files.items) {
      const existing = this.store.getSource(f.kind, file.id);
      if (
        existing &&
        existing.externalModifiedAt === file.modifiedAt &&
        !existing.error
      ) {
        skipped++;
        continue;
      }
      try {
        this.log.info(
          { source: f.kind, fileId: file.id, mimeType: file.mimeType },
          "memory.drive-sync.file.process",
        );
        const summarised = await this.processFile(f, file.id, file.name, file.mimeType);
        this.store.upsertSource({
          kind: f.kind,
          externalId: file.id,
          externalModifiedAt: file.modifiedAt,
          externalRevision: null,
          label: file.name,
          summary: summarised.summary,
          byteSize: summarised.byteSize,
          error: null,
        });
        if (summarised.recordContent) {
          this.store.upsert({
            kind: f.memoryKind,
            key: `drive.${f.kind}.${file.id}`,
            content: summarised.recordContent,
            source: f.kind === DIARY ? "diary" : "drive",
            sourceLabel: `${labelFor(f.kind)} · ${file.name}`,
            salience: f.defaultSalience,
          });
          recordsTouched++;
        }
        processed++;
      } catch (err) {
        errors++;
        this.log.error(
          { source: f.kind, fileId: file.id, err },
          "memory.drive-sync.file.failed",
        );
        this.store.upsertSource({
          kind: f.kind,
          externalId: file.id,
          externalModifiedAt: file.modifiedAt,
          externalRevision: null,
          label: file.name,
          summary: existing?.summary ?? "",
          byteSize: existing?.byteSize ?? 0,
          error: errMessage(err),
        });
      }
    }
    return {
      summary: {
        kind: f.kind,
        folderId,
        state: errors > 0 ? "partial" : "ok",
        reason:
          errors > 0
            ? `Processed ${processed}, skipped ${skipped}, errored ${errors}.`
            : `Processed ${processed}, skipped ${skipped} unchanged.`,
        processed,
        skipped,
        errors,
      },
      recordsTouched,
    };
  }

  private async processFile(
    f: FolderConfig,
    fileId: string,
    name: string,
    mimeType: string,
  ): Promise<{ summary: string; byteSize: number; recordContent: string | null }> {
    const cap = this.config.memory?.driveFileByteCap ?? 64_000;
    const preview = await this.google.fetchDriveTextForMemory(fileId, mimeType, cap);
    if (!preview) {
      return {
        summary: `${name} — unsupported mime type ${mimeType}; metadata only.`,
        byteSize: 0,
        recordContent: null,
      };
    }
    const raw = preview.text.trim();
    if (!raw) {
      return {
        summary: `${name} — empty file.`,
        byteSize: preview.byteSize,
        recordContent: null,
      };
    }
    if (!this.llm?.isConfigured()) {
      // No LLM: fall back to a verbatim, capped excerpt. This still
      // gives the chat path a useful retrieval target.
      const max = this.config.memory?.maxRecordChars ?? 480;
      const trimmed = raw.length > max ? `${raw.slice(0, max - 1)}…` : raw;
      return {
        summary: trimmed,
        byteSize: preview.byteSize,
        recordContent: trimmed,
      };
    }
    const llmSummary = await this.summariseWithLlm(f, name, raw);
    return {
      summary: llmSummary || raw.slice(0, 400),
      byteSize: preview.byteSize,
      recordContent: llmSummary || raw.slice(0, 480),
    };
  }

  private async summariseWithLlm(
    f: FolderConfig,
    name: string,
    body: string,
  ): Promise<string> {
    const systemPrompt = [
      "You compress Wasif's personal-context documents into durable memory for his AI delegate.",
      f.promptHint,
      "Return ONE paragraph, at most 4 sentences, in plain prose.",
      "Quote concrete facts and standing preferences verbatim where possible.",
      "Skip pleasantries, redundant context, and stylistic filler.",
      "Never invent details not in the source.",
    ].join("\n");
    const userPrompt = `FILE: ${name}\n\n${body.slice(0, 12_000)}`;
    const res = await this.llm!.complete({
      systemPrompt,
      userPrompt,
      model: "gpt-4o-mini",
      maxOutputTokens: 400,
      timeoutMs: 30_000,
    });
    const text = (res.content ?? "").trim();
    const max = this.config.memory?.maxRecordChars ?? 480;
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  }

  private allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);
    if (outcome.decision !== "allow") {
      throw new Error(`drive-sync action no longer authorized: ${actionClass}`);
    }
  }
}

function envSuffixFor(kind: FolderKind): string {
  if (kind === TRUTH_OBJECTIVE) return "TRUTH_OBJECTIVE";
  if (kind === TRUTH_SUBJECTIVE) return "TRUTH_SUBJECTIVE";
  return "DIARY";
}

function labelFor(kind: FolderKind): string {
  if (kind === TRUTH_OBJECTIVE) return "Truth (objective)";
  if (kind === TRUTH_SUBJECTIVE) return "Truth (subjective)";
  return "Diary";
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message.slice(0, 240) : "Unknown error";
}
