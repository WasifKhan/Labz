import type { BankTransaction } from "@labz/contracts";

import type {
  BankingProvider,
  BankingProviderBaseConfig,
  ProviderAccount,
  ProviderAccountsResult,
  ProviderBalancesResult,
  ProviderTransactionsResult,
} from "./types.js";

/**
 * In-process banking provider used by tests and by local development
 * when `BANKING_PROVIDER=mock` is set. It returns clearly-invented
 * data so the UI can exercise the success path without ever touching
 * a real bank. The frontend must label this state as test-mode; the
 * service-layer health response carries `provider: "mock"` so the
 * UI can refuse to imply real money is being shown.
 *
 * Hard rule (root CLAUDE.md §5.3 + ADR-0008): the mock never claims
 * a real institution. Even though the institution name is configurable
 * for label parity, the homepage card must show a test-mode pill.
 */
export class MockBankingProvider implements BankingProvider {
  readonly id = "mock" as const;
  readonly displayName = "Mock bank";

  private readonly accounts: ProviderAccount[];
  private readonly balanceMap: Map<string, MockBalance>;
  private readonly transactions: BankTransaction[];

  constructor(
    private readonly cfg: BankingProviderBaseConfig,
    seed: MockSeed = DEFAULT_SEED,
  ) {
    const inst = cfg.institutionName;
    this.accounts = seed.accounts.map((a) => ({
      ...a,
      institutionName: inst,
    }));
    this.balanceMap = new Map(seed.balances.map((b) => [b.accountId, b]));
    this.transactions = seed.transactions;
  }

  async describeState(): Promise<{ ok: boolean; note: string }> {
    return {
      ok: true,
      note: "Mock banking provider — INVENTED fixtures, never real money.",
    };
  }

  async getAccounts(): Promise<ProviderAccountsResult> {
    const filtered = filterAccounts(this.accounts, this.cfg.accountFilter);
    return {
      accounts: filtered,
      fetchNote: `mock:accounts ${filtered.length} (fixtures).`,
    };
  }

  async getBalances(
    accounts: ProviderAccount[],
  ): Promise<ProviderBalancesResult> {
    const now = new Date().toISOString();
    const balances = accounts
      .map((a) => {
        const b = this.balanceMap.get(a.id);
        if (!b) return null;
        return {
          accountId: a.id,
          availableBalance: b.availableBalance,
          currentBalance: b.currentBalance,
          creditLimit: b.creditLimit,
          outstandingDebt: b.outstandingDebt,
          currency: a.currency,
          asOf: now,
        };
      })
      .filter((b): b is NonNullable<typeof b> => b !== null);
    return {
      balances,
      fetchNote: `mock:balances ${balances.length} (fixtures).`,
    };
  }

  async getRecentTransactions(
    accounts: ProviderAccount[],
    windowDays: number,
  ): Promise<ProviderTransactionsResult> {
    const cutoff = Date.now() - windowDays * 24 * 60 * 60 * 1000;
    const allowed = new Set(accounts.map((a) => a.id));
    const txns = this.transactions
      .filter((t) => allowed.has(t.accountId))
      .filter((t) => Date.parse(t.date + "T00:00:00Z") >= cutoff);
    return {
      transactions: txns,
      fetchNote: `mock:transactions ${txns.length} (fixtures).`,
    };
  }
}

export interface MockBalance {
  accountId: string;
  availableBalance: number | null;
  currentBalance: number | null;
  creditLimit: number | null;
  outstandingDebt: number | null;
}

export interface MockSeed {
  accounts: ProviderAccount[];
  balances: MockBalance[];
  transactions: BankTransaction[];
}

function filterAccounts(
  accounts: ProviderAccount[],
  filter: string[] | null | undefined,
): ProviderAccount[] {
  if (!filter || filter.length === 0) return accounts;
  const allow = new Set(filter);
  return accounts.filter((a) => allow.has(a.id));
}

/**
 * Clearly-invented fixtures. The institution name is overridden at
 * construction time so the same shape can stand in for any bank in
 * tests. Account ids are stable across the suite.
 */
const today = (() => {
  const d = new Date();
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
})();
const yday = (() => {
  const d = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
})();

export const DEFAULT_SEED: MockSeed = {
  accounts: [
    {
      id: "mock-acc-cheq",
      name: "Sample Chequing",
      mask: "0001",
      type: "depository",
      subtype: "checking",
      currency: "CAD",
      institutionName: "Mock Bank",
      kind: "chequing",
    },
    {
      id: "mock-acc-card",
      name: "Sample Credit Card",
      mask: "9999",
      type: "credit",
      subtype: "credit card",
      currency: "CAD",
      institutionName: "Mock Bank",
      kind: "credit-card",
    },
  ],
  balances: [
    {
      accountId: "mock-acc-cheq",
      availableBalance: 1234.56,
      currentBalance: 1234.56,
      creditLimit: null,
      outstandingDebt: null,
    },
    {
      accountId: "mock-acc-card",
      availableBalance: null,
      currentBalance: -421.18,
      creditLimit: 5000,
      outstandingDebt: 421.18,
    },
  ],
  transactions: [
    {
      accountId: "mock-acc-card",
      transactionId: "mock-tx-1",
      name: "Sample Coffee Shop",
      amount: 6.75,
      currency: "CAD",
      date: today,
      pending: false,
      category: "Food and Drink",
    },
    {
      accountId: "mock-acc-card",
      transactionId: "mock-tx-2",
      name: "Sample Grocery Store",
      amount: 84.32,
      currency: "CAD",
      date: yday,
      pending: false,
      category: "Groceries",
    },
    {
      accountId: "mock-acc-cheq",
      transactionId: "mock-tx-3",
      name: "Sample Utility Bill",
      amount: 92.45,
      currency: "CAD",
      date: yday,
      pending: false,
      category: "Service",
    },
  ],
};
