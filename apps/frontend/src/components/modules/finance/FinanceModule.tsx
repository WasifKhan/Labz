import { useEffect, useState } from "react";
import type {
  BankAccount,
  BankingAccountsResponse,
  BankingSummaryResponse,
} from "@labz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";
import { isFocused, useFocus } from "../../focus/context";
import { useCommand } from "../../command/context";

/**
 * Finance rail module — glanceable balances + recent-purchase
 * summary. Clicking an account row opens the per-account focus
 * renderer (recent transactions live there). Money-movement is
 * §12-blocked at the architecture level; this module is read-only.
 */
export function FinanceModule() {
  const [summary, setSummary] = useState<Loadable<BankingSummaryResponse>>({
    state: "loading",
  });
  const [accounts, setAccounts] = useState<Loadable<BankingAccountsResponse>>({
    state: "loading",
  });
  const { focus, toggleFocus } = useFocus();
  const { registerEntries } = useCommand();

  useEffect(() => {
    let cancelled = false;
    void api.banking
      .summary()
      .then((v) => {
        if (!cancelled) setSummary({ state: "ok", value: v });
      })
      .catch((e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setSummary({ state: "error", message, code });
      });
    void api.banking
      .accounts()
      .then((v) => {
        if (!cancelled) setAccounts({ state: "ok", value: v });
      })
      .catch((e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setAccounts({ state: "error", message, code });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Surface accounts as `bank-account` entries so commands like
  // "show recent transactions" resolve to the first account.
  useEffect(() => {
    if (accounts.state !== "ok") return;
    return registerEntries(
      "bank-account",
      accounts.value.accounts.map((a) => ({
        id: a.id,
        label: `${a.displayName} ${a.kind} ${a.mask ?? ""}`.trim(),
      })),
    );
  }, [registerEntries, accounts]);

  return (
    <section className="rail-module" aria-label="Finance">
      <header className="rail-module-head">
        <h3>Finance</h3>
      </header>
      <div className="rail-module-body">
        <SummaryStrip state={summary} />
        <AccountList
          state={accounts}
          focus={focus}
          toggleFocus={toggleFocus}
        />
      </div>
    </section>
  );
}

function SummaryStrip({ state }: { state: Loadable<BankingSummaryResponse> }) {
  if (state.state === "loading") return <p className="muted">Loading…</p>;
  if (state.state === "error")
    return (
      <p className="error" role="alert">
        {state.message}
      </p>
    );
  const s = state.value.summary;
  if (!s) {
    const reason = state.value.health.lastErrorMessageSafe;
    return (
      <p className="muted">
        Banking not configured.
        {reason ? ` ${reason}` : ""}
      </p>
    );
  }
  return (
    <dl className="rail-module-summary">
      {s.debit ? (
        <>
          <dt>Chequing</dt>
          <dd>
            {(s.debit.balance.availableBalance ?? s.debit.balance.currentBalance ?? 0).toFixed(2)}{" "}
            {s.debit.balance.currency}
          </dd>
        </>
      ) : null}
      {s.credit ? (
        <>
          <dt>Credit</dt>
          <dd>
            {(s.credit.balance.outstandingDebt ?? 0).toFixed(2)}{" "}
            {s.credit.balance.currency} owed
          </dd>
        </>
      ) : null}
      {s.recentPurchases ? (
        <>
          <dt>Last {s.recentPurchases.windowDays}d</dt>
          <dd>
            {s.recentPurchases.count} purchases ·{" "}
            {s.recentPurchases.totalOutflow.toFixed(2)} {s.recentPurchases.currency}
          </dd>
        </>
      ) : null}
    </dl>
  );
}

function AccountList({
  state,
  focus,
  toggleFocus,
}: {
  state: Loadable<BankingAccountsResponse>;
  focus: ReturnType<typeof useFocus>["focus"];
  toggleFocus: ReturnType<typeof useFocus>["toggleFocus"];
}) {
  if (state.state !== "ok") return null;
  if (state.value.accounts.length === 0) return null;
  return (
    <ul className="rail-module-list">
      {state.value.accounts.map((a: BankAccount) => {
        const sel = { kind: "bank-account" as const, id: a.id, payload: a };
        return (
          <li key={a.id}>
            <button
              type="button"
              className={`rail-module-item ${
                isFocused(focus, sel) ? "active" : ""
              }`}
              onClick={() => toggleFocus(sel)}
            >
              <span className="rail-module-item-primary">{a.displayName}</span>
              <span className="rail-module-item-secondary">
                {a.kind}
                {a.mask ? ` · ••${a.mask}` : ""} · {a.currency}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
