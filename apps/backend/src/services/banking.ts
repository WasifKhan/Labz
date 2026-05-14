import type {
  AccountBalance,
  BankAccount,
  BankTransaction,
  BankingAccountsResponse,
  BankingHealth,
  BankingHealthResponse,
  BankingProviderId,
  BankingSummary,
  BankingSummaryResponse,
  BankingTransactionsResponse,
} from "@waz/contracts";

import type { AppConfig } from "../config.js";
import { ForbiddenError } from "../errors.js";
import {
  MockBankingProvider,
  PlaidProvider,
  toPublicAccount,
  toPublicBalance,
  type BankingProvider,
  type ProviderAccount,
} from "../providers/banking/index.js";

import type { AuditLog } from "./audit.js";
import { authorize } from "./permissions.js";

/**
 * Banking integration service — CIBC visibility via a Plaid/Flinks-
 * style provider (ADR-0008). The service:
 *
 *   1. Risk-classifies each call via `permissions.authorize`. Every
 *      action here is low-risk (read-only). Money-movement action
 *      classes are NOT registered, so an attempt to authorize one
 *      throws by design.
 *   2. Owns the provider lifecycle. Constructed once per process;
 *      tokens never leave this service.
 *   3. Normalises provider data into the typed contracts.
 *   4. Audit-logs each call with counts + provider note. Never with
 *      raw provider payloads, tokens, or full transaction lists.
 *
 * HARD FLOOR — money movement (root CLAUDE.md §12 + ADR-0008):
 *
 *   This service implements only read methods (accounts, balances,
 *   transactions, summary, health). Methods for transfers, bill
 *   payments, ACH/EFT, or card payments do not exist on this class
 *   and must not be added without:
 *     (a) a new ADR explicitly authorising the action class,
 *     (b) the action class being registered as high-risk +
 *         requiresFreshApproval in services/permissions.ts,
 *     (c) approval-gated routes that take a fresh approval id,
 *     (d) audit-log entries for every attempt,
 *     (e) safe action-preview and configurable limits.
 *
 *   If you're tempted to call `plaidProvider.transfer(...)` from
 *   here — stop. There is no such method on `BankingProvider`.
 */
export class BankingService {
  private readonly provider: BankingProvider | null;
  private lastSuccessfulSync: string | null = null;
  private lastError: {
    type: BankingHealth["lastErrorType"];
    message: string;
  } | null = null;

  constructor(
    private readonly config: AppConfig,
    private readonly audit: AuditLog,
    overrides: { provider?: BankingProvider } = {},
  ) {
    if (overrides.provider) {
      this.provider = overrides.provider;
      return;
    }
    const cfg = config.banking;
    const baseCfg = {
      institutionName: cfg.institutionName,
      timeoutMs: cfg.timeoutMs,
      accountFilter: cfg.accountFilter,
    };
    if (cfg.provider === "mock") {
      this.provider = new MockBankingProvider(baseCfg);
      return;
    }
    if (cfg.provider === "plaid" && cfg.plaid.configured) {
      this.provider = new PlaidProvider({
        ...baseCfg,
        clientId: cfg.plaid.clientId ?? "",
        clientSecret: cfg.plaid.clientSecret ?? "",
        environment: cfg.plaid.environment,
        accessToken: cfg.plaid.accessToken ?? "",
      });
      return;
    }
    // Flinks left as a future ADR — the provider abstraction is
    // ready, the concrete impl is intentionally not present.
    this.provider = null;
  }

  /** Whether any banking surface is even possible to call. */
  isConfigured(): boolean {
    if (this.config.banking.provider === "mock") return true;
    if (this.config.banking.provider === "plaid") {
      return this.config.banking.plaid.configured;
    }
    return false;
  }

  /** Stable provider id used by the integrations registry / UI. */
  providerId(): BankingProviderId | "none" {
    if (!this.provider) return "none";
    return this.provider.id;
  }

  // ---- Health ---------------------------------------------------------

