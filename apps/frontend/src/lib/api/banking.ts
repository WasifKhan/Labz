import type {
  BankingAccountsResponse,
  BankingHealthResponse,
  BankingSummaryResponse,
  BankingTransactionsResponse,
} from "@labz/contracts";

import { request } from "./_client";

export const banking = {
  health: () => request<BankingHealthResponse>("/api/banking/health"),
  accounts: () => request<BankingAccountsResponse>("/api/banking/accounts"),
  summary: () => request<BankingSummaryResponse>("/api/banking/summary"),
  recentTransactions: () =>
    request<BankingTransactionsResponse>("/api/banking/transactions/recent"),
};
