import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ApplicationRecord,
  DismissedJob,
  JobApplicationStatus,
  StandingDismissRule,
} from "@waz/contracts";

import { api, errorMessage } from "../../../lib/api";
import { JobApplyProgress } from "../../jobs/JobApplyProgress";
import { useFocus } from "../context";

/**
 * Focus-panel renderer for persistent Jobs history (ADR-0013).
 *
 * The compact rail only shows actionable new jobs. Everything Wasif
 * has acted on — applied, in-flight, failed, needs-review, dismissed
 * — lives here. The persistent state surface gives him one place to
 * audit prior decisions, restore "not interested" jobs that he wants
 * back in the active list, and inspect any application attempt that
 * needs follow-up.
 *
 * Sections:
 *   - Applied                — terminal positive (one-click ADR-0010).
 *   - In progress            — `applying` rows still on a poll loop.
 *   - Needs attention        — `needs_user_review` (missing prereq).
 *   - Failed                 — `failed` (operator may retry).
 *   - Not interested         — durable dismissals with Undo.
 *
 * Restore semantics (server-enforced): only canonical rows still
 * present in the canonical store AND not gated by an application
 * record can reappear in the active feed. We surface the server's
 * `reappearsInFeed` flag back to the operator so the action is honest.
 */
export function JobsHistoryRenderer() {
  const [records, setRecords] = useState<ApplicationRecord[]>([]);
  const [dismissals, setDismissals] = useState<DismissedJob[]>([]);
  const [rules, setRules] = useState<StandingDismissRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [restoringIds, setRestoringIds] = useState<Set<string>>(new Set());
  const [restoreNotice, setRestoreNotice] = useState<string | null>(null);
  const [rulePendingIds, setRulePendingIds] = useState<Set<string>>(new Set());
  const [ruleNotice, setRuleNotice] = useState<string | null>(null);
  const { setFocus } = useFocus();

  const reload = useCallback(async () => {
    setError(null);
    try {
      const [recRes, dismRes, ruleRes] = await Promise.all([
        api.jobs.applicationRecords(),
        api.jobs.dismissed(),
        api.jobs.standingRules(),
      ]);
      setRecords(recRes.records);
      setDismissals(dismRes.dismissals);
      setRules(ruleRes.rules);
    } catch (e) {
      const { message } = errorMessage(e);
      setError(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const onRestore = useCallback(async (dismissal: DismissedJob) => {
    const id = dismissal.canonicalJobId;
    setRestoringIds((prev) => new Set(prev).add(id));
    setRestoreNotice(null);
    try {
      const res = await api.jobs.restore(id);
      setDismissals((prev) => prev.filter((d) => d.canonicalJobId !== id));
      setRestoreNotice(
        res.reappearsInFeed
          ? `Restored "${dismissal.snapshot.title}". It can return to the active list when next discovered.`
          : `Removed the "not interested" flag on "${dismissal.snapshot.title}", but the posting is no longer available so it will not reappear automatically.`,
      );
    } catch (e) {
      const { message } = errorMessage(e);
      setError(`Restore failed: ${message}`);
    } finally {
      setRestoringIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }, []);

  const onBlockEmployer = useCallback(async (dismissal: DismissedJob) => {
    const company = dismissal.snapshot.company.trim();
    if (company.length === 0) return;
    const key = `block:${dismissal.id}`;
    setRulePendingIds((prev) => new Set(prev).add(key));
    setRuleNotice(null);
    try {
      const res = await api.jobs.createStandingRule({
        kind: "company",
        value: company,
        reason: dismissal.reason ?? null,
      });
      setRules((prev) =>
        prev.some((r) => r.id === res.rule.id) ? prev : [res.rule, ...prev],
      );
      setRuleNotice(
        res.created
          ? `Blocked all future jobs from ${res.rule.displayValue}. ${res.matchedActiveJobs} active row(s) hidden.`
          : `Already blocking ${res.rule.displayValue}.`,
      );
    } catch (e) {
      const { message } = errorMessage(e);
      setError(`Couldn't add standing rule: ${message}`);
    } finally {
      setRulePendingIds((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }, []);

  const onDeleteRule = useCallback(async (rule: StandingDismissRule) => {
    const key = `rule:${rule.id}`;
    setRulePendingIds((prev) => new Set(prev).add(key));
    setRuleNotice(null);
    try {
      await api.jobs.deleteStandingRule(rule.id);
      setRules((prev) => prev.filter((r) => r.id !== rule.id));
      setRuleNotice(
        `Removed rule "${rule.displayValue}". Matching jobs can reappear on the next refresh.`,
      );
    } catch (e) {
      const { message } = errorMessage(e);
      setError(`Couldn't remove rule: ${message}`);
    } finally {
      setRulePendingIds((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }, []);

  /**
   * Set of lowercased display values already covered by an active
   * `company` rule. Used to switch the per-row "Block" button to a
   * neutral "Blocked" state. The backend re-create is idempotent so a
   * close-but-not-exact spelling will still resolve correctly; this
   * is a render hint, not an authoritative match.
   */
  const blockedCompanyDisplays = useMemo(() => {
    const set = new Set<string>();
    for (const r of rules) {
      if (r.kind === "company") set.add(r.displayValue.trim().toLowerCase());
    }
    return set;
  }, [rules]);

  const grouped = useMemo(() => groupRecords(records), [records]);

  if (loading) {
    return <p className="muted body-msg">Loading Jobs history…</p>;
  }

  return (
    <article className="focus-jobs-history" aria-label="Jobs history">
      <header className="focus-jobs-history-head">
        <h2>Jobs history</h2>
        <p className="muted focus-jobs-history-sub">
          Persistent state for every job Wasif has applied to or dismissed.
        </p>
      </header>

      {error ? (
        <p className="error body-msg" role="alert">
          {error}
        </p>
      ) : null}
      {restoreNotice ? (
        <p className="muted body-msg" role="status">
          {restoreNotice}
        </p>
      ) : null}
      {ruleNotice ? (
        <p className="muted body-msg" role="status">
          {ruleNotice}
        </p>
      ) : null}

      <RecordSection
        title="Applied"
        empty="Nothing applied yet."
        records={grouped.applied}
        onOpenJob={(canonicalId) => setFocus({ kind: "job", id: canonicalId })}
      />
      {grouped.applying.length > 0 ? (
        <RecordSection
          title="In progress"
          empty=""
          records={grouped.applying}
          onOpenJob={(canonicalId) => setFocus({ kind: "job", id: canonicalId })}
        />
      ) : null}
      <RecordSection
        title="Needs attention"
        empty="Nothing waiting on Wasif."
        records={grouped.needsReview}
        onOpenJob={(canonicalId) => setFocus({ kind: "job", id: canonicalId })}
      />
      <RecordSection
        title="Failed"
        empty="No failed attempts."
        records={grouped.failed}
        onOpenJob={(canonicalId) => setFocus({ kind: "job", id: canonicalId })}
      />

      <DismissedSection
        dismissals={dismissals}
        restoringIds={restoringIds}
        rulePendingIds={rulePendingIds}
        blockedCompanyDisplays={blockedCompanyDisplays}
        onRestore={onRestore}
        onBlockEmployer={onBlockEmployer}
        onOpenJob={(canonicalId) => setFocus({ kind: "job", id: canonicalId })}
      />

      <StandingRulesSection
        rules={rules}
        rulePendingIds={rulePendingIds}
        onDelete={onDeleteRule}
      />
    </article>
  );
}

interface GroupedRecords {
  applied: ApplicationRecord[];
  applying: ApplicationRecord[];
  needsReview: ApplicationRecord[];
  failed: ApplicationRecord[];
}

function groupRecords(records: ApplicationRecord[]): GroupedRecords {
  const applied: ApplicationRecord[] = [];
  const applying: ApplicationRecord[] = [];
  const needsReview: ApplicationRecord[] = [];
  const failed: ApplicationRecord[] = [];
  for (const r of records) {
    switch (r.status) {
      case "applied":
        applied.push(r);
        break;
      case "applying":
        applying.push(r);
        break;
      case "needs_user_review":
      case "needs_user_action":
        // Group both "needs *" rows under the same review bucket; the
        // row body shows the specific blocker (missing field vs. CAPTCHA
        // / login wall) via its statusReason and progress trail.
        needsReview.push(r);
        break;
      case "failed":
        failed.push(r);
        break;
      // skipped_duplicate / available — never surfaced here.
    }
  }
  return { applied, applying, needsReview, failed };
}

interface RecordSectionProps {
  title: string;
  empty: string;
  records: ApplicationRecord[];
  onOpenJob: (canonicalId: string) => void;
}

function RecordSection({
  title,
  empty,
  records,
  onOpenJob,
}: RecordSectionProps) {
  if (records.length === 0 && empty === "") return null;
  return (
    <section className="focus-jobs-history-section" aria-label={title}>
      <header className="focus-jobs-history-section-head">
        <h3>{title}</h3>
        <span className="muted">{records.length}</span>
      </header>
      {records.length === 0 ? (
        <p className="muted body-msg">{empty}</p>
      ) : (
        <ul className="focus-jobs-history-list">
          {records.map((r) => (
            <li key={r.id}>
              <RecordRow
                record={r}
                onOpen={() => onOpenJob(r.canonicalJobId)}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RecordRow({
  record,
  onOpen,
}: {
  record: ApplicationRecord;
  onOpen: () => void;
}) {
  const job = record.canonicalJob;
  const status: JobApplicationStatus = record.status;
  return (
    <div className="focus-jobs-history-row">
      <button
        type="button"
        className="focus-jobs-history-row-open"
        onClick={onOpen}
        aria-label={`Open ${job.title} at ${job.company}`}
      >
        <div className="focus-jobs-history-row-title">{job.title}</div>
        <div className="focus-jobs-history-row-meta muted">
          <span>{job.company || "Company unavailable"}</span>
          {job.location ? <> · <span>{job.location}</span></> : null}
          <> · <span>{relative(record.updatedAt)}</span></>
        </div>
      </button>
      <div className="focus-jobs-history-row-status">
        <JobApplyProgress
          status={status}
          steps={record.progressSteps}
          reason={record.statusReason}
          compact
        />
      </div>
    </div>
  );
}

interface DismissedSectionProps {
  dismissals: DismissedJob[];
  restoringIds: Set<string>;
  rulePendingIds: Set<string>;
  blockedCompanyDisplays: Set<string>;
  onRestore: (d: DismissedJob) => void;
  onBlockEmployer: (d: DismissedJob) => void;
  onOpenJob: (canonicalId: string) => void;
}

function DismissedSection({
  dismissals,
  restoringIds,
  rulePendingIds,
  blockedCompanyDisplays,
  onRestore,
  onBlockEmployer,
  onOpenJob,
}: DismissedSectionProps) {
  return (
    <section
      className="focus-jobs-history-section"
      aria-label="Not interested"
    >
      <header className="focus-jobs-history-section-head">
        <h3>Not interested</h3>
        <span className="muted">{dismissals.length}</span>
      </header>
      {dismissals.length === 0 ? (
        <p className="muted body-msg">
          No dismissed jobs. Use the × on any job to add one here.
        </p>
      ) : (
        <ul className="focus-jobs-history-list">
          {dismissals.map((d) => {
            const canonicalStillPresent = d.canonicalJob !== null;
            const hasCompany = d.snapshot.company.trim().length > 0;
            const blockKey = `block:${d.id}`;
            const isBlockPending = rulePendingIds.has(blockKey);
            const alreadyBlocked =
              hasCompany &&
              blockedCompanyDisplays.has(
                d.snapshot.company.trim().toLowerCase(),
              );
            return (
              <li key={d.id}>
                <div className="focus-jobs-history-row">
                  <button
                    type="button"
                    className="focus-jobs-history-row-open"
                    onClick={() =>
                      canonicalStillPresent
                        ? onOpenJob(d.canonicalJobId)
                        : undefined
                    }
                    disabled={!canonicalStillPresent}
                    aria-label={`${d.snapshot.title} at ${d.snapshot.company}${
                      canonicalStillPresent ? "" : " (no longer available)"
                    }`}
                  >
                    <div className="focus-jobs-history-row-title">
                      {d.snapshot.title}
                    </div>
                    <div className="focus-jobs-history-row-meta muted">
                      <span>{d.snapshot.company || "Company unavailable"}</span>
                      {d.snapshot.location ? (
                        <> · <span>{d.snapshot.location}</span></>
                      ) : null}
                      <> · <span>dismissed {relative(d.dismissedAt)}</span></>
                      {!canonicalStillPresent ? (
                        <> · <span>no longer available</span></>
                      ) : null}
                    </div>
                    {d.reason ? (
                      <p className="focus-jobs-history-row-reason muted">
                        {d.reason}
                      </p>
                    ) : null}
                  </button>
                  <div className="focus-jobs-history-row-actions">
                    {hasCompany ? (
                      <button
                        type="button"
                        className="card-action small"
                        onClick={() => onBlockEmployer(d)}
                        disabled={isBlockPending || alreadyBlocked}
                        aria-label={
                          alreadyBlocked
                            ? `${d.snapshot.company} is already blocked by a standing rule`
                            : `Block all future jobs from ${d.snapshot.company}`
                        }
                        title={
                          alreadyBlocked
                            ? "Already blocked by a standing rule"
                            : `Block all from ${d.snapshot.company}`
                        }
                      >
                        {alreadyBlocked
                          ? "Blocked"
                          : isBlockPending
                            ? "Blocking…"
                            : "Block all"}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="card-action small"
                      onClick={() => onRestore(d)}
                      disabled={restoringIds.has(d.canonicalJobId)}
                      aria-label={`Undo dismissal of ${d.snapshot.title}`}
                    >
                      {restoringIds.has(d.canonicalJobId) ? "Undoing…" : "Undo"}
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

interface StandingRulesSectionProps {
  rules: StandingDismissRule[];
  rulePendingIds: Set<string>;
  onDelete: (rule: StandingDismissRule) => void;
}

function StandingRulesSection({
  rules,
  rulePendingIds,
  onDelete,
}: StandingRulesSectionProps) {
  return (
    <section
      className="focus-jobs-history-section"
      aria-label="Standing rules"
    >
      <header className="focus-jobs-history-section-head">
        <h3>Standing rules</h3>
        <span className="muted">{rules.length}</span>
      </header>
      {rules.length === 0 ? (
        <p className="muted body-msg">
          No standing rules. Block an employer from any dismissed job to add one here.
        </p>
      ) : (
        <ul className="focus-jobs-history-list">
          {rules.map((r) => {
            const key = `rule:${r.id}`;
            const pending = rulePendingIds.has(key);
            return (
              <li key={r.id}>
                <div className="focus-jobs-history-row">
                  <div className="focus-jobs-history-row-open" aria-disabled>
                    <div className="focus-jobs-history-row-title">
                      {labelForRule(r)}
                    </div>
                    <div className="focus-jobs-history-row-meta muted">
                      <span>created {relative(r.createdAt)}</span>
                      {r.reason ? (
                        <> · <span>{r.reason}</span></>
                      ) : null}
                    </div>
                  </div>
                  <div className="focus-jobs-history-row-actions">
                    <button
                      type="button"
                      className="card-action small"
                      onClick={() => onDelete(r)}
                      disabled={pending}
                      aria-label={`Remove standing rule for ${r.displayValue}`}
                    >
                      {pending ? "Removing…" : "Remove"}
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function labelForRule(r: StandingDismissRule): string {
  if (r.kind === "company") return `Block all from ${r.displayValue}`;
  return `Rule: ${r.kind} = ${r.displayValue}`;
}

function relative(iso: string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return iso;
  const deltaSec = Math.max(0, (Date.now() - t) / 1000);
  if (deltaSec < 60) return "just now";
  if (deltaSec < 3600) return `${Math.floor(deltaSec / 60)}m ago`;
  if (deltaSec < 86400) return `${Math.floor(deltaSec / 3600)}h ago`;
  return `${Math.floor(deltaSec / 86400)}d ago`;
}
