# Banking — local setup (Plaid)

This guide is the practical companion to
[`banking.md`](./banking.md) and [ADR-0008](../adr/0008-banking-foundation.md).
It walks Labeeb through linking CIBC to a local Labz instance.

> ⚠ The credentials below give Labz read access to Labeeb's CIBC
> accounts. Treat them like any other secret. Never commit them.
> `.env` is git-ignored; the `.env.example` file in this repo only
> contains placeholders.

## 1. Create a Plaid account

1. Go to <https://dashboard.plaid.com/signup>. The Sandbox tier is
   free.
2. After signup, open **Team Settings → Keys**. Copy:
   - `client_id`
   - `Sandbox secret` (and later `Development` / `Production` secret
     depending on the environment you intend to use)
3. Pick the environment you want to start with. Recommend
   `sandbox` first — it returns fake institution data so you can
   smoke-test the integration without exposing real CIBC data.

## 2. Enable the products Labz needs (and only those)

In Plaid Dashboard, under **Team Settings → API**, ensure the
following products are enabled on the integration:

- ✅ `accounts`
- ✅ `transactions`
- ✅ `liabilities`
- ❌ `auth`
- ❌ `transfer`
- ❌ `payment_initiation`
- ❌ `assets`

The Plaid product list determines what tokens Plaid mints. Keeping
the disallowed products off limits the surface even if a bug
accidentally added an endpoint to the provider.

## 3. Link CIBC (manual, out-of-band for this slice)

Labz does **not** embed Plaid Link in the UI yet (deferred to a
future ADR). Use one of:

### Option A — Plaid Quickstart (recommended for local dev)

1. `git clone https://github.com/plaid/quickstart && cd quickstart`
2. Set `PLAID_CLIENT_ID` and `PLAID_SECRET` in the Quickstart
   `.env`.
3. Set `PLAID_ENV=sandbox` (or `development` / `production`).
4. Set `PLAID_PRODUCTS=transactions,liabilities` (Labz's actual
   needs — DO NOT include `transfer`).
5. Run the Quickstart with `make up`, open the served page, click
   **Launch Link**, and walk through the CIBC connection.
6. Copy the **access token** the Quickstart prints after exchange.

### Option B — Plaid Sandbox public token (for tests only)

1. `POST https://sandbox.plaid.com/sandbox/public_token/create`
   with `{ "institution_id": "ins_127989", "initial_products":
   ["transactions","liabilities"], "client_id": "...", "secret":
   "..." }` (use any sandbox institution id — CIBC is `ins_127989`
   at the time of writing; check Plaid docs).
2. Exchange the public token via
   `POST https://sandbox.plaid.com/item/public_token/exchange`.
3. Copy the resulting `access_token`.

## 4. Configure Labz

Open `apps/backend/.env` (or root `.env` — `dotenv` reads from CWD
of the backend). Set:

```bash
BANKING_PROVIDER=plaid
BANKING_INSTITUTION_NAME=CIBC
PLAID_CLIENT_ID=<your client id>
PLAID_CLIENT_SECRET=<your env-specific secret>
PLAID_ENV=sandbox            # or development / production
PLAID_ACCESS_TOKEN=<the access token from step 3>
# Optional: narrow the panel to specific CIBC account ids.
BANKING_ACCOUNT_IDS=
# Optional: tweak the recent-purchases lookback window (default 14).
BANKING_RECENT_WINDOW_DAYS=14
```

Restart the backend.

## 5. Verify

```bash
curl http://localhost:4000/api/banking/health
```

A healthy response looks like:

```json
{
  "provider": "plaid",
  "configuration": "ready",
  "authenticated": true,
  "linked": true,
  "moneyMovementEnabled": false,
  "authorizingAdr": "ADR-0008",
  "...": "..."
}
```

If `configuration === "not-configured"` or `"missing-token"`, the
relevant env var is missing. If `lastErrorType === "auth"`, the
access token has expired or the item needs re-link — repeat Step 3.

## 6. Local-dev mode without a real Plaid account

```bash
BANKING_PROVIDER=mock
BANKING_INSTITUTION_NAME=CIBC
```

The mock provider returns clearly-invented data. The frontend
labels the card as **test mode** with a visible warning. Do NOT
use mock mode in any environment Labeeb might confuse with real
data.

## 7. Money-movement reminder

This slice is read-only by architecture. There are no Pay /
Transfer / Bill-Pay routes, no money-movement methods on
`BankingService`, no `banking.transfer.*` action classes in the
permissions catalog. Adding any of those requires a new ADR. See
[ADR-0008](../adr/0008-banking-foundation.md) §6 and root
`CLAUDE.md` §12.

## 8. Disconnect / revoke

To disconnect:

- Delete the linked item in **Plaid Dashboard → Items**, **or**
- Remove `PLAID_ACCESS_TOKEN` from `.env` and restart the backend.

After revocation, the home-page banking card shows `disconnected`
with the safe reason from `BankingHealth.lastErrorMessageSafe`. No
cached banking data remains in this slice (state is in-process
only).
