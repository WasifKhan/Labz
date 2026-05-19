# routes/ — Scoped Claude Operating Context

Inherits from [`../../CLAUDE.md`](../../CLAUDE.md) (backend) and the
root [`../../../../CLAUDE.md`](../../../../CLAUDE.md). Read those first.

## Contract

The HTTP boundary. Each route module registers one URL family with
Fastify and:

1. Validates the request against the typed contract from
   `@labz/contracts`.
2. Pulls the authenticated principal from the session (ADR-0022)
   via the security middleware.
3. Calls `authorize(actionId, …)` for any action surface, returns
   `403 forbidden` or `409 approval_required` as appropriate.
4. Calls **one** service to do the work.
5. Maps the typed service response or thrown error into the
   contract-shaped HTTP response.

A route module is glue. If a route is composing multiple services
into a workflow, branching on business rules, or reaching into a
provider directly, that logic belongs in a service.

## Allowed imports

- `../services/` — yes, that is the whole point of a route.
- `@labz/contracts` for request / response types.
- `./_body.ts` for shared body / multipart parsing.
- Fastify types.

## Forbidden imports

- `../providers/` — routes never talk to a vendor directly. Even
  for trivial reads, go through the service.
- `../db/` — routes do not read or write the database; persistence
  belongs in a service or repository.
- Another route module — there is no inter-route composition.

## Conventions

- File naming mirrors the URL prefix: `routes/voice.ts` registers
  `/api/voice/*`, `routes/google/gmail-read.ts` registers Gmail reads, etc.
- Use `_body.ts` for any non-trivial body validation. Hand-rolled
  `request.body as Foo` casts are a code-review reject — go through
  the typed parser.
- Approval flow: a route returning `409 approval_required` MUST
  include the `approvalId`; the matching grant-then-execute route
  MUST require the same `approvalId` in the request body and MUST
  let `authorize` enforce freshness — never time-check approvals
  inline in the route.
- A route handler stays under ~40 lines. Past that, the logic has
  drifted into the route; lift it into the service.

## Common mistakes to avoid

- Returning 200 with a JSON error envelope instead of a real HTTP
  status code.
- Logging the raw request body. Routes are the layer most likely
  to see PII in plaintext; treat the body as untrusted and
  unloggable until a service has sanitised it.
- Adding a "debug" or "test" route that bypasses `authorize`.
  Backend `CLAUDE.md` Common Mistakes #4 covers this directly.
- Inventing a response shape rather than extending the contract
  in `packages/contracts/` first.
