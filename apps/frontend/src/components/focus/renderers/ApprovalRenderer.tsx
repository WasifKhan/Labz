import { useEffect, useState } from "react";
import type { ApprovalRequest } from "@labz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";
import { useFocus } from "../context";

/**
 * Focus renderer for a pending approval. The inbox rail surfaces a
 * compact card; clicking it brings the full payload preview here so
 * the operator can decide with full context. Grant / Deny dispatch
 * back to the approvals API.
 */
export function ApprovalRenderer({
  approvalId,
  approval,
}: {
  approvalId: string;
  approval: ApprovalRequest | null;
}) {
  const [state, setState] = useState<Loadable<ApprovalRequest>>(
    approval ? { state: "ok", value: approval } : { state: "loading" },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { clearFocus } = useFocus();

  useEffect(() => {
    if (approval) {
      setState({ state: "ok", value: approval });
      return;
    }
    let cancelled = false;
    setState({ state: "loading" });
    void api.approvals
      .list()
      .then((v) => {
        if (cancelled) return;
        const match = v.approvals.find((a) => a.id === approvalId);
        if (match) setState({ state: "ok", value: match });
        else
          setState({
            state: "error",
            message: "Approval not found — it may have been decided or expired.",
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
  }, [approvalId, approval]);

  if (state.state === "loading") {
    return <p className="muted body-msg">Loading approval…</p>;
  }
  if (state.state === "error") {
    return (
      <p className="error body-msg" role="alert">
        {state.message}
      </p>
    );
  }
  const a = state.value;

  const decide = async (decision: "grant" | "deny") => {
    setBusy(true);
    setError(null);
    try {
      await api.approvals.decide(a.id, { decision });
      clearFocus();
    } catch (e) {
      setError(errorMessage(e).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="focus-approval">
      <header className="focus-approval-head">
        <h2>{a.intent}</h2>
        <p className="muted">
          {a.actionClass} · {a.riskClass}-risk · {a.reversibility}
        </p>
      </header>
      <p className="muted">Target: {a.target}</p>
      <pre className="focus-approval-payload">{a.payloadPreview}</pre>
      {error ? (
        <p className="error body-msg" role="alert">
          {error}
        </p>
      ) : null}
      <footer className="focus-approval-actions">
        <button
          type="button"
          className="card-action primary"
          disabled={busy || a.state !== "pending"}
          onClick={() => decide("grant")}
        >
          Grant
        </button>
        <button
          type="button"
          className="card-action ghost"
          disabled={busy || a.state !== "pending"}
          onClick={() => decide("deny")}
        >
          Deny
        </button>
        {a.state !== "pending" ? (
          <span className="muted">Already {a.state}.</span>
        ) : null}
      </footer>
    </article>
  );
}
