import { useCallback, useEffect, useState } from "react";
import type {
  ApplicationRecord,
  CanonicalJob,
  JobDetail,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../../../../lib/api";
import { useApplyToJob } from "../../../../lib/hooks";
import { speak } from "../../../../lib/voice";
import {
  useCommand,
  type ActiveContextDescriptor,
} from "../../../command/context";

const POLL_INTERVAL_MS = 1_500;
const APPLY_RECORD_POLL_WINDOW_MS = 120_000;

/**
 * Renderer-scoped data hook for `JobRenderer`.
 *
 * Owns the three parallel reads (canonical job → JobDetail → application
 * record) and the application-record polling state machine, plus the
 * apply callback and command/active-context registration.
 *
 * The renderer file consumes this hook at the top of its component
 * and renders the same JSX as the pre-refactor file.
 */
export interface UseJobOptions {
  canonicalId: string;
  /** When the caller already had the canonical job in hand, skip the fetch. */
  job: CanonicalJob | null;
  /**
   * True immediately after an Apply click from another surface. The
   * backend creates the durable row after some prerequisite work, so
   * the renderer polls briefly even when the first record read is null.
   */
  expectApplicationRun: boolean;
}

export interface UseJobResult {
  state: Loadable<CanonicalJob>;
  detail: Loadable<JobDetail>;
  record: ApplicationRecord | null;
  recordPollUntil: number | null;
  busy: boolean;
  error: string | null;
  onApply: () => Promise<void>;
}

export function useJob({
  canonicalId,
  job,
  expectApplicationRun,
}: UseJobOptions): UseJobResult {
  const [state, setState] = useState<Loadable<CanonicalJob>>(
    job ? { state: "ok", value: job } : { state: "loading" },
  );
  const [detail, setDetail] = useState<Loadable<JobDetail>>({ state: "loading" });
  const [record, setRecord] = useState<ApplicationRecord | null>(null);
  const [recordPollUntil, setRecordPollUntil] = useState<number | null>(null);
  const { registerHandlers, registerActiveContext } = useCommand();
  const { applyToJob, busyById, errorById } = useApplyToJob();
  const busy = state.state === "ok" ? busyById.has(state.value.id) : false;
  const error =
    state.state === "ok" ? (errorById.get(state.value.id) ?? null) : null;

  // 1. Canonical job — either passed in, or looked up via /available.
  useEffect(() => {
    if (job) {
      setState({ state: "ok", value: job });
      return;
    }
    let cancelled = false;
    setState({ state: "loading" });
    void api.jobs
      .available()
      .then((v) => {
        if (cancelled) return;
        const match = v.jobs.find((jj) => jj.id === canonicalId);
        if (match) setState({ state: "ok", value: match });
        else
          setState({
            state: "error",
            message: "Job not found — it may have already been applied to.",
          });
      })
      .catch((e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setState({ state: "error", message, code });
      });
    return () => {
      cancelled = true;
    };
  }, [canonicalId, job]);

  // 2. JobDetail (description / responsibilities / requirements). Keyed
  //    off the canonical job's primary source — the per-provider id is
  //    what the existing detail route accepts.
  useEffect(() => {
    if (state.state !== "ok") return;
    const primary = state.value.sources[0];
    if (!primary) {
      setDetail({ state: "error", message: "Canonical job has no provider sighting." });
      return;
    }
    let cancelled = false;
    setDetail({ state: "loading" });
    void api.jobs
      .detail(primary.jobId)
      .then((v) => {
        if (!cancelled) setDetail({ state: "ok", value: v.job });
      })
      .catch((e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setDetail({ state: "error", message, code });
      });
    return () => {
      cancelled = true;
    };
  }, [state]);

  // 3. Application record — separate read so the detail surface knows
  //    whether the operator has already applied.
  const refreshRecord = useCallback(async () => {
    try {
      const v = await api.jobs.applicationRecords();
      const match = v.records.find((r) => r.canonicalJobId === canonicalId);
      setRecord(match ?? null);
      if (match && match.status !== "applying") {
        setRecordPollUntil(null);
      }
      return match ?? null;
    } catch {
      return null;
    }
  }, [canonicalId]);

  useEffect(() => {
    void refreshRecord();
  }, [refreshRecord]);

  useEffect(() => {
    if (!expectApplicationRun) return;
    setRecordPollUntil(Date.now() + APPLY_RECORD_POLL_WINDOW_MS);
  }, [expectApplicationRun, canonicalId]);

  // Poll while applying, and also during the short gap after an Apply
  // click but before the backend's durable row exists. Without this,
  // a rail Apply click can leave the Focus Panel on the static job
  // description until the long-running POST returns.
  useEffect(() => {
    const shouldPoll =
      record?.status === "applying" ||
      (recordPollUntil !== null && Date.now() < recordPollUntil);
    if (!shouldPoll) return;
    const tick = async () => {
      const next = await refreshRecord();
      if (!next && recordPollUntil !== null && Date.now() >= recordPollUntil) {
        setRecordPollUntil(null);
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), POLL_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [record?.status, recordPollUntil, refreshRecord]);

  const onApply = useCallback(async () => {
    if (state.state !== "ok") return;
    const j = state.value;
    setRecordPollUntil(Date.now() + APPLY_RECORD_POLL_WINDOW_MS);
    // The job is already focused (this renderer IS the Focus Panel
    // detail), so skip the re-focus side-effect the hook applies when
    // called from the rail.
    const next = await applyToJob(j, { openCenterWidget: false });
    if (next) {
      setRecord(next);
      if (next.status === "applied") {
        speak("Application submitted.");
      } else if (next.status === "failed") {
        speak("That failed.");
      } else if (
        next.status === "needs_user_action" ||
        next.status === "needs_user_review"
      ) {
        speak("Needs your input.");
      }
    } else {
      // applyToJob captured the failure into errorById; play the failure
      // ack so voice + visual stay in sync.
      setRecordPollUntil(null);
      speak("That failed.");
    }
    void refreshRecord();
  }, [state, applyToJob, refreshRecord]);

  // Expose `apply` as a command while this job is the active focus.
  useEffect(() => {
    if (state.state !== "ok") return;
    const unregister = registerHandlers({
      apply: () => onApply(),
    });
    return unregister;
  }, [registerHandlers, state.state, onApply]);

  // ADR-0015 active-context. Jobs don't expose an `onModify` channel
  // yet — there's no editable body to revise — but they DO publish a
  // descriptor so the orchestrator can route "apply to this" + future
  // "hide this" / "save this for later" without each new command
  // growing bespoke plumbing.
  useEffect(() => {
    if (state.state !== "ok") return;
    const unregister = registerActiveContext(() => {
      if (state.state !== "ok") return null;
      const j = state.value;
      const desc: ActiveContextDescriptor = {
        kind: "job",
        canonicalId: j.id,
        title: j.title,
        company: j.company,
        supports: ["apply"],
      };
      return desc;
    });
    return unregister;
  }, [registerActiveContext, state]);

  return {
    state,
    detail,
    record,
    recordPollUntil,
    busy,
    error,
    onApply,
  };
}
