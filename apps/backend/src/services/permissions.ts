// Façade — see ./permissions/core.ts and ./permissions/_types.ts.
// Per-domain catalogs live in ./permissions/catalog-*.ts.
//
// External consumers continue to import from this path; the surface
// is identical (Principal, ActionDescriptor, describeAction,
// AuthorizationOutcome, authorize, AssertAllowOptions, assertAllow,
// auditAction).

export type {
  Principal,
  ActionDescriptor,
  AuthorizationOutcome,
  AssertAllowOptions,
} from "./permissions/_types.js";

export {
  describeAction,
  authorize,
  assertAllow,
  auditAction,
} from "./permissions/core.js";