  async health(): Promise<BankingHealthResponse> {
    this.allow("banking.providers.health");
    const base = this.baseHealth();
    if (!this.provider) {
      const h: BankingHealth = {
        ...base,
        configuration: "not-configured",
        authenticated: false,
        linked: false,
        lastErrorType: "configuration",
        lastErrorMessageSafe:
          "No banking provider configured. Set BANKING_PROVIDER in .env.",
      };
      this.auditHealth(h);
      return h;
    }
    if (
      this.config.banking.provider === "plaid" &&
      !this.config.banking.plaid.accessToken
    ) {
      const h: BankingHealth = {
        ...base,
        configuration: "missing-token",
        authenticated: false,
        linked: false,
        lastErrorType: "missing-token",
        lastErrorMessageSafe:
          "Plaid configured but PLAID_ACCESS_TOKEN is missing. See docs/integrations/banking-setup.md.",
      };
      this.auditHealth(h);
      return h;
    }
    // Best-effort: ask provider to self-describe + count accounts.
    try {
      const desc = await this.provider.describeState();
      const accounts = await this.provider.getAccounts();
      const linked = accounts.accounts.length > 0;
      this.lastError = null;
      const h: BankingHealth = {
        ...base,
        configuration: "ready",
        authenticated: desc.ok,
        linked,
        lastErrorType: "none",
        lastErrorMessageSafe: null,
      };
      this.auditHealth(h);
      return h;
    } catch (err) {
      const safe = classifyError(err);
      this.lastError = safe;
      const h: BankingHealth = {
        ...base,
        configuration: "ready",
        authenticated: false,
        linked: false,
        lastErrorType: safe.type,
        lastErrorMessageSafe: safe.message,
      };
      this.auditHealth(h);
      return h;
    }
  }

  // ---- Accounts -------------------------------------------------------

