import type { BankAccountKind, BankTransaction } from "@labz/contracts";

import type {
  BankingProvider,
  BankingProviderBaseConfig,
  ProviderAccount,
  ProviderAccountsResult,
  ProviderBalancesResult,
  ProviderTransactionsResult,
} from "./types.js";

/**
 * Plaid banking provider (CIBC via ADR-0008).
 *
 * Reads only. We intentionally use the raw REST API over a Plaid
 * SDK so the provider:
 *   1. Has a *small* surface — only the four read endpoints below
 *      can ever be reached by `BankingService`.
 *   2. Does not transitively pull in Plaid's transfer / payment-
 *      initiation modules. Those endpoints are not referenced here;
 *      money movement is hard-blocked at the architecture level.
 *
 * Endpoints used (all are POST <host>/<path> with JSON body
 * { client_id, secret, access_token, ... }):
 *
 *   POST /accounts/get             — account list + last-cached balances
 *   POST /accounts/balance/get     — fresh balances
 *   POST /transactions/get         — transactions in [start_date, end_date]
 *   POST /liabilities/get          — credit-card limit / last statement
 *
 * No write endpoints — no /transfer/*, no /payment_initiation/*,
 * no /sandbox/* — are imported or referenced from this file.
 *
 * Failure model: each method throws on upstream failure or shape
 * drift; the service layer maps that into a degraded `BankingHealth`
 * record. Tokens never appear in thrown messages.
 */
export interface PlaidProviderConfig extends BankingProviderBaseConfig {
  clientId: string;
  clientSecret: string;
  /** sandbox | development | production. */
  environment: "sandbox" | "development" | "production";
  accessToken: string;
}

export class PlaidProvider implements BankingProvider {
  readonly id = "plaid" as const;
  readonly displayName = "Plaid";

  constructor(private readonly cfg: PlaidProviderConfig) {}

  private host(): string {
    return `https://${this.cfg.environment}.plaid.com`;
  }

  async describeState(): Promise<{ ok: boolean; note: string }> {
    return {
      ok: true,
      note: `Plaid configured for ${this.cfg.environment}. Read-only surfaces only.`,
    };
  }

  async getAccounts(): Promise<ProviderAccountsResult> {
    const data = await this.post<PlaidAccountsResponse>("/accounts/get", {});
    const accounts = (data.accounts ?? [])
      .map((a) => toProviderAccount(a, this.cfg.institutionName))
      .filter((a): a is ProviderAccount => a !== null);
    const filtered = applyFilter(accounts, this.cfg.accountFilter);
    return {
      accounts: filtered,
      fetchNote: `plaid:accounts/get returned ${accounts.length} accounts (after filter: ${filtered.length}).`,
    };
  }

  async getBalances(
    accounts: ProviderAccount[],
  ): Promise<ProviderBalancesResult> {
    const allowed = new Set(accounts.map((a) => a.id));
    // /accounts/balance/get returns fresh balances for the linked item.
    const balanceData = await this.post<PlaidAccountsResponse>(
      "/accounts/balance/get",
      {},
    );
    // Best-effort: pull liability info to enrich credit-card balances
    // with credit limit and outstanding-debt fields. Plaid returns 400
    // when the item has no liability products; tolerate that gracefully.
    let liabilityMap = new Map<string, PlaidCreditLiability>();
    try {
      const liabData = await this.post<PlaidLiabilitiesResponse>(
        "/liabilities/get",
        {},
      );
      for (const c of liabData.liabilities?.credit ?? []) {
        if (c.account_id) liabilityMap.set(c.account_id, c);
      }
    } catch {
      liabilityMap = new Map();
    }
    const now = new Date().toISOString();
    const balances = (balanceData.accounts ?? [])
      .filter((a) => allowed.has(a.account_id ?? ""))
      .map((a) => {
        const liab = a.account_id ? liabilityMap.get(a.account_id) : undefined;
        const isCredit = (a.type ?? "").toLowerCase() === "credit";
        const current = a.balances?.current ?? null;
        const limit = a.balances?.limit ?? liab?.aprs?.[0] ? a.balances?.limit ?? null : a.balances?.limit ?? null;
        // For credit accounts Plaid reports `current` as the
        // outstanding balance owed. We expose it as positive in
        // `outstandingDebt` so the UI never has to negate.
        return {
          accountId: a.account_id ?? "",
          availableBalance: a.balances?.available ?? null,
          currentBalance: current,
          creditLimit: isCredit ? a.balances?.limit ?? null : null,
          outstandingDebt: isCredit && current !== null ? Math.abs(current) : null,
          currency: a.balances?.iso_currency_code ?? a.balances?.unofficial_currency_code ?? "CAD",
          asOf: now,
        };
      });
    return {
      balances,
      fetchNote: `plaid:accounts/balance/get returned ${balances.length} balances; liabilities ${liabilityMap.size} record(s).`,
    };
  }

