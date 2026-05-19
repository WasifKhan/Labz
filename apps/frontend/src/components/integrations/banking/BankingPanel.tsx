import { useEffect, useState } from "react";
import type {
  AccountBalance,
  BankAccount,
  BankingSummary,
  BankingSummaryResponse,
} from "@labz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";
import { formatRelative } from "../../../lib/util";

/**
 * Banking panel — single compact `labz-panel` card matching the
 * grid-layout home page (ADR-0007). Surfaces:
 *
 *   - debit / chequing available balance
 *   - credit card outstanding debt + limit
 *   - recent purchases summary (count + total + most recent items)
 *   - last-updated timestamp
 *
 * Read-only by architecture (ADR-0008 + root CLAUDE.md §12). There
 * are no Pay / Transfer buttons here and never will be without a
 * new ADR.
 */
export function BankingPanel() {
  const [summary, setSummary] = useState<Loadable<BankingSummaryResponse>>({
    state: "loading",
  });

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
    return () => {
      cancelled = true;
    };
  }, []);

  const state = panelState(summary);
  const institutionName = resolveInstitutionName(summary);
  const subtitle = panelSubtitle(summary, institutionName);

  return (
    <article
      className={`labz-panel labz-panel-${state}`}
      aria-label={`${institutionName} banking`}
    >
      <header className="labz-panel-head">
        <h3>Banking</h3>
        {subtitle ? <span className="labz-panel-sub">{subtitle}</span> : null}
        <span
          className={`labz-panel-dot labz-panel-dot-${state}`}
          aria-hidden="true"
        />
      </header>
      <div className="labz-panel-body">
        <BankingBody data={summary} />
      </div>
    </article>
  );
}

function BankingBody({ data }: { data: Loadable<BankingSummaryResponse> }) {
  if (data.state === "loading") return <Skeleton lines={3} />;
  if (data.state === "error") return <BodyError message={data.message} />;
  const { summary, health } = data.value;

  if (health.configuration !== "ready") {
    return (
      <p className="muted body-msg" role="status">
        {health.lastErrorMessageSafe ??
          "Banking provider not configured. Set BANKING_PROVIDER in .env."}
      </p>
    );
  }
  if (!summary) {
    return (
      <p className="muted body-msg" role="status">
        Banking is configured, but no accounts are linked yet. See
        <code> docs/integrations/banking-setup.md</code>.
      </p>
    );
  }
  const isMock = health.provider === "mock";
  return (
    <div className="banking-grid">
      {isMock ? (
        <p className="banking-mock-warning" role="status">
          ⚠ Test-mode data — not real banking.
        </p>
      ) : null}
      <BankingRow
        label="Chequing avail."
        primary={
          summary.debit
            ? formatBalance(
                summary.debit.balance.availableBalance ??
                  summary.debit.balance.currentBalance,
                summary.debit.balance.currency,
              )
            : "—"
        }
        secondary={debitSubtitle(summary)}
      />
      <BankingRow
        label="Credit owed"
        primary={
          summary.credit
            ? formatBalance(
                summary.credit.balance.outstandingDebt,
                summary.credit.balance.currency,
              )
            : "—"
        }
        secondary={creditSubtitle(summary)}
      />
      <BankingRow
        label={`Spend · ${summary.recentPurchases?.windowDays ?? 0}d`}
        primary={
          summary.recentPurchases && summary.recentPurchases.count > 0
            ? formatBalance(
                summary.recentPurchases.totalOutflow,
                summary.recentPurchases.currency,
              )
            : "—"
        }
        secondary={
          summary.recentPurchases && summary.recentPurchases.count > 0
            ? `${summary.recentPurchases.count} purchase${
                summary.recentPurchases.count === 1 ? "" : "s"
              }`
            : "No recent purchases."
        }
      />
      {summary.recentPurchases && summary.recentPurchases.items.length > 0 ? (
        <details className="banking-purchase-detail">
          <summary>Recent items</summary>
          <ul className="snippet-list compact" aria-label="Recent purchases">
            {summary.recentPurchases.items.map((it) => (
              <li key={it.transactionId} className="snippet-row">
                <div className="snippet-main">
                  <p className="snippet-primary">{it.name}</p>
                  <p className="snippet-secondary muted">{it.date}</p>
                </div>
                <span className="snippet-meta">
                  {formatBalance(it.amount, it.currency)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <p className="banking-foot muted">
        Updated {formatRelative(summary.asOf)}
        {health.lastErrorType !== "none" && health.lastErrorMessageSafe
          ? ` · ${health.lastErrorMessageSafe}`
          : ""}
      </p>
    </div>
  );
}

function BankingRow({
  label,
  primary,
  secondary,
}: {
  label: string;
  primary: string;
  secondary: string | null;
}) {
  return (
    <div className="banking-row">
      <span className="banking-label">{label}</span>
      <span className="banking-primary">{primary}</span>
      {secondary ? (
        <span className="banking-secondary muted">{secondary}</span>
      ) : null}
    </div>
  );
}

type PanelStateLocal =
  | "loading"
  | "ready"
  | "disconnected"
  | "error"
  | "scope-missing";

function panelState(
  data: Loadable<BankingSummaryResponse>,
): PanelStateLocal {
  if (data.state === "loading") return "loading";
  if (data.state === "error") return "error";
  const { health } = data.value;
  if (
    health.configuration === "not-configured" ||
    health.configuration === "missing-token"
  ) {
    return "disconnected";
  }
  if (!health.authenticated) return "error";
  return "ready";
}

function panelSubtitle(
  data: Loadable<BankingSummaryResponse>,
  institutionName: string,
): string {
  if (data.state === "loading") return `${institutionName} · loading…`;
  if (data.state === "error") return `${institutionName} · backend error`;
  const { health } = data.value;
  if (health.provider === "mock") return `${institutionName} · test mode`;
  return `${institutionName} · read-only`;
}

function resolveInstitutionName(
  data: Loadable<BankingSummaryResponse>,
): string {
  if (data.state === "ok" && data.value.summary) {
    return data.value.summary.institutionName;
  }
  return "CIBC";
}

function debitSubtitle(summary: BankingSummary): string | null {
  if (!summary.debit) return "No chequing account linked.";
  const a = summary.debit.account;
  return `${a.accountName}${a.mask ? ` •• ${a.mask}` : ""}`;
}

function creditSubtitle(summary: BankingSummary): string | null {
  if (!summary.credit) return "No credit card linked.";
  const a = summary.credit.account;
  const b = summary.credit.balance;
  if (b.creditLimit != null) {
    return `${a.accountName}${a.mask ? ` •• ${a.mask}` : ""} · limit ${formatBalance(
      b.creditLimit,
      b.currency,
    )}`;
  }
  return `${a.accountName}${a.mask ? ` •• ${a.mask}` : ""}`;
}

function formatBalance(value: number | null, currency: string): string {
  if (value == null) return "—";
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      currencyDisplay: "symbol",
    }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

function Skeleton({ lines }: { lines: number }) {
  return (
    <ul className="skeleton" aria-hidden="true">
      {Array.from({ length: lines }).map((_, i) => (
        <li key={i} className="skeleton-line" />
      ))}
    </ul>
  );
}

function BodyError({ message }: { message: string }) {
  return (
    <p className="error body-msg" role="alert">
      {message}
    </p>
  );
}

export type { BankAccount, AccountBalance };
