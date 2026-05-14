import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  GOOGLE_REQUESTED_SCOPES,
  validateScopeString,
} from "../src/providers/google/scopes.js";
import {
  GoogleOAuthClient,
  InMemoryTokenStore,
} from "../src/providers/google/index.js";

/**
 * ADR-0009 §1 — authorized scope set & forbidden scope guard.
 *
 * The ADR table lists exactly:
 *   - identity triple: openid, email, profile
 *   - https://www.googleapis.com/auth/gmail.modify
 *   - https://www.googleapis.com/auth/calendar
 *   - https://www.googleapis.com/auth/drive
 *   - https://www.googleapis.com/auth/documents
 *   - https://www.googleapis.com/auth/contacts
 *
 * Still forbidden:
 *   - Workspace admin scopes (admin.directory.*, admin.reports.*, …)
 *   - drive.scripts (Apps Script)
 *   - gmail.metadata (push)
 *   - gmail.settings.basic / gmail.settings.sharing (settings)
 *   - any admin.* scope
 *
 * Bootstrap MUST accept a refresh token carrying the new allowed
 * scopes and MUST reject one carrying any forbidden scope.
 */

const ADR_0009_REQUIRED = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/calendar",
  "https://www.googleapis.com/auth/drive",
  "https://www.googleapis.com/auth/documents",
  "https://www.googleapis.com/auth/contacts",
] as const;

const FORBIDDEN_CASES: Array<{ label: string; scope: string }> = [
  // Workspace admin scopes
  {
    label: "admin.directory.user",
    scope: "https://www.googleapis.com/auth/admin.directory.user",
  },
  {
    label: "admin.directory.group",
    scope: "https://www.googleapis.com/auth/admin.directory.group",
  },
  {
    label: "admin.reports.audit.readonly",
    scope: "https://www.googleapis.com/auth/admin.reports.audit.readonly",
  },
  {
    label: "admin.datatransfer",
    scope: "https://www.googleapis.com/auth/admin.datatransfer",
  },
  // Apps Script
  {
    label: "drive.scripts",
    scope: "https://www.googleapis.com/auth/drive.scripts",
  },
  // Gmail push / metadata
  {
    label: "gmail.metadata",
    scope: "https://www.googleapis.com/auth/gmail.metadata",
  },
  // Gmail settings
  {
    label: "gmail.settings.basic",
    scope: "https://www.googleapis.com/auth/gmail.settings.basic",
  },
  {
    label: "gmail.settings.sharing",
    scope: "https://www.googleapis.com/auth/gmail.settings.sharing",
  },
];

describe("ADR-0009 §1 — GOOGLE_REQUESTED_SCOPES contract", () => {
  it("contains every required scope from the §1 table", () => {
    for (const required of ADR_0009_REQUIRED) {
      assert.ok(
        GOOGLE_REQUESTED_SCOPES.includes(required),
        `GOOGLE_REQUESTED_SCOPES is missing "${required}" — ADR-0009 §1 ` +
          "lists exactly these six surface scopes plus the identity triple.",
      );
    }
  });

  it("matches the §1 set EXACTLY — no extras, no omissions", () => {
    const got = [...GOOGLE_REQUESTED_SCOPES].sort();
    const want = [...ADR_0009_REQUIRED].sort();
    assert.deepEqual(
      got,
      want,
      "GOOGLE_REQUESTED_SCOPES must equal the ADR-0009 §1 nine-element set " +
        "(identity triple + six surface scopes). Extras would silently widen " +
        "consent; omissions break the connected surfaces.",
    );
  });

  it("does NOT include any read-only-only scope that ADR-0009 §1 supersedes", () => {
    // ADR-0009 §1 notes that gmail.modify SUBSUMES gmail.readonly,
    // gmail.send, gmail.compose, gmail.labels. Asking for both would
    // be redundant and confuse the consent screen.
    const superseded = [
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/gmail.send",
      "https://www.googleapis.com/auth/gmail.compose",
      "https://www.googleapis.com/auth/gmail.labels",
      "https://www.googleapis.com/auth/calendar.readonly",
      "https://www.googleapis.com/auth/drive.metadata.readonly",
      "https://www.googleapis.com/auth/drive.readonly",
      "https://www.googleapis.com/auth/documents.readonly",
      "https://www.googleapis.com/auth/contacts.readonly",
    ];
    for (const s of superseded) {
      assert.ok(
        !GOOGLE_REQUESTED_SCOPES.includes(s),
        `GOOGLE_REQUESTED_SCOPES must not include "${s}"; ADR-0009 §1 ` +
          "subsumes it under the wider scope.",
      );
    }
  });
});

describe("ADR-0009 §1 — validateScopeString accepts authorized scopes", () => {
  it("accepts the full ADR-0009 §1 scope set as one space-separated string", () => {
    const v = validateScopeString(ADR_0009_REQUIRED.join(" "));
    assert.equal(v.ok, true, `Expected ok, got forbidden: ${v.forbidden.join(", ")}`);
    assert.deepEqual(v.forbidden, []);
  });

  for (const scope of ADR_0009_REQUIRED) {
    it(`accepts "${scope}" individually`, () => {
      const v = validateScopeString(scope);
      assert.equal(v.ok, true, `Expected ok, got forbidden: ${v.forbidden.join(", ")}`);
    });
  }
});

