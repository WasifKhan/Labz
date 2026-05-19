import type {
  AccountBalance,
  BankAccount,
  BankAccountKind,
  BankTransaction,
  BankingProviderId,
} from "@labz/contracts";

/**
 * Common interface implemented by every banking provider (Plaid,
 * Flinks, mock). The backend never reaches into provider HTTP
 * details — it goes through `services/banking.ts`, which owns
 * audit, permissioning, and shape minimisation.
 *
 * Hard rules implementers MUST honour (root CLAUDE.md §5 / §12 +
 * ADR-0008):
 *
 * 1. **Read-only.** No method on this interface ever performs a
 *    write against the bank: no transfers, no bill payments, no
 *    account changes. If a provider exposes those endpoints, this
 *    file must not import them.
 * 2. **Token-scoped.** Providers receive credentials only via their
 *    constructor. Tokens never appear in audit logs or thrown
 *    error messages.
 * 3. **Polite fetches.** A single request, short timeout, no
 *    retries. The service layer decides whether to fall back.
 * 4. **Output minimisation.** Map provider JSON into the typed
 *    contract shapes; never let raw provider payloads flow upward.
 *    In particular, never surface full account numbers, raw routing
 *    numbers, or institution-side identifiers in caller-facing data.
 */
export interface BankingProvider {
  readonly id: BankingProviderId;
  readonly displayName: string;

  /** Lightweight self-describe; never makes a paid API call. */
  describeState(): Promise<{ ok: boolean; note: string }>;

  /** Return all linked accounts (without balances). */
  getAccounts(): Promise<ProviderAccountsResult>;

  /** Return current balances for the supplied accounts. */
  getBalances(
    accounts: ProviderAccount[],
  ): Promise<ProviderBalancesResult>;

  /**
   * Return recent transactions across all linked accounts.
   * `windowDays` is the lookback (today minus N days). Implementations
   * must clamp internally to a sane upper bound.
   */
  getRecentTransactions(
    accounts: ProviderAccount[],
    windowDays: number,
  ): Promise<ProviderTransactionsResult>;
}

/**
 * Provider-side minimal account shape passed between provider
 * methods. Service-layer mapping converts this into the public
 * `BankAccount` contract.
 */
export interface ProviderAccount {
  /** Stable provider id (e.g. Plaid account_id). */
  id: string;
  /** Bank-side display name (`"Smart Chequing"`). */
  name: string;
  /** Last 4 digits if exposed, else null. */
  mask: string | null;
  /** Top-level provider type (`"depository"`, `"credit"`, ...). */
  type: string;
  /** Provider subtype (`"checking"`, `"credit card"`, ...). */
  subtype: string | null;
  /** ISO 4217. Defaults to CAD when unknown. */
  currency: string;
  /** Institution display name (e.g. "CIBC"). */
  institutionName: string;
  /** Labz-normalised kind. */
  kind: BankAccountKind;
}

export interface ProviderAccountsResult {
  accounts: ProviderAccount[];
  /** Free-form note for the audit log; never includes a raw payload. */
  fetchNote: string;
}

export interface ProviderBalanceRecord {
  accountId: string;
  availableBalance: number | null;
  currentBalance: number | null;
  creditLimit: number | null;
  outstandingDebt: number | null;
  currency: string;
  asOf: string;
}

export interface ProviderBalancesResult {
  balances: ProviderBalanceRecord[];
  fetchNote: string;
}

export interface ProviderTransactionsResult {
  transactions: BankTransaction[];
  fetchNote: string;
}

/**
 * Configuration the provider needs at construction. Each concrete
 * provider may also declare provider-specific extensions.
 */
export interface BankingProviderBaseConfig {
  /** Display label for institutions surfaced by this provider. */
  institutionName: string;
  /** Per-request timeout in ms. */
  timeoutMs: number;
  /** Optional account-id allow-list (post-filter). */
  accountFilter: string[] | null;
  /** Optional fetch override (used in tests). */
  fetchImpl?: typeof fetch;
}

/**
 * Convert a contract-style account into the public `BankAccount`
 * with the standard derivation rules. Centralised so providers can
 * share the mapping.
 */
export function toPublicAccount(
  provider: BankingProviderId,
  acc: ProviderAccount,
): BankAccount {
  const isCredit = acc.kind === "credit-card" || acc.kind === "loan";
  const isDebitOrChequing = acc.kind === "chequing" || acc.kind === "savings";
  const maskTail = acc.mask ? ` •• ${acc.mask}` : "";
  return {
    provider,
    providerAccountId: acc.id,
    id: `${provider}:${acc.id}`,
    institutionName: acc.institutionName,
    accountName: acc.name,
    accountType: acc.type,
    kind: acc.kind,
    mask: acc.mask,
    currency: acc.currency,
    isCredit,
    isDebitOrChequing,
    displayName: `${acc.institutionName} ${acc.name}${maskTail}`.trim(),
  };
}

export function toPublicBalance(
  publicAccountId: string,
  rec: ProviderBalanceRecord,
): AccountBalance {
  return {
    accountId: publicAccountId,
    availableBalance: rec.availableBalance,
    currentBalance: rec.currentBalance,
    creditLimit: rec.creditLimit,
    outstandingDebt: rec.outstandingDebt,
    currency: rec.currency,
    asOf: rec.asOf,
  };
}
