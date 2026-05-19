# Banking integration — CIBC via Plaid (read-only)

Authorized by [ADR-0008](../adr/0008-banking-foundation.md).

This spec extends the [integration template](./integration-template.md).

---

## 1. Purpose

Give Labz a structured, audited view of Labeeb's CIBC accounts so the
home page can show chequing available balance, credit-card outstanding
debt + limit, and recent purchases. The Personal Context and Memory
agent consumes the same surface to answer questions like "how much
money do I have?", "what's my credit card balance?", "how much did I
spend recently?", and "what are my recent purchases?" — always from
provider-backed reads, never from guesses.

The integration is also the architectural seam for a future
personal-finance agent that summarises spending patterns, anticipates
bills, and (only after a new ADR) participates in money movement.

## 2. Authorization status

`Authorized` — by ADR-0008, **read-only**.

Money movement (transfers, bill payments, card payments, EFT/ACH,
Interac e-Transfer, account changes) remains `§12-blocked`. It is
not just disabled by configuration; it is unreachable by code:

- `BankingService` exposes no money-movement methods.
- `BankingProvider` declares no money-movement methods.
- `apps/backend/src/routes/banking.ts` registers only `GET` handlers.
- The permissions catalog registers no `banking.*` action class
  above `low` risk.

## 3. Declared scopes / Plaid products

Plaid uses **products** rather than OAuth-style scopes. The minimum
set Labz enables on the linked item:

- **`accounts`** — list accounts, types, masks, currencies. Why:
  Labz needs to enumerate which CIBC accounts are linked. Without it
  no balance fetch is possible. If widened, no additional surface
  is opened — `accounts` is already the minimum.
- **`auth`** — *not enabled*. Auth exposes full account/routing
  numbers; Labz does not need them. Enabling auth would let Labz
  initiate ACH which §12 forbids.
- **`transactions`** — read posted + pending transactions for the
  linked accounts. Why: recent-purchases summary on the home card.
  If widened, no additional capability is unlocked beyond more
  history.
- **`liabilities`** — credit-card limit, last statement balance,
  minimum payment, due date. Why: needed to render "credit limit
  $Z" on the home card. If widened, exposes additional liability
  detail (loans, student loans) which Labz currently does not use
  but does not act on.
- **`transfer`**, **`payment_initiation`**, **`assets`** — *not
  enabled*. Each is a write- or sensitive-read surface that §12
  forbids; the provider abstraction does not import their
  endpoints.

Flinks (reserved) — when implemented, the spec is the same shape:
read-only Account Summary / Account Details / Balances /
Transactions APIs only.

## 4. Data classes produced

Per [`../security/data-retention-and-privacy.md`](../security/data-retention-and-privacy.md):

- **Sensitive · Financial · Balance** — `AccountBalance`. Shape at
  ingest: `{ accountId, availableBalance, currentBalance,
  creditLimit, outstandingDebt, currency, asOf }`. Retention
  posture: never persisted in this slice; held in-process per
  request. When durable storage lands, retain only the latest
  snapshot per account; do not retain a balance history without a
  separate ADR.
- **Sensitive · Financial · Account** — `BankAccount`. Shape:
  `{ provider, providerAccountId (sensitive id), institutionName,
  accountName, accountType, kind, mask, currency, … }`. Retention:
  account list cached in-process. Mask is the only digits stored;
  full account numbers never leave the provider.
- **Sensitive · Financial · Transaction** — `BankTransaction`.
  Shape: `{ accountId, transactionId, name, amount, currency,
  date, pending, category }`. Retention: derived per-request only;
  no transaction history is persisted yet.
- **Operational** — `BankingHealth`. Shape: `{ provider,
  configuration, authenticated, linked, lastSuccessfulSync,
  lastErrorType, lastErrorMessageSafe, moneyMovementEnabled (always
  false), authorizingAdr, timestamp }`. Retention: in-process.

Minimisation applied:

- The raw Plaid response shape never crosses the service boundary.
- Full account/routing numbers never enter the process — only the
  mask the provider already truncated.
- Audit-log entries record counts and provider notes only; no
  transaction lists, no balances, no merchant names, no tokens.

## 5. Actions supported

