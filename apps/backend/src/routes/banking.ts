import type { FastifyInstance } from "fastify";
import type {
  BankingAccountsResponse,
  BankingHealthResponse,
  BankingSummaryResponse,
  BankingTransactionsResponse,
} from "@labz/contracts";

/**
 * Banking read-only routes (ADR-0008). No POST / PUT / DELETE: the
 * banking surface is read-only by architecture (root CLAUDE.md §12).
 * Future money-movement endpoints — if ever authorised — must live in
 * a separate file with their own approval-gated handlers.
 */
export async function registerBankingRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Reply: BankingHealthResponse }>(
    "/api/banking/health",
    async () => app.services.banking.health(),
  );

  app.get<{ Reply: BankingAccountsResponse }>(
    "/api/banking/accounts",
    async () => app.services.banking.accounts(),
  );

  app.get<{ Reply: BankingSummaryResponse }>(
    "/api/banking/summary",
    async () => app.services.banking.summary(),
  );

  app.get<{ Reply: BankingTransactionsResponse }>(
    "/api/banking/transactions/recent",
    async () => app.services.banking.recentTransactions(),
  );
}
