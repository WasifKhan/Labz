import type { DriveTruthSyncResponse } from "@waz/contracts";

import type { AppConfig } from "../../config.js";

import type { AuditLog } from "../audit.js";
import type { GoogleService } from "../google/index.js";
import type { LlmProvider } from "../../providers/openai.js";

import {
  assertMemoryAllow,
  type BackgroundLogger,
  noopBackgroundLogger,
} from "./_logger.js";
import type { MemoryStoreService } from "./store.js";
import type { MemoryTask, MemoryTaskOutcome } from "./_task.js";
import { auditAction } from "../permissions.js";

/**
 * Prioritized Google Drive memory sync (ADR-0028).
 *
 * The service reads Drive metadata with parent ids, selects only the
 * hardcoded high-signal paths Wasif approved, then indexes those files
 * into durable memory. Diary, Belief System, and Long Term are the core
 * tier: they keep full text chunks at salience 100 and, when an LLM is
 * configured, an additional dense digest for startup/retrieval.
 *
 * Hard rules:
 *   - Read-only against Drive. The integration scope is the same one
 *     Wasif granted for the Drive panel.
 *   - Files outside the ADR-0028 priority set are ignored.
 *   - Change detection uses `(file.id, file.modifiedTime)` from Drive
 *     metadata. Unchanged files are skipped.
 */

const ACTOR = "backend.services.memory.drive-sync";
const DRIVE_CORPUS = "drive-corpus";
const TRUTH_OBJECTIVE = "truth-objective";
const TRUTH_SUBJECTIVE = "truth-subjective";
const DIARY = "diary";

type FolderKind =
  | typeof DRIVE_CORPUS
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

interface DriveMemoryEntry {
  id: string;
  name: string;
  mimeType: string;
  modifiedAt: string;
  parents: string[];
  isFolder: boolean;
}

interface DrivePrioritySelector {
  id: string;
  label: string;
  priority: number;
  salience: number;
  memoryKind: "fact" | "preference" | "note" | "project";
  source: "drive" | "diary";
  core: boolean;
  match:
    | { type: "name-or-folder"; names: string[] }
    | { type: "descendants"; paths: string[][] }
    | { type: "direct-files"; paths: string[][] };
}

interface SelectedDriveFile extends DriveMemoryEntry {
  selector: DrivePrioritySelector;
  path: string[];
  pathLabel: string;
}

const DRIVE_PRIORITY_SELECTORS: DrivePrioritySelector[] = [
  {
    id: "core.diary",
    label: "Diary",
    priority: 1,
    salience: 100,
    memoryKind: "note",
    source: "diary",
    core: true,
    match: { type: "name-or-folder", names: ["diary", "diary docs"] },
  },
  {
    id: "core.belief-system",
    label: "Belief System",
    priority: 1,
    salience: 100,
    memoryKind: "preference",
    source: "drive",
    core: true,
    match: { type: "name-or-folder", names: ["belief system", "belief system docs"] },
  },
  {
    id: "core.long-term",
    label: "Long Term",
    priority: 1,
    salience: 100,
    memoryKind: "project",
    source: "drive",
    core: true,
    match: {
      type: "name-or-folder",
      names: ["long term", "long-term", "long term docs", "long term document"],
    },
  },
  {
    id: "grand-vision.company-details",
    label: "Grand Vision / Company Details",
    priority: 2,
    salience: 86,
    memoryKind: "project",
    source: "drive",
    core: false,
    match: { type: "descendants", paths: [["grand vision", "company details"]] },
  },
  {
    id: "phd.masters.published-papers",
    label: "PhD / Masters / Published Papers",
    priority: 3,
    salience: 82,
    memoryKind: "note",
    source: "drive",
    core: false,
    match: {
      type: "descendants",
      paths: [
        ["our phd", "masters", "published papers"],
        ["phd", "masters", "published papers"],
      ],
    },
  },
  {
    id: "comedy",
    label: "Comedy",
    priority: 4,
    salience: 78,
    memoryKind: "note",
    source: "drive",
    core: false,
    match: { type: "descendants", paths: [["comedy"]] },
  },
  {
    id: "extra.memories",
    label: "Extra / Memories",
    priority: 5,
    salience: 74,
    memoryKind: "note",
    source: "drive",
    core: false,
    match: { type: "descendants", paths: [["extra", "memories"]] },
  },
  {
    id: "professional-life.direct-files",
    label: "Professional Life direct files",
    priority: 6,
    salience: 70,
    memoryKind: "note",
    source: "drive",
    core: false,
    match: { type: "direct-files", paths: [["professional life"]] },
  },
  {
    id: "truth-objective.direct-files",
    label: "Truth Objective direct files",
    priority: 7,
    salience: 68,
    memoryKind: "fact",
    source: "drive",
    core: false,
    match: {
      type: "direct-files",
      paths: [["truth objective"], ["truth-objective"], ["truth  objective"]],
    },
  },
];