describe("ADR-0009 §1 — validateScopeString rejects forbidden scopes", () => {
  for (const c of FORBIDDEN_CASES) {
    it(`rejects "${c.label}"`, () => {
      // Mix the forbidden scope with the authorized set so the failure
      // mode is "one bad apple", not "nothing was valid".
      const mixed = `${ADR_0009_REQUIRED.join(" ")} ${c.scope}`;
      const v = validateScopeString(mixed);
      assert.equal(
        v.ok,
        false,
        `validateScopeString must reject "${c.scope}"; ADR-0009 §1 keeps ` +
          "Workspace admin, Apps Script, Gmail push, and Gmail settings forbidden.",
      );
      assert.ok(
        v.forbidden.some((s) => s === c.scope),
        `forbidden list should include "${c.scope}", got [${v.forbidden.join(", ")}]`,
      );
    });
  }

  it("rejects ANY admin.* scope (parameterized fragment guard)", () => {
    // ADR-0009 §1 says "any admin.* scope" remains forbidden. Test a
    // hypothetical future admin scope we haven't enumerated.
    const v = validateScopeString(
      "openid email https://www.googleapis.com/auth/admin.somethingnewinvented",
    );
    assert.equal(v.ok, false);
    assert.ok(v.forbidden.length >= 1);
  });
});

// ---------- Bootstrap test ----------------------------------------------

describe("ADR-0009 §6 — ensureBootstrapped / refresh token scope check", () => {
  function mockFetch(scope: string, status = 200): typeof fetch {
    return (((url: string | URL | Request) => {
      const s = String(url);
      if (s.includes("/token")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              access_token: "at",
              expires_in: 3600,
              scope,
              token_type: "Bearer",
            }),
            { status, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(new Response("not-mocked", { status: 404 }));
    }) as unknown) as typeof fetch;
  }

  it("ACCEPTS a refresh token whose scope matches the ADR-0009 §1 set", async () => {
    const store = new InMemoryTokenStore();
    const client = new GoogleOAuthClient(
      { clientId: "cid", clientSecret: "csec", redirectUri: "https://example.test/cb" },
      store,
      mockFetch(ADR_0009_REQUIRED.join(" ")),
    );
    const tokens = await client.bootstrapFromRefreshToken("seed-refresh");
    assert.equal(tokens.bootstrappedFromEnv, true);
    const persisted = await store.load();
    assert.ok(persisted, "tokens must be persisted on a valid bootstrap");
    assert.equal(persisted?.refreshToken, "seed-refresh");
  });

  it("REJECTS a refresh token carrying a Workspace admin scope", async () => {
    const store = new InMemoryTokenStore();
    const client = new GoogleOAuthClient(
      { clientId: "cid", clientSecret: "csec", redirectUri: "https://example.test/cb" },
      store,
      mockFetch(
        `${ADR_0009_REQUIRED.join(" ")} https://www.googleapis.com/auth/admin.directory.user`,
      ),
    );
    await assert.rejects(
      () => client.bootstrapFromRefreshToken("seed-refresh"),
      /forbidden|widened|admin/i,
      "bootstrap MUST reject a token whose scope includes admin.directory.user",
    );
    assert.equal(
      await store.exists(),
      false,
      "no tokens should be persisted when scope check fails",
    );
  });

  it("REJECTS a refresh token carrying drive.scripts", async () => {
    const store = new InMemoryTokenStore();
    const client = new GoogleOAuthClient(
      { clientId: "cid", clientSecret: "csec", redirectUri: "https://example.test/cb" },
      store,
      mockFetch(
        `${ADR_0009_REQUIRED.join(" ")} https://www.googleapis.com/auth/drive.scripts`,
      ),
    );
    await assert.rejects(
      () => client.bootstrapFromRefreshToken("seed-refresh"),
      /forbidden|widened|scripts/i,
    );
    assert.equal(await store.exists(), false);
  });

  it("REJECTS a refresh token carrying gmail.metadata (push)", async () => {
    const store = new InMemoryTokenStore();
    const client = new GoogleOAuthClient(
      { clientId: "cid", clientSecret: "csec", redirectUri: "https://example.test/cb" },
      store,
      mockFetch(
        `${ADR_0009_REQUIRED.join(" ")} https://www.googleapis.com/auth/gmail.metadata`,
      ),
    );
    await assert.rejects(
      () => client.bootstrapFromRefreshToken("seed-refresh"),
      /forbidden|widened|metadata/i,
    );
  });

  it("REJECTS a refresh token carrying gmail.settings.basic", async () => {
    const store = new InMemoryTokenStore();
    const client = new GoogleOAuthClient(
      { clientId: "cid", clientSecret: "csec", redirectUri: "https://example.test/cb" },
      store,
      mockFetch(
        `${ADR_0009_REQUIRED.join(" ")} https://www.googleapis.com/auth/gmail.settings.basic`,
      ),
    );
    await assert.rejects(
      () => client.bootstrapFromRefreshToken("seed-refresh"),
      /forbidden|widened|settings/i,
    );
  });
});
