# ADR-0008 — CIBC banking visibility foundation (Plaid/Flinks-style provider)

- **Status:** Accepted
- **Date:** 2026-05-14
- **Owner:** Labeeb

## Context

Labz needs first-class personal-context awareness of Labeeb's finances
— starting with his CIBC accounts — to behave as "a mirrored AI
version of Labeeb" rather than a generic assistant (root `CLAUDE.md` §1
+ ADR-0007). The home page must surface at a glance:

- chequing available balance,
- credit-card outstanding balance and limit,
- recent purchases.

The foundation slice does **not** authorise spending, transfers, bill
payments, or any money movement. Per root `CLAUDE.md` §12 those
actions stay blocked until a future ADR explicitly authorises them
with approval gates, action previews, configurable limits, and audit
trails. This ADR scopes the read-only floor.

CIBC is reachable through several bank-linking providers — Plaid,
Flinks, MX, Salt Edge. We need a clean abstraction so Labz is not
tightly coupled to one provider forever, but we also need a concrete
implementation now.

## Decision

1. **Authorised surfaces (read-only).**

   The backend may call the following provider-side endpoints, and
   no others:

   - **Plaid** —
     - `POST https://{env}.plaid.com/accounts/get`
     - `POST https://{env}.plaid.com/accounts/balance/get`
     - `POST https://{env}.plaid.com/transactions/get`
     - `POST https://{env}.plaid.com/liabilities/get`

   No write endpoints (`/transfer/*`, `/payment_initiation/*`,
   `/sandbox/*`, etc.) are imported or referenced. Adding any of
   them requires a new ADR.

   Flinks is left as a reserved slot in the provider abstraction;
   its concrete implementation requires its own ADR before being
   wired in.

2. **Provider seam.** Every concrete provider implements the
   `BankingProvider` interface in
   `apps/backend/src/providers/banking/types.ts`. The service layer
   in `apps/backend/src/services/banking.ts` is the only caller; it
   owns audit, permissioning, error classification, and data
   minimisation. Replacing the provider, adding a new one, or
   migrating to the runtime gateway later are seam-level changes.

3. **Token-based configuration (no in-app Link flow yet).**

   Plaid Link is not embedded in the Labz UI in this slice. Labeeb
   links CIBC out-of-band (via the Plaid Quickstart sample or the
   Plaid Dashboard) and pastes the resulting per-item access token
   into `PLAID_ACCESS_TOKEN` in `.env`. The token is treated as a
   secret per root `CLAUDE.md` §5.3 and is never logged. A future
   ADR will authorise an in-app Link flow.

4. **Risk classification.**

   Every banking action is registered in the permission catalog as
   **low-risk + reversible** (read-only):
   `banking.providers.health`, `banking.accounts.read`,
   `banking.balances.read`, `banking.transactions.read.recent`,
   `banking.summary.read`. No medium- or high-risk banking action
   exists in this slice. The permissions catalog must not be
   extended with `banking.transfer.*`, `banking.bill.pay`,
   `banking.eft.send`, or any equivalent without a new ADR.

5. **Data minimisation.**

   The backend maps provider responses into typed Labz contracts
   (`BankAccount`, `AccountBalance`, `BankTransaction`,
   `BankingHealth`, `BankingSummary`). Raw provider payloads do not
   flow upward. In particular:

   - Full account numbers and routing numbers are never returned;
     only a 4-digit mask when the provider exposes it.
   - Transactions are minimised to merchant/name + amount + date +
     category + pending; provider-side identifiers stay opaque.
   - The audit log records counts, modes, and provider notes only —
     never raw payloads, full transactions, or tokens.

6. **Money-movement floor (hard architectural).**

   Read-only is enforced by **code**, not by config:

   - `BankingService` exposes no transfer / pay-bill / withdraw /
     send-money methods. A `_NoMoneyMovementSurfaces` type-level
     guard exists at the bottom of the file as a trip-wire for
     future Claude sessions.
   - `BankingProvider` declares no write methods. Adding one
     widens the interface and requires this ADR's revision.
   - The route file `apps/backend/src/routes/banking.ts` registers
     only `GET` handlers. No `POST/PUT/DELETE`.
   - The permission catalog does not register any money-movement
     action class. An attempt to authorize one throws.

