import { useCallback, useEffect, useMemo, useState } from "react";
import type { ApprovalRequest } from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../../lib/api";
import {
  isAdr0009ActionClass,
  resolveApprovalCard,
  type Adr0009ActionClass,
  type Adr0009ApprovalView,
  type Adr0009PayloadByActionClass,
} from "./approvalRegistry";
import { FIXTURE_APPROVALS } from "./fixtures";

/**
 * Unified approval inbox for every ADR-0009 mutation.
 *
 * Polls `GET /api/approvals/pending` and routes each pending approval
 * to the action-class-specific card. The card shows the canonical
 * mutation preview the corresponding `/prepare` endpoint produced;
 * the Grant button POSTs the approval id and nothing else.
 *
 * The backend still serializes the typed payload as a JSON string on
 * `ApprovalRequest.payloadPreview` for transport. The adapter below
 * is a minimal parse + cast through the canonical
 * `Adr0009PayloadByActionClass[actionClass]` type — no defensive
 * shape inference, no risk-class fallback.
 *
 * Dev mode (`?devApprovals=1`) merges the fixtures with whatever
 * pending approvals the backend reports, so the destructive cards
 * and the external-share card can be exercised end-to-end.
 */
export interface ApprovalInboxProps {
  /** Polling interval, ms. Defaults to 5000. */
  pollIntervalMs?: number;
}

type Decision = "grant" | "deny";

interface DecisionState {
  approvalId: string;
  decision: Decision;
}