/** @deprecated Use `BackgroundLogger` from `./_logger.js` directly. */
export type DriveSyncLogger = BackgroundLogger;

export class DriveTruthSyncService {
  constructor(
    private readonly config: AppConfig,
    private readonly google: GoogleService,
    private readonly store: MemoryStoreService,
    private readonly audit: AuditLog,
    private readonly llm: LlmProvider | null,
    private readonly log: BackgroundLogger = noopBackgroundLogger,
  ) {}

  async sync(): Promise<DriveTruthSyncResponse> {
    this.allow("waz.memory.drive-sync");
    let recordsTouched = 0;
    const folderResults: DriveTruthSyncResponse["folders"] = [];
    const corpus = await this.syncDriveCorpus();
    folderResults.push(corpus.summary);
    recordsTouched += corpus.recordsTouched;
    const generatedAt = new Date().toISOString();
    auditAction(this.audit, {
      actor: ACTOR,
      actionClass: "waz.memory.drive-sync",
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

  private async syncDriveCorpus(): Promise<{
    summary: DriveTruthSyncResponse["folders"][number];
    recordsTouched: number;
  }> {
    let files;
    try {
      this.log.info({ source: DRIVE_CORPUS }, "memory.drive-sync.corpus.list");
      files = await this.google.listAllDriveFilesForMemory();
    } catch (err) {
      this.log.error({ source: DRIVE_CORPUS, err }, "memory.drive-sync.corpus.list.failed");
      return {
        summary: {
          kind: DRIVE_CORPUS,
          folderId: "all",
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
      this.store.upsertSource({
        kind: DRIVE_CORPUS,
        externalId: "__connection__",
        externalRevision: files.state,
        label: "Google Drive priority set",
        summary: files.reason,
        error: files.reason,
      });
      return {
        summary: {
          kind: DRIVE_CORPUS,
          folderId: "all",
          state: files.state === "scope-missing" ? "not-connected" : files.state,
          reason: files.reason,
          processed: 0,
          skipped: 0,
          errors: 0,
        },
        recordsTouched: 0,
      };
    }

    const selected = selectPrioritizedDriveFiles(files.items);
    let processed = 0;
    let skipped = 0;
    let errors = 0;
    let recordsTouched = 0;
    for (const file of selected) {
      const existing = this.store.getSource(DRIVE_CORPUS, file.id);
      if (
        existing &&
        existing.externalModifiedAt === file.modifiedAt &&
        !existing.error
      ) {
        skipped++;
        continue;
      }
      try {
        const summarised = await this.processPrioritizedFile(file);
        this.store.upsertSource({
          kind: DRIVE_CORPUS,
          externalId: file.id,
          externalModifiedAt: file.modifiedAt,
          externalRevision: file.selector.id,
          label: file.pathLabel || file.name,
          summary: summarised.summary,
          byteSize: summarised.byteSize,
          error: null,
        });
        const keys: string[] = [];
        if (summarised.digest) {
          const digestKey = `drive.corpus.${file.id}.digest`;
          keys.push(digestKey);
          this.store.upsert({
            kind: file.selector.memoryKind,
            key: digestKey,
            content: summarised.digest,
            source: file.selector.source,
            sourceLabel: `${file.selector.label} · ${file.pathLabel || file.name} · durable digest`,
            salience: file.selector.salience,
          });
          recordsTouched++;
        }
        keys.push(
          ...summarised.chunks.map(
            (_, index) => `drive.corpus.${file.id}.chunk.${index + 1}`,
          ),
        );
        summarised.chunks.forEach((chunk, index) => {
          this.store.upsert({
            kind: file.selector.memoryKind,
            key: `drive.corpus.${file.id}.chunk.${index + 1}`,
            content: summarised.chunks.length > 1
              ? `[chunk ${index + 1}/${summarised.chunks.length}] ${chunk}`
              : chunk,
            source: file.selector.source,
            sourceLabel: `${file.selector.label} · ${file.pathLabel || file.name}`,
            salience: file.selector.salience,
          });
        });
        this.store.deleteKeyedRecordsByPrefixExcept(
          `drive.corpus.${file.id}.`,
          keys,
        );
        processed++;
        recordsTouched += summarised.chunks.length;
      } catch (err) {
        errors++;
        this.store.upsertSource({
          kind: DRIVE_CORPUS,
          externalId: file.id,
          externalModifiedAt: file.modifiedAt,
          externalRevision: file.selector.id,
          label: file.pathLabel || file.name,
          summary: existing?.summary ?? "",
          byteSize: existing?.byteSize ?? 0,
          error: errMessage(err),
        });
      }
    }
    return {
      summary: {
        kind: DRIVE_CORPUS,
        folderId: "all",
        state: errors > 0 ? "partial" : "ok",
        reason:
          errors > 0
            ? `Matched ${selected.length} priority files from ${files.items.length} Drive entries. Processed ${processed}, skipped ${skipped}, errored ${errors}.`
            : `Matched ${selected.length} priority files from ${files.items.length} Drive entries. Processed ${processed}, skipped ${skipped} unchanged.`,
        processed,
        skipped,
        errors,
      },
      recordsTouched,
    };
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

  private async processPrioritizedFile(
    file: SelectedDriveFile,
  ): Promise<{ summary: string; byteSize: number; chunks: string[]; digest: string | null }> {
    const preview = await this.google.fetchDriveTextForMemory(
      file.id,
      file.mimeType,
      Number.MAX_SAFE_INTEGER,
    );
    if (!preview) {
      return {
        summary: `${file.name} — unsupported mime type ${file.mimeType}; metadata only.`,
        byteSize: 0,
        chunks: [],
        digest: null,
      };
    }
    const raw = preview.text.trim();
    if (!raw) {
      return {
        summary: `${file.name} — empty file.`,
        byteSize: preview.byteSize,
        chunks: [],
        digest: null,
      };
    }
    const chunks = chunkText(raw, file.selector.core ? 2_800 : 3_900);
    const digest = file.selector.core
      ? await this.deepDigestWithLlm(file, raw)
      : null;
    return {
      summary: digest ?? (chunks.length > 0 ? chunks[0]!.slice(0, 800) : ""),
      byteSize: preview.byteSize,
      chunks,
      digest,
    };
  }

  private async processCorpusFile(
    fileId: string,
    name: string,
    mimeType: string,
  ): Promise<{ summary: string; byteSize: number; chunks: string[] }> {
    const preview = await this.google.fetchDriveTextForMemory(
      fileId,
      mimeType,
      Number.MAX_SAFE_INTEGER,
    );
    if (!preview) {
      return {
        summary: `${name} — unsupported mime type ${mimeType}; metadata only.`,
        byteSize: 0,
        chunks: [],
      };
    }
    const raw = preview.text.trim();
    if (!raw) {
      return {
        summary: `${name} — empty file.`,
        byteSize: preview.byteSize,
        chunks: [],
      };
    }
    const chunks = chunkText(raw, 3_900);
    return {
      summary: chunks.length > 0 ? chunks[0]!.slice(0, 800) : "",
      byteSize: preview.byteSize,
      chunks,
    };
  }

  private async deepDigestWithLlm(
    file: SelectedDriveFile,
    body: string,
  ): Promise<string | null> {
    if (!this.llm?.isConfigured()) return null;
    const systemPrompt = [
      "You are building Waz's core durable memory for Wasif.",
      "The source is one of the highest-priority personal context documents: Diary, Belief System, or Long Term.",
      "Create a dense memory map that preserves nuanced facts, beliefs, tensions, goals, relationships, timelines, recurring patterns, and cross-references.",
      "Use compact bullets. Quote exact phrases only when they carry meaning. Never invent details not present in the source.",
      "This digest will be retrieved across future restarts, so prefer specificity over generic summary.",
    ].join("\n");
    const userPrompt = [
      `PRIORITY SOURCE: ${file.selector.label}`,
      `PATH: ${file.pathLabel || file.name}`,
      "",
      body.slice(0, 40_000),
    ].join("\n");
    try {
      const res = await this.llm.complete({
        systemPrompt,
        userPrompt,
        model: "gpt-4o-mini",
        maxOutputTokens: 1_200,
        timeoutMs: 45_000,
      });
      const text = (res.content ?? "").trim();
      if (!text) return null;
      return text.length > 3_900 ? `${text.slice(0, 3_899)}…` : text;
    } catch (err) {
      this.log.warn(
        { source: file.selector.id, fileId: file.id, err },
        "memory.drive-sync.deep-digest.failed",
      );
      return null;
    }
  }

  private async summariseWithLlm(
    f: FolderConfig,
    name: string,
    body: string,
  ): Promise<string> {
    const systemPrompt = [
      "You compress Wasif's personal-context documents into durable memory for Waz — AI Wasif.",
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
    assertMemoryAllow(actionClass, "drive-sync");
  }
}

/**
 * `MemoryTask` adapter (ADR-0035). Wraps `DriveTruthSyncService.sync()`
 * in the uniform scheduler contract. Read-only against Drive — the
 * service itself enforces this.
 */
export function driveSyncMemoryTask(service: DriveTruthSyncService): MemoryTask {
  return {
    name: "drive-sync",
    intervalEnvKey: "WAZ_MEMORY_DRIVE_SYNC_INTERVAL_MINUTES",
    async run(): Promise<MemoryTaskOutcome> {
      const out = await service.sync();
      return {
        recordsTouched: out.recordsTouched,
        folders: out.folders.map((f) => ({ kind: f.kind, state: f.state })),
      };
    },
  };
}

function envSuffixFor(kind: FolderKind): string {
  if (kind === DRIVE_CORPUS) return "CORPUS";
  if (kind === TRUTH_OBJECTIVE) return "TRUTH_OBJECTIVE";
  if (kind === TRUTH_SUBJECTIVE) return "TRUTH_SUBJECTIVE";
  return "DIARY";
}

function labelFor(kind: FolderKind): string {
  if (kind === DRIVE_CORPUS) return "Google Drive";
  if (kind === TRUTH_OBJECTIVE) return "Truth (objective)";
  if (kind === TRUTH_SUBJECTIVE) return "Truth (subjective)";
  return "Diary";
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message.slice(0, 240) : "Unknown error";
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

function selectPrioritizedDriveFiles(items: DriveMemoryEntry[]): SelectedDriveFile[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const selected: SelectedDriveFile[] = [];
  for (const item of items) {
    if (item.isFolder) continue;
    const path = pathFor(item, byId);
    const selector = bestSelectorFor(item, path);
    if (!selector) continue;
    selected.push({
      ...item,
      selector,
      path,
      pathLabel: [...path, item.name].filter(Boolean).join(" / "),
    });
  }
  selected.sort((a, b) => {
    if (a.selector.priority !== b.selector.priority) {
      return a.selector.priority - b.selector.priority;
    }
    return a.pathLabel.localeCompare(b.pathLabel);
  });
  return selected;
}

function bestSelectorFor(
  item: DriveMemoryEntry,
  path: string[],
): DrivePrioritySelector | null {
  const matches = DRIVE_PRIORITY_SELECTORS.filter((selector) =>
    selectorMatches(selector, item, path),
  );
  if (matches.length === 0) return null;
  return matches.sort((a, b) => a.priority - b.priority)[0] ?? null;
}

function selectorMatches(
  selector: DrivePrioritySelector,
  item: DriveMemoryEntry,
  path: string[],
): boolean {
  const normalizedPath = path.map(normalizeDriveName).filter(Boolean);
  const normalizedBase = normalizeDriveName(stripExtension(item.name));
  if (selector.match.type === "name-or-folder") {
    const names = selector.match.names.map(normalizeDriveName);
    return (
      names.includes(normalizedBase) ||
      normalizedPath.some((segment) => names.includes(segment))
    );
  }
  const paths = selector.match.paths.map((p) => p.map(normalizeDriveName));
  if (selector.match.type === "descendants") {
    return paths.some((candidate) => pathContainsSequence(normalizedPath, candidate));
  }
  return paths.some((candidate) => pathEndsWith(normalizedPath, candidate));
}

function pathFor(
  item: DriveMemoryEntry,
  byId: Map<string, DriveMemoryEntry>,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let current = item.parents[0] ? byId.get(item.parents[0]) : undefined;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    out.unshift(current.name);
    current = current.parents[0] ? byId.get(current.parents[0]) : undefined;
  }
  return out;
}

function pathContainsSequence(path: string[], candidate: string[]): boolean {
  if (candidate.length === 0 || candidate.length > path.length) return false;
  for (let i = 0; i <= path.length - candidate.length; i++) {
    if (candidate.every((part, j) => path[i + j] === part)) return true;
  }
  return false;
}

function pathEndsWith(path: string[], candidate: string[]): boolean {
  if (candidate.length === 0 || candidate.length > path.length) return false;
  const start = path.length - candidate.length;
  return candidate.every((part, i) => path[start + i] === part);
}

function normalizeDriveName(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripExtension(name: string): string {
  return name.replace(/\.[a-z0-9]{1,8}$/i, "");
}