7. **Health is first-class.**

   `BankingHealth` distinguishes:

   - `not-configured` — provider not set in env.
   - `missing-token` — provider set, token absent.
   - `ready` — provider + token present; subsequent fields describe
     whether authentication and account-listing succeeded.

   The home-page card MUST render each state explicitly. It must
   never imply real banking data exists when the provider is
   missing, the token is missing, or `provider === "mock"`.

8. **Mock provider for tests / local dev.**

   A `MockBankingProvider` ships clearly-invented fixtures so the
   UI's success path can be exercised without a real bank
   connection. The frontend labels this state as "test mode" and
   surfaces a visible warning. The mock provider's institution
   label is configurable, but the test-mode pill is not — the UI
   must always distinguish mock from live (ADR-0008 §6).

9. **In-memory state.** The service caches `lastSuccessfulSync`
   in-process. No banking data is persisted across restarts. When
   the durable-storage decision lands (ADR-0001 item #2), banking
   becomes an early consumer.

## Consequences

- The home page gains one compact banking card showing chequing
  balance + credit owed + recent spend.
- The personal-finance agent (future spec) has a concrete read-only
  surface to compose against.
- Labeeb must keep the Plaid item alive (re-Link on
  `ITEM_LOGIN_REQUIRED`); the service surfaces that condition as
  `lastErrorType: "auth"` so the UI can prompt to re-authenticate.
- Adding Flinks or another provider is a localised change behind
  `BankingProvider`. Adding spending is a separate, ADR-gated
  change with non-trivial structural cost (approval routes, action
  previews, retry policy, limits, monitoring) — that cost is the
  intended floor.
- Specs that must be updated by this ADR (and have been):
  `docs/integrations/banking.md`, `docs/integrations/banking-setup.md`,
  `.env.example`, root `CLAUDE.md` (banking added to §12 explicit
  list of blocked actions retained, no exceptions granted).

## Alternatives considered

- **Flinks first.** Solid Canadian-bank coverage, but the Plaid
  Dashboard is simpler for a single-user manual link, and Plaid's
  REST surface is well-documented for the four read endpoints we
  need. Flinks remains a future provider behind the same seam.
- **Direct CIBC API.** CIBC publishes no public open-banking API for
  third-party reads in Canada (as of 2026-05); a provider is
  required.
- **In-app Plaid Link flow.** Adds a frontend dependency (Plaid
  Link.js) and a public-token exchange route. Deferred to a future
  ADR; for now the manual `.env` token is sufficient for the single
  user and avoids exposing client-secret to the browser.
- **No abstraction — Plaid SDK only.** Cheaper short-term but
  re-couples Labz to one provider and pulls in the full Plaid Node
  SDK including the modules for transfers and payment initiation,
  expanding the lateral-movement surface inside the process. The
  raw REST POST approach keeps the dependency surface minimal and
  the money-movement modules unimported.

## Out of scope

- Spending money (transfers, bill payments, card payments, EFT/ACH,
  Interac e-Transfer).
- Investment trades, loan actions, automated financial decisions.
- Multi-bank linking. The slice assumes a single Plaid item
  representing CIBC.
- Persistent storage of accounts/balances/transactions.
- Multi-user behaviour.
- Production-grade compliance workflow (KYC, AML, PCI scope
  determination).
- An in-app Plaid Link flow.

## Open follow-ups

- ADR-0001 item #2 — persistence layer (banking will be an early
  consumer for cached balances + transaction history).
- ADR-0001 item #6 — secrets backend (the `PLAID_ACCESS_TOKEN` is
  currently in `.env`; the secrets-backend ADR must land before the
  banking integration is treated as production-grade).
- Future ADR — embedded Plaid Link flow.
- Future ADR — money-movement (Interac/EFT) with approval gates,
  configurable limits, and audit assertions. Until then any
  `banking.*.write` action class added to the permissions catalog
  is a regression.
