import { useEffect, useState } from "react";
import type {
  BankAccount,
  BankingAccountsResponse,
  BankingTransactionsResponse,
} from "@labz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";

/**
 * Focus renderer for one bank account. Pulls the latest balance +
 * recent transactions for that account. The Finance rail module
 * passes the BankAccount in via `account` so we don't have to
 * re-fetch the account list; we still go to the backend for fresh
 * transactions.
 */
export function BankAccountRenderer({
  accountId,
  account,
}: {
  accountId: string;
  account: BankAccount | null;
}) {
  const [acct, setAcct] = useState<Loadable<BankAccount>>(
    account ? { state: "ok", value: account } : { state: "loading" },
  );
  const [txs, setTxs] = useState<Loadable<BankingTransactionsResponse>>({
    state: "loading",
  });

  useEffect(() => {
    let cancelled = false;
    if (!account) {
      void api.banking
        .accounts()
        .then((v: BankingAccountsResponse) => {
          if (cancelled) return;
          const match = v.accounts.find((a) => a.id === accountId);
          if (match) setAcct({ state: "ok", value: match });
          else
            setAcct({
              state: "error",
              message: "Account not found in the latest sync.",
            });
        })
        .catch((e) => {
          if (cancelled) return;
          const { message, code } = errorMessage(e);
          setAcct({ state: "error", message, code });
        });
    }
    void api.banking
      .recentTransactions()
      .then((v) => {
        if (!cancelled) setTxs({ state: "ok", value: v });
      })
      .catch((e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setTxs({ state: "error", message, code });
      });
    return () => {
      cancelled = true;
    };
  }, [accountId, account]);

  if (acct.state === "loading") {
    return <p className="muted body-msg">Loading account…</p>;
  }
  if (acct.state === "error") {
    return (
      <p className="error body-msg" role="alert">
        {acct.message}
      </p>
    );
  }
  const a = acct.value;
  const matching =
    txs.state === "ok" ? txs.value.transactions.filter((t) => t.accountId === a.id) : [];

  return (
    <article className="focus-bank">
      <header className="focus-bank-head">
        <h2>{a.displayName}</h2>
        <p className="muted">
          {a.institutionName} · {a.kind}
          {a.mask ? ` · ••${a.mask}` : ""} · {a.currency}
        </p>
      </header>
      <section aria-label="Recent transactions">
        <h3 className="focus-bank-sub">Recent transactions</h3>
        {txs.state === "loading" ? (
          <p className="muted body-msg">Loading…</p>
        ) : txs.state === "error" ? (
          <p className="error body-msg" role="alert">
            {txs.message}
          </p>
        ) : matching.length === 0 ? (
          <p className="muted">
            No transactions in the last {txs.value.windowDays} days.
          </p>
        ) : (
          <ul className="focus-bank-txs">
            {matching.slice(0, 20).map((t) => (
              <li key={t.transactionId}>
                <span className="focus-bank-tx-date">{t.date}</span>
                <span className="focus-bank-tx-name">{t.name}</span>
                <span
                  className={`focus-bank-tx-amount ${
                    t.amount < 0 ? "inflow" : "outflow"
                  }`}
                >
                  {t.amount < 0 ? "-" : ""}
                  {Math.abs(t.amount).toFixed(2)} {t.currency}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </article>
  );
}