export function ApprovalInbox({ pollIntervalMs = 5000 }: ApprovalInboxProps) {
  const devApprovals = useMemo(() => {
    if (typeof window === "undefined") return false;
    return new URLSearchParams(window.location.search).get("devApprovals") === "1";
  }, []);

  const [serverApprovals, setServerApprovals] = useState<Loadable<ApprovalRequest[]>>({
    state: "loading",
  });
  const [decided, setDecided] = useState<Map<string, DecisionState>>(new Map());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [fixturesLocal] = useState<Adr0009ApprovalView[]>(() =>
    devApprovals ? [...FIXTURE_APPROVALS] : [],
  );

  // Initial load + polling.
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const v = await api.approvals.pending();
        if (cancelled) return;
        setServerApprovals({ state: "ok", value: v.approvals });
      } catch (e) {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setServerApprovals({ state: "error", message, code });
      }
    }
    void load();
    const t = setInterval(load, pollIntervalMs);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [pollIntervalMs]);

  const adaptedFromServer: Adr0009ApprovalView[] = useMemo(() => {
    if (serverApprovals.state !== "ok") return [];
    const views: Adr0009ApprovalView[] = [];
    for (const a of serverApprovals.value) {
      const view = adaptServerApproval(a);
      if (view) views.push(view);
    }
    return views;
  }, [serverApprovals]);

  const allPending: Adr0009ApprovalView[] = useMemo(() => {
    // Server approvals first (real), then fixtures (clearly labeled).
    const seen = new Set<string>();
    const out: Adr0009ApprovalView[] = [];
    for (const v of adaptedFromServer) {
      if (decided.has(v.id)) continue;
      seen.add(v.id);
      out.push(v);
    }
    for (const v of fixturesLocal) {
      if (decided.has(v.id) || seen.has(v.id)) continue;
      out.push(v);
    }
    return out;
  }, [adaptedFromServer, fixturesLocal, decided]);

  const handleGrant = useCallback(
    async (approval: Adr0009ApprovalView) => {
      setBusyId(approval.id);
      const isFixture = fixturesLocal.some((f) => f.id === approval.id);
      try {
        if (!isFixture) {
          // Real approval: POST only the id + decision.
          await api.approvals.decide(approval.id, {
            decision: "grant",
            reason: "Approved from approval inbox",
          });
        }
        setDecided((m) => {
          const next = new Map(m);
          next.set(approval.id, { approvalId: approval.id, decision: "grant" });
          return next;
        });
      } catch (e) {
        const { message } = errorMessage(e);
        // Surface in the UI; deliberately do NOT console.log the body.
        setServerApprovals((prev) =>
          prev.state === "error"
            ? prev
            : { state: "error", message: `Grant failed: ${message}` },
        );
      } finally {
        setBusyId(null);
      }
    },
    [fixturesLocal],
  );

  const handleDeny = useCallback(
    async (approval: Adr0009ApprovalView) => {
      setBusyId(approval.id);
      const isFixture = fixturesLocal.some((f) => f.id === approval.id);
      try {
        if (!isFixture) {
          await api.approvals.decide(approval.id, {
            decision: "deny",
            reason: "Denied from approval inbox",
          });
        }
        setDecided((m) => {
          const next = new Map(m);
          next.set(approval.id, { approvalId: approval.id, decision: "deny" });
          return next;
        });
      } catch (e) {
        const { message } = errorMessage(e);
        setServerApprovals((prev) =>
          prev.state === "error"
            ? prev
            : { state: "error", message: `Deny failed: ${message}` },
        );
      } finally {
        setBusyId(null);
      }
    },
    [fixturesLocal],
  );

  return (
    <section className="approval-inbox" aria-label="Pending approvals">
      <header className="approval-inbox-head">
        <h2>Approval inbox</h2>
        <p className="muted">
          Every mutation surface routes here. Granting an approval
          POSTs only the approval id — the page never owns the
          mutation payload itself. ADR-0009.
        </p>
        {devApprovals ? (
          <p className="approval-inbox-dev">
            Dev mode (<code>?devApprovals=1</code>): fixture approvals
            are merged with live pending approvals. Granting a fixture
            never reaches the backend.
          </p>
        ) : null}
        {serverApprovals.state === "error" ? (
          <p className="error" role="alert">
            {serverApprovals.message}
          </p>
        ) : null}
      </header>

      {allPending.length === 0 ? (
        <p className="muted approval-inbox-empty">
          No pending approvals.
        </p>
      ) : (
        <ul className="approval-inbox-list" role="list">
          {allPending.map((a) => {
            const Card = resolveApprovalCard(a.actionClass);
            return (
              <li key={a.id}>
                <Card
                  approval={a}
                  onGrant={handleGrant}
                  onDeny={handleDeny}
                  busy={busyId === a.id}
                />
              </li>
            );
          })}
        </ul>
      )}

      {/* Decision audit trail in the operator's view — ephemeral. */}
      {decided.size > 0 ? (
        <details className="approval-inbox-decided">
          <summary>{decided.size} decided in this session</summary>
          <ul>
            {Array.from(decided.values()).map((d) => (
              <li key={d.approvalId}>
                <code>{d.approvalId.slice(0, 12)}…</code> ·{" "}
                <span
                  className={
                    d.decision === "grant" ? "approval-decided-grant" : "approval-decided-deny"
                  }
                >
                  {d.decision}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

/**
 * Adapts a canonical `ApprovalRequest` into the inbox's row view.
 *
 * The contract's `payloadPreview` field is a JSON-serialized string
 * of the canonical `Adr0009PayloadByActionClass[actionClass]` value
 * the matching `/prepare` endpoint emitted (ADR-0009 §3). The adapter
 * is intentionally minimal: parse JSON, narrow on `actionClass`,
 * cast through. If parsing fails or the action class isn't in the
 * inbox's catalog (e.g. `google.gmail.send.execute`, which the
 * GoogleWorkspace reply panel drives directly), return `null` so the
 * row is dropped rather than rendered with a guessed shape.
 *
 * GAP — `requiresFreshApproval` is derived from `riskClass === "high"`
 * because the canonical `ApprovalRequest` envelope does not carry a
 * dedicated "fresh / single-use" flag. ADR-0009 §2 makes the rule
 * unambiguous (every high-risk class is fresh), so the derivation is
 * faithful, but a future contract update should add the flag and the
 * derivation should go away here.
 */
function adaptServerApproval(a: ApprovalRequest): Adr0009ApprovalView | null {
  if (!isAdr0009ActionClass(a.actionClass)) return null;
  const cls: Adr0009ActionClass = a.actionClass;

  let payload: Adr0009PayloadByActionClass[Adr0009ActionClass];
  try {
    payload = JSON.parse(a.payloadPreview) as Adr0009PayloadByActionClass[Adr0009ActionClass];
  } catch {
    return null;
  }

  return {
    id: a.id,
    actionClass: cls,
    riskClass: a.riskClass,
    reversibility: a.reversibility,
    requiresFreshApproval: a.riskClass === "high",
    intent: a.intent,
    target: a.target,
    payload,
    createdAt: a.createdAt,
    expiresAt: a.expiresAt,
  };
}