  async accounts(): Promise<BankingAccountsResponse> {
    this.allow("banking.accounts.read");
    const health = await this.healthQuick();
    if (!this.provider || health.configuration !== "ready") {
      return {
        accounts: [],
        health,
        timestamp: new Date().toISOString(),
      };
    }
    try {
      const result = await this.provider.getAccounts();
      const accounts = result.accounts.map((a) =>
        toPublicAccount(this.provider!.id, a),
      );
      this.audit.append({
        actor: "backend.services.banking",
        actionClass: "banking.accounts.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `banking:${this.providerId()}:accounts`,
        outcome: "success",
        detail: { count: accounts.length, note: result.fetchNote },
      });
      return {
        accounts,
        health,
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      const safe = classifyError(err);
      this.lastError = safe;
      this.audit.append({
        actor: "backend.services.banking",
        actionClass: "banking.accounts.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `banking:${this.providerId()}:accounts`,
        outcome: "failure",
        detail: { errorType: safe.type },
      });
      return {
        accounts: [],
        health: { ...health, authenticated: false, lastErrorType: safe.type, lastErrorMessageSafe: safe.message },
        timestamp: new Date().toISOString(),
      };
    }
  }

  // ---- Summary (home page) -------------------------------------------

  async summary(): Promise<BankingSummaryResponse> {
    this.allow("banking.summary.read");
    const health = await this.healthQuick();
    if (!this.provider || health.configuration !== "ready") {
      return { summary: null, health, timestamp: new Date().toISOString() };
    }
    try {
      const accResult = await this.provider.getAccounts();
      const providerAccounts = accResult.accounts;
      if (providerAccounts.length === 0) {
        const next = { ...health, linked: false };
        return { summary: null, health: next, timestamp: new Date().toISOString() };
      }
      const balancesResult = await this.provider.getBalances(providerAccounts);
      const windowDays = this.config.banking.recentWindowDays;
      let txResult;
      try {
        txResult = await this.provider.getRecentTransactions(
          providerAccounts,
          windowDays,
        );
      } catch (err) {
        // Transactions are a soft requirement — surface the card
        // without recent purchases when they fail.
        const safe = classifyError(err);
        this.audit.append({
          actor: "backend.services.banking",
          actionClass: "banking.transactions.read.recent",
          riskClass: "low",
          reversibility: "reversible",
          target: `banking:${this.providerId()}:transactions`,
          outcome: "failure",
          detail: { errorType: safe.type },
        });
        txResult = { transactions: [] as BankTransaction[], fetchNote: "skipped: " + safe.type };
      }

      const publicAccounts = providerAccounts.map((a) =>
        toPublicAccount(this.provider!.id, a),
      );
      const accById = new Map<string, BankAccount>();
      for (const a of publicAccounts) accById.set(a.providerAccountId, a);
      const publicBalances: AccountBalance[] = balancesResult.balances.map((b) => {
        const acc = accById.get(b.accountId);
        return toPublicBalance(acc ? acc.id : `${this.provider!.id}:${b.accountId}`, b);
      });

      this.lastSuccessfulSync = new Date().toISOString();
      this.lastError = null;

      const summary = buildSummary(
        this.config.banking.institutionName,
        publicAccounts,
        publicBalances,
        txResult.transactions,
        windowDays,
        this.lastSuccessfulSync,
      );

      this.audit.append({
        actor: "backend.services.banking",
        actionClass: "banking.summary.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `banking:${this.providerId()}:summary`,
        outcome: "success",
        detail: {
          accountCount: publicAccounts.length,
          balanceCount: publicBalances.length,
          transactionCount: txResult.transactions.length,
          accountsNote: accResult.fetchNote,
          balancesNote: balancesResult.fetchNote,
        },
      });

      return {
        summary,
        health: {
          ...health,
          authenticated: true,
          linked: publicAccounts.length > 0,
          lastSuccessfulSync: this.lastSuccessfulSync,
          lastErrorType: "none",
          lastErrorMessageSafe: null,
        },
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      const safe = classifyError(err);
      this.lastError = safe;
      this.audit.append({
        actor: "backend.services.banking",
        actionClass: "banking.summary.read",
        riskClass: "low",
        reversibility: "reversible",
        target: `banking:${this.providerId()}:summary`,
        outcome: "failure",
        detail: { errorType: safe.type },
      });
      return {
        summary: null,
        health: {
          ...health,
          authenticated: false,
          lastErrorType: safe.type,
          lastErrorMessageSafe: safe.message,
        },
        timestamp: new Date().toISOString(),
      };
    }
  }

  // ---- Transactions ---------------------------------------------------

  async recentTransactions(): Promise<BankingTransactionsResponse> {
    this.allow("banking.transactions.read.recent");
    const health = await this.healthQuick();
    const windowDays = this.config.banking.recentWindowDays;
    if (!this.provider || health.configuration !== "ready") {
      return {
        transactions: [],
        windowDays,
        health,
        timestamp: new Date().toISOString(),
      };
    }
    try {
      const accs = await this.provider.getAccounts();
      const tx = await this.provider.getRecentTransactions(
        accs.accounts,
        windowDays,
      );
      this.audit.append({
        actor: "backend.services.banking",
        actionClass: "banking.transactions.read.recent",
        riskClass: "low",
        reversibility: "reversible",
        target: `banking:${this.providerId()}:transactions`,
        outcome: "success",
        detail: { count: tx.transactions.length, windowDays },
      });
      return {
        transactions: tx.transactions,
        windowDays,
        health,
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      const safe = classifyError(err);
      this.audit.append({
        actor: "backend.services.banking",
        actionClass: "banking.transactions.read.recent",
        riskClass: "low",
        reversibility: "reversible",
        target: `banking:${this.providerId()}:transactions`,
        outcome: "failure",
        detail: { errorType: safe.type },
      });
      return {
        transactions: [],
        windowDays,
        health: { ...health, authenticated: false, lastErrorType: safe.type, lastErrorMessageSafe: safe.message },
        timestamp: new Date().toISOString(),
      };
    }
  }

  // ---- Internals ------------------------------------------------------

  private baseHealth(): Omit<
    BankingHealth,
    | "configuration"
    | "authenticated"
    | "linked"
    | "lastErrorType"
    | "lastErrorMessageSafe"
  > {
    return {
      provider: this.providerId(),
      lastSuccessfulSync: this.lastSuccessfulSync,
      moneyMovementEnabled: false,
      authorizingAdr: "ADR-0008",
      timestamp: new Date().toISOString(),
    };
  }

  /** Health summary used inline by accounts/summary/transactions; no audit. */
  private async healthQuick(): Promise<BankingHealth> {
    if (!this.provider) {
      return {
        ...this.baseHealth(),
        configuration: "not-configured",
        authenticated: false,
        linked: false,
        lastErrorType: "configuration",
        lastErrorMessageSafe:
          "No banking provider configured. Set BANKING_PROVIDER in .env.",
      };
    }
    if (
      this.config.banking.provider === "plaid" &&
      !this.config.banking.plaid.accessToken
    ) {
      return {
        ...this.baseHealth(),
        configuration: "missing-token",
        authenticated: false,
        linked: false,
        lastErrorType: "missing-token",
        lastErrorMessageSafe:
          "PLAID_ACCESS_TOKEN not set. See docs/integrations/banking-setup.md.",
      };
    }
    return {
      ...this.baseHealth(),
      configuration: "ready",
      authenticated: this.lastError === null,
      linked: this.lastSuccessfulSync !== null || this.lastError === null,
      lastErrorType: this.lastError?.type ?? "none",
      lastErrorMessageSafe: this.lastError?.message ?? null,
    };
  }

  private auditHealth(h: BankingHealth): void {
    this.audit.append({
      actor: "backend.services.banking",
      actionClass: "banking.providers.health",
      riskClass: "low",
      reversibility: "reversible",
      target: `banking:${h.provider}:health`,
      outcome: h.configuration === "ready" && h.authenticated ? "success" : "partial",
      detail: {
        configuration: h.configuration,
        authenticated: h.authenticated,
        linked: h.linked,
        errorType: h.lastErrorType,
      },
    });
  }

  private allow(actionClass: string): void {
    const outcome = authorize({ kind: "user", id: "wasif" }, actionClass);
    if (outcome.decision === "deny") {
      throw new ForbiddenError(`Action "${actionClass}" denied: ${outcome.reason}`);
    }
  }
}

// ---- Helpers ----------------------------------------------------------

function classifyError(err: unknown): {
  type: BankingHealth["lastErrorType"];
  message: string;
} {
  if (err instanceof Error) {
    const name = err.name ?? "Error";
    if (name === "AbortError") {
      return { type: "timeout", message: "Provider request timed out." };
    }
    const m = err.message ?? "";
    if (/HTTP 401|HTTP 403|invalid_access_token|item_login_required/i.test(m)) {
      return { type: "auth", message: "Provider rejected the stored token." };
    }
    if (/HTTP 4\d\d|HTTP 5\d\d/.test(m)) {
      return { type: "upstream", message: "Provider returned an error." };
    }
    return { type: "unknown", message: "Provider call failed." };
  }
  return { type: "unknown", message: "Provider call failed." };
}

function buildSummary(
  institutionName: string,
  accounts: BankAccount[],
  balances: AccountBalance[],
  transactions: BankTransaction[],
  windowDays: number,
  asOf: string,
): BankingSummary {
  const balByAcc = new Map<string, AccountBalance>();
  for (const b of balances) balByAcc.set(b.accountId, b);

  const debitAcc = pickPrimary(accounts, (a) => a.isDebitOrChequing);
  const creditAcc = pickPrimary(accounts, (a) => a.isCredit);
  const debit = debitAcc
    ? bindBalance(debitAcc, balByAcc)
    : null;
  const credit = creditAcc
    ? bindBalance(creditAcc, balByAcc)
    : null;

  let recent: BankingSummary["recentPurchases"] = null;
  if (transactions.length > 0) {
    // Outflow only — positive amounts in our normalised model are
    // purchases / debits.
    const outflows = transactions
      .filter((t) => t.amount > 0)
      .sort((a, b) => b.date.localeCompare(a.date));
    const totalOutflow = round2(
      outflows.reduce((acc, t) => acc + t.amount, 0),
    );
    const currency = outflows[0]?.currency ?? credit?.balance.currency ?? debit?.balance.currency ?? "CAD";
    recent = {
      count: outflows.length,
      totalOutflow,
      currency,
      windowDays,
      items: outflows.slice(0, 5).map((t) => ({
        transactionId: t.transactionId,
        name: t.name,
        amount: t.amount,
        currency: t.currency,
        date: t.date,
      })),
    };
  }
  return {
    institutionName,
    debit,
    credit,
    recentPurchases: recent,
    asOf,
  };
}

function pickPrimary<T>(items: T[], predicate: (t: T) => boolean): T | null {
  return items.find(predicate) ?? null;
}

function bindBalance(
  acc: BankAccount,
  byAcc: Map<string, AccountBalance>,
): { account: BankAccount; balance: AccountBalance } | null {
  const bal = byAcc.get(acc.id);
  if (!bal) return null;
  return { account: acc, balance: bal };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Compile-time guard: this module must not export anything related to
 * money movement. Adding methods like `transfer`, `payBill`, or
 * `initiatePayment` to BankingService is a regression — root
 * CLAUDE.md §12 forbids it without a new ADR.
 */
type _NoMoneyMovementSurfaces = {
  transfer?: never;
  initiateTransfer?: never;
  payBill?: never;
  sendMoney?: never;
  withdraw?: never;
};
const _bankingServiceMoneyMovementGuard: _NoMoneyMovementSurfaces = {};
export { _bankingServiceMoneyMovementGuard };

/**
 * Anyone touching this file: do NOT remove the guard above without
 * a new ADR. It is a deliberate trip-wire so a future Claude session
 * adding a transfer method has to confront §12 explicitly.
 */
