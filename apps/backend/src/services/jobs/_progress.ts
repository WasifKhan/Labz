import type {
  ApplicationProgressStage,
  ApplicationProgressStep,
} from "@waz/contracts";

/**
 * Build the in-flight progress trail recorded against an apply attempt.
 * Order mirrors the operator-facing copy. The "submitting" stage is
 * still `active` here; `completeProgress` / `failProgress` close it
 * out once the synchronous submit lands.
 */
export function buildSeededProgress(): ApplicationProgressStep[] {
  const now = new Date().toISOString();
  const STAGES: { stage: ApplicationProgressStage; label: string }[] = [
    { stage: "preparing", label: "Opening application" },
    { stage: "resolving_resume", label: "Attaching resume" },
    { stage: "packaging", label: "Filling form" },
    { stage: "submitting", label: "Sending application" },
  ];
  return STAGES.map((s, i) => ({
    stage: s.stage,
    label: s.label,
    status: i < STAGES.length - 1 ? "done" : "active",
    at: now,
  }));
}

export function completeProgress(
  prior: ApplicationProgressStep[],
  note: string,
): ApplicationProgressStep[] {
  const now = new Date().toISOString();
  const next = prior.map((s) =>
    s.status === "active" ? { ...s, status: "done" as const, at: now } : s,
  );
  next.push({
    stage: "submitted",
    label: "Application submitted",
    status: "done",
    at: now,
    note,
  });
  return next;
}

export function failProgress(
  prior: ApplicationProgressStep[],
  reason: string,
): ApplicationProgressStep[] {
  const now = new Date().toISOString();
  const next = prior.map((s) =>
    s.status === "active" ? { ...s, status: "failed" as const, at: now } : s,
  );
  next.push({
    stage: "failed",
    label: "Application failed",
    status: "failed",
    at: now,
    note: reason,
  });
  return next;
}

export function buildNeedsReviewProgress(
  missing: string[],
  prior: ApplicationProgressStep[],
): ApplicationProgressStep[] {
  const now = new Date().toISOString();
  const head: ApplicationProgressStep[] =
    prior.length > 0
      ? prior
      : [
          {
            stage: "preparing",
            label: "Opening application",
            status: "done",
            at: now,
          },
        ];
  return [
    ...head,
    {
      stage: "needs_review",
      label: "Needs review",
      status: "uncertain",
      at: now,
      note: `Missing: ${missing.join(", ")}.`,
    },
  ];
}