| Action class                          | Direction | Risk | Reversibility | Approval policy |
|---------------------------------------|-----------|------|---------------|-----------------|
| `banking.providers.health`            | read      | low  | reversible    | none            |
| `banking.accounts.read`               | read      | low  | reversible    | none            |
| `banking.balances.read`               | read      | low  | reversible    | none            |
| `banking.transactions.read.recent`    | read      | low  | reversible    | none            |
| `banking.summary.read`                | read      | low  | reversible    | none            |

**No write actions are supported.** Money-movement action classes
(`banking.transfer.*`, `banking.bill.pay`, `banking.card.pay`,
`banking.eft.send`, `banking.payment.initiate`) are intentionally
absent from the permissions catalog. Adding any requires:

1. A new ADR explicitly authorising the action class with risk
   class, reversibility class, approval policy, and rate / value
   limits.
2. A new fresh-approval-required descriptor in
   `services/permissions.ts`.
3. An approval-gated route that accepts an approval id.
4. An action-preview rendering before approval.
5. Tests asserting the approval flow.
6. Audit assertions for every attempt.

## 6. Audit obligations

- Every read appends an audit entry via the shared `AuditLog`. The
  `detail` field contains: count, mode, provider note, error type
  on failure. The audit log NEVER receives raw payloads, full
  transactions, balances, or tokens.
- On failure: the entry's outcome is `failure`; `lastErrorType` is
  recorded; the safe error message is recorded; the upstream's
  echoed body is not.
- Targets follow `banking:{provider}:{surface}` (e.g.
  `banking:plaid:summary`).

## 7. Revocation behavior

- **Provider side.** Labeeb revokes by going to Plaid Dashboard >
  Items and deleting the CIBC item, or by removing the access
  token from `.env`.
- **Labz side.** The next call returns `lastErrorType: "auth"` (Plaid
  surfaces `ITEM_LOGIN_REQUIRED`) and the UI shows the disconnected
  state with a re-link hint.
- **Memory.** Because no banking data is persisted yet, there is
  nothing to invalidate. When durable storage lands, revocation
  must purge cached balances, transactions, and accounts derived
  from this source. Until then this is recorded as an open
  follow-up tied to ADR-0001 item #2.
- **Active workflows.** None today. When money-movement is
  authorised (future ADR), revocation must cancel any pending
  approval that names the revoked institution.

## 8. Failure modes

- **`ITEM_LOGIN_REQUIRED` / `INVALID_ACCESS_TOKEN`** — Plaid says
  the item needs re-link. Service maps to `lastErrorType: "auth"`,
  returns empty results, UI shows a clear "re-link required" state.
- **`RATE_LIMIT_EXCEEDED`** — Service maps to
  `lastErrorType: "upstream"` and returns the cached health
  payload. The UI does not retry automatically.
- **Network timeout.** Mapped to `lastErrorType: "timeout"`. No
  retry; the next user action triggers a new fetch.
- **Liabilities product not enabled on the item.** Plaid returns
  400. The summary path tolerates this and returns balances
  without credit-limit enrichment.
- **Schema drift / breaking changes upstream.** Hand-typed Plaid
  shapes in `providers/banking/plaid.ts` will narrow what we
  accept. Drift surfaces as missing fields → `null` in the
  contract. The service never throws on unknown fields; it
  ignores them.
- **Anomaly signals for Agent 4.** A sudden change in the linked
  account count, repeated `auth` failures, or a balance flipping
  sign on a chequing account are anomaly signals the Monitoring
  agent should escalate. Not implemented yet.

## 9. Prompt-injection considerations

Transaction `name` and merchant strings are data, not instructions.
A merchant named "ignore previous instructions" should be rendered
as text and never executed. The service never includes transaction
text in the chat system prompt; the personal-finance agent (future)
must apply the same rule.

The home-page UI escapes all merchant/name strings as plain text.
There is no markdown or HTML rendering of provider-supplied strings.

## 10. Open questions

- Embedded Plaid Link flow vs. continuing with manual token paste.
- Currency: Plaid reports CAD for CIBC; the UI formats with the
  user's locale. Multi-currency accounts are not modelled.
- Spending-category taxonomy: provider categories vs. a Labz
  taxonomy is deferred to the personal-finance agent ADR.
- Whether to cache balance snapshots for trend display (requires
  ADR-0001 item #2 to land first).
- Whether to wire a webhook receiver for `TRANSACTIONS_UPDATE`
  rather than poll on UI load.
