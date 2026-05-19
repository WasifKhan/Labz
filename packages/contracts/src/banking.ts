// ---------- Banking (ADR-0008, CIBC via Plaid-style provider) ---------

/**
 * Stable identifier per supported banking provider. Adding one
 * requires an ADR. `mock` is reserved for fixtures/tests and clearly
 * labeled as such in the UI — never shown as real data.
 */
export type BankingProviderId = "plaid" | "flinks" | "mock";

/** Whether the configured provider can currently authenticate. */
export type BankingConfigurationState =
  | "not-configured" // provider not selected / no credentials
  | "missing-token" // provider creds present, no access token yet
  | "ready"; // credentials present and at least one access token loaded

/**
 * Account subtype categories Labz cares about for the home-page card.
 * Provider-specific subtypes (e.g. Plaid's "checking", "savings",
 * "credit card") are mapped onto these.
 */
export type BankAccountKind =
  | "chequing"
  | "savings"
  | "credit-card"
  | "loan"
  | "investment"
  | "other";

export interface BankAccount {
  /** Provider id this account came from. */
  provider: BankingProviderId;
  /** Provider-side id. Treated as sensitive (used to fetch balances). */
  providerAccountId: string;
  /** Stable Labz-side id; opaque to clients. */
  id: string;
  /** Institution display name (e.g. "CIBC"). */
  institutionName: string;
  /** Account display name (e.g. "Smart Chequing"). */
  accountName: string;
  /** Provider-reported account type (e.g. "depository", "credit"). */
  accountType: string;
  /** Provider-reported subtype mapped onto Labz's kind. */
  kind: BankAccountKind;
  /** Last 4 digits if provider exposed them; never the full PAN/account. */
  mask: string | null;
  /** ISO 4217. Defaults to "CAD" for CIBC. */
  currency: string;
  /** True for credit cards / lines of credit. */
  isCredit: boolean;
  /** True for chequing / savings / depository. */
  isDebitOrChequing: boolean;
  /** Human-friendly display string the UI may use. */
  displayName: string;
}

export interface AccountBalance {
  accountId: string;
  /** Funds available to spend right now. May be null for credit lines. */
  availableBalance: number | null;
  /** Current balance (negative on credit cards = amount owed). */
  currentBalance: number | null;
  /** Credit limit. Populated for credit cards / lines of credit only. */
  creditLimit: number | null;
  /** Outstanding debt (positive number). Populated for credit accounts. */
  outstandingDebt: number | null;
  currency: string;
  asOf: string;
}

export interface BankTransaction {
  accountId: string;
  /** Provider-side transaction id. */
  transactionId: string;
  /** Merchant / description, minimised. */
  name: string;
  /** Signed amount: negative for inflow, positive for outflow. */
  amount: number;
  currency: string;
  /** ISO date (yyyy-mm-dd). */
  date: string;
  /** True iff the transaction has not yet posted. */
  pending: boolean;
  /** Top-level category if the provider exposed one. */
  category: string | null;
}

export interface BankingHealth {
  /** Which provider is wired in (or "mock"/"none" when disabled). */
  provider: BankingProviderId | "none";
  /** Configuration state, independent of network calls. */
  configuration: BankingConfigurationState;
  /** Did the most recent token-load succeed. */
  authenticated: boolean;
  /** At least one account is linked. */
  linked: boolean;
  /** ISO timestamp of the most recent successful balance sync. */
  lastSuccessfulSync: string | null;
  /** Most recent failure category (never includes raw upstream payloads). */
  lastErrorType:
    | "none"
    | "configuration"
    | "missing-token"
    | "upstream"
    | "auth"
    | "timeout"
    | "unknown";
  /** Safe-for-display reason. Never includes secrets or full payloads. */
  lastErrorMessageSafe: string | null;
  /**
   * Whether money-movement (transfers, bill payments) is enabled.
   * Always false in this slice. See root CLAUDE.md §12 and ADR-0008.
   */
  moneyMovementEnabled: false;
  /** ADR that authorizes the current behaviour. */
  authorizingAdr: string;
  /** ISO timestamp of this response. */
  timestamp: string;
}

export type BankingHealthResponse = BankingHealth;

export interface BankingAccountsResponse {
  /** Always empty when `health.configuration !== "ready"`. */
  accounts: BankAccount[];
  health: BankingHealth;
  timestamp: string;
}

/**
 * Compact summary for the home-page banking card. Picks the most
 * relevant chequing account and the most relevant credit card; the
 * card never tries to itemise every account.
 */
export interface BankingSummary {
  institutionName: string;
  /** Primary debit / chequing account, or null when none linked. */
  debit: {
    account: BankAccount;
    balance: AccountBalance;
  } | null;
  /** Primary credit card, or null when none linked. */
  credit: {
    account: BankAccount;
    balance: AccountBalance;
  } | null;
  /** Recent purchases — outflow only, capped at the configured window. */
  recentPurchases: {
    /** Number of transactions in the window. */
    count: number;
    /** Sum of outflows in `currency`. */
    totalOutflow: number;
    currency: string;
    /** Days of history the window covers. */
    windowDays: number;
    /** Up to 5 most recent purchases, name+amount only. */
    items: Array<Pick<BankTransaction, "transactionId" | "name" | "amount" | "currency" | "date">>;
  } | null;
  /** ISO timestamp the summary was assembled. */
  asOf: string;
}

export interface BankingSummaryResponse {
  summary: BankingSummary | null;
  health: BankingHealth;
  timestamp: string;
}

export interface BankingTransactionsResponse {
  transactions: BankTransaction[];
  /** Days of history covered. */
  windowDays: number;
  health: BankingHealth;
  timestamp: string;
}