  async getRecentTransactions(
    accounts: ProviderAccount[],
    windowDays: number,
  ): Promise<ProviderTransactionsResult> {
    const allowed = new Set(accounts.map((a) => a.id));
    const days = Math.min(Math.max(Math.trunc(windowDays), 1), 90);
    const end = new Date();
    const start = new Date(end.getTime() - days * 24 * 60 * 60 * 1000);
    const startStr = isoDate(start);
    const endStr = isoDate(end);
    const data = await this.post<PlaidTransactionsResponse>(
      "/transactions/get",
      {
        start_date: startStr,
        end_date: endStr,
        options: { count: 100 },
      },
    );
    const txns: BankTransaction[] = (data.transactions ?? [])
      .filter((t) => allowed.has(t.account_id ?? ""))
      .map((t) => ({
        accountId: t.account_id ?? "",
        transactionId: t.transaction_id ?? "",
        name: t.merchant_name?.toString() ?? t.name?.toString() ?? "—",
        amount: typeof t.amount === "number" ? t.amount : 0,
        currency:
          t.iso_currency_code?.toString() ??
          t.unofficial_currency_code?.toString() ??
          "CAD",
        date: t.date?.toString() ?? endStr,
        pending: Boolean(t.pending),
        category: Array.isArray(t.category) && t.category.length > 0
          ? t.category[0] ?? null
          : null,
      }));
    return {
      transactions: txns,
      fetchNote: `plaid:transactions/get ${startStr}..${endStr} returned ${txns.length} transactions (filtered).`,
    };
  }

  // ---- HTTP ----------------------------------------------------------

  private async post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const f = this.cfg.fetchImpl ?? fetch;
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), this.cfg.timeoutMs);
    try {
      const res = await f(`${this.host()}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "labz-banking/0.0",
        },
        body: JSON.stringify({
          client_id: this.cfg.clientId,
          secret: this.cfg.clientSecret,
          access_token: this.cfg.accessToken,
          ...body,
        }),
        signal: ac.signal,
      });
      if (!res.ok) {
        // Read the body so we can capture a sanitized error_code
        // (never the full message — Plaid sometimes echoes the
        // request). Drop the access token if present.
        let code = "unknown";
        try {
          const errBody = (await res.json()) as { error_code?: string };
          if (errBody?.error_code) code = String(errBody.error_code);
        } catch {
          // ignore
        }
        throw new Error(`plaid:${path} HTTP ${res.status} (${code})`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(t);
    }
  }
}

// ---- Plaid response shapes (narrow, hand-typed) -----------------------

interface PlaidAccountsResponse {
  accounts?: PlaidAccount[];
  item?: { item_id?: string; institution_id?: string };
}

interface PlaidAccount {
  account_id?: string;
  name?: string;
  mask?: string | null;
  type?: string;
  subtype?: string | null;
  balances?: {
    available?: number | null;
    current?: number | null;
    limit?: number | null;
    iso_currency_code?: string | null;
    unofficial_currency_code?: string | null;
  };
}

interface PlaidLiabilitiesResponse {
  liabilities?: {
    credit?: PlaidCreditLiability[];
  };
}
interface PlaidCreditLiability {
  account_id?: string;
  aprs?: Array<{ apr_percentage?: number }>;
  last_statement_balance?: number;
  minimum_payment_amount?: number;
  next_payment_due_date?: string;
}

interface PlaidTransactionsResponse {
  transactions?: PlaidTransaction[];
  total_transactions?: number;
}
interface PlaidTransaction {
  account_id?: string;
  transaction_id?: string;
  name?: string;
  merchant_name?: string;
  amount?: number;
  iso_currency_code?: string;
  unofficial_currency_code?: string;
  date?: string;
  pending?: boolean;
  category?: string[];
}

// ---- Mapping helpers --------------------------------------------------

export function plaidSubtypeToKind(
  type: string | undefined,
  subtype: string | null | undefined,
): BankAccountKind {
  const t = (type ?? "").toLowerCase();
  const s = (subtype ?? "").toLowerCase();
  if (t === "credit" || s === "credit card") return "credit-card";
  if (t === "loan") return "loan";
  if (t === "investment" || t === "brokerage") return "investment";
  if (t === "depository") {
    if (s === "savings") return "savings";
    return "chequing"; // checking, cd, money market, etc. → treat as chequing
  }
  return "other";
}

function toProviderAccount(
  a: PlaidAccount,
  institutionName: string,
): ProviderAccount | null {
  if (!a.account_id) return null;
  return {
    id: a.account_id,
    name: a.name?.toString() ?? "Account",
    mask: a.mask ?? null,
    type: a.type?.toString() ?? "unknown",
    subtype: a.subtype ?? null,
    currency:
      a.balances?.iso_currency_code ??
      a.balances?.unofficial_currency_code ??
      "CAD",
    institutionName,
    kind: plaidSubtypeToKind(a.type, a.subtype),
  };
}

function applyFilter(
  accounts: ProviderAccount[],
  filter: string[] | null,
): ProviderAccount[] {
  if (!filter || filter.length === 0) return accounts;
  const allow = new Set(filter);
  return accounts.filter((a) => allow.has(a.id));
}

function isoDate(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
