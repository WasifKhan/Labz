// Façade — the actual implementations live in the seven per-domain
// submodules. See ./_base.ts, ./_gmail-helpers.ts,
// ./_calendar-helpers.ts, ./_drive-helpers.ts, ./_docs-helpers.ts,
// ./_contacts-helpers.ts, ./_shared-helpers.ts.
//
// External consumers continue to import from this path; the public
// surface is identical (GoogleMutationsDependencies,
// GoogleMutationsBase, toEnvelope, actorSurface, plus the per-domain
// helper functions and constants).

export * from "./_base.js";
export * from "./_gmail-helpers.js";
export * from "./_calendar-helpers.js";
export * from "./_drive-helpers.js";
export * from "./_docs-helpers.js";
export * from "./_contacts-helpers.js";
export * from "./_shared-helpers.js";
