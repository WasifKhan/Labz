import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FileTokenStore,
  GoogleOAuthClient,
  InMemoryTokenStore,
  OAuthScopeWidenedError,
  validateScopeString,
} from "../src/providers/google/index.js";
import { CalendarClient, DriveClient, GmailClient } from "../src/providers/google/surfaces.js";

/**
 * Connector-level tests. These cover the pure logic (scope
 * validation, token-file IO, OAuth client behaviour, surface
 * response minimisation) with a mocked `fetch`. No live calls.
 */

describe("validateScopeString (ADR-0009 §1 allowlist)", () => {
  it("accepts the ADR-0009 §1 six-scope set", () => {
    const r = validateScopeString(
      "openid email profile " +
        "https://www.googleapis.com/auth/gmail.modify " +
        "https://www.googleapis.com/auth/calendar " +
        "https://www.googleapis.com/auth/drive " +
        "https://www.googleapis.com/auth/documents " +
        "https://www.googleapis.com/auth/contacts",
    );
    assert.equal(r.ok, true);
    assert.equal(r.forbidden.length, 0);
  });

  it("accepts the legacy ADR-0004 read-only subset (subsumed by ADR-0009)", () => {
    const r = validateScopeString(
      "openid email profile " +
        "https://www.googleapis.com/auth/gmail.readonly " +
        "https://www.googleapis.com/auth/calendar.readonly " +
        "https://www.googleapis.com/auth/drive.metadata.readonly",
    );
    assert.equal(r.ok, true);
    assert.equal(r.forbidden.length, 0);
  });

  it("accepts gmail.modify (ADR-0009 §1 widens beyond ADR-0004's readonly slice)", () => {
    const r = validateScopeString(
      "openid https://www.googleapis.com/auth/gmail.modify",
    );
    assert.equal(r.ok, true, `expected accept, got forbidden: ${r.forbidden.join(", ")}`);
  });

  it("accepts the broad drive scope (ADR-0009 §1 authorizes auth/drive)", () => {
    const r = validateScopeString(
      "openid https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/drive.metadata.readonly",
    );
    assert.equal(r.ok, true, `expected accept, got forbidden: ${r.forbidden.join(", ")}`);
  });

  it("still rejects admin-directory scopes (never authorized)", () => {
    const r = validateScopeString(
      "openid https://www.googleapis.com/auth/admin.directory.user",
    );
    assert.equal(r.ok, false);
    assert.ok(r.forbidden.some((s) => s.includes("admin.directory")));
  });

  it("still rejects gmail.metadata (push / Pub-Sub watch is never authorized)", () => {
    const r = validateScopeString(
      "openid https://www.googleapis.com/auth/gmail.metadata",
    );
    assert.equal(r.ok, false);
    assert.ok(r.forbidden.some((s) => s.includes("gmail.metadata")));
  });

  it("still rejects gmail.settings.* (account-config changes are §12-blocked)", () => {
    const r = validateScopeString(
      "openid https://www.googleapis.com/auth/gmail.settings.basic",
    );
    assert.equal(r.ok, false);
    assert.ok(r.forbidden.some((s) => s.includes("gmail.settings")));
  });
});

describe("FileTokenStore", () => {
  let dir: string;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), "labz-tokens-"));
  });
  after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("round-trips tokens with 0600 permissions and clears cleanly", async () => {
    const path = join(dir, "tokens.json");
    const store = new FileTokenStore(path);
    assert.equal(await store.exists(), false);
    await store.save({
      accessToken: "a",
      refreshToken: "r",
      accessTokenExpiresAt: Date.now() + 60_000,
      scope: "openid email",
      tokenType: "Bearer",
      savedAt: Date.now(),
      bootstrappedFromEnv: false,
    });
    assert.equal(await store.exists(), true);
    const mode = statSync(path).mode & 0o777;
    assert.equal(mode, 0o600, `expected 0600 mode, got 0${mode.toString(8)}`);
    const loaded = await store.load();
    assert.equal(loaded?.accessToken, "a");
    await store.clear();
    assert.equal(await store.exists(), false);
    assert.equal(await store.load(), null);
  });

  it("treats malformed JSON as missing", async () => {
    const path = join(dir, "broken.json");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path, "{ not: json", "utf8");
    const store = new FileTokenStore(path);
    assert.equal(await store.load(), null);
  });
});

describe("GoogleOAuthClient (mocked fetch)", () => {
  function mockFetch(impl: (url: string, init: RequestInit | undefined) => Response) {
    return ((url: string | URL | Request, init?: RequestInit) =>
      Promise.resolve(impl(String(url), init))) as unknown as typeof fetch;
  }

  it("builds an authorization URL with the requested scopes and a single-use state nonce", () => {
    const store = new InMemoryTokenStore();
    const client = new GoogleOAuthClient(
      { clientId: "cid", clientSecret: "csec", redirectUri: "https://example.test/cb" },
      store,
    );
    const a = client.createAuthorizationUrl();
    assert.ok(a.url.includes("client_id=cid"));
    assert.ok(a.url.includes("redirect_uri=https%3A%2F%2Fexample.test%2Fcb"));
    // ADR-0009 §1: consent URL requests gmail.modify, not gmail.readonly.
    assert.ok(a.url.includes("scope=") && a.url.includes("gmail.modify"));
    assert.ok(a.url.includes("access_type=offline"));
    assert.ok(a.url.includes(`state=${encodeURIComponent(a.state)}`));
    assert.equal(client.consumeState(a.state), true);
    assert.equal(client.consumeState(a.state), false, "state must be single-use");
  });

  it("exchanges a code, validates scopes, and persists tokens", async () => {
    const store = new InMemoryTokenStore();
    const f = mockFetch((url, init) => {
      assert.equal(url, "https://oauth2.googleapis.com/token");
      assert.ok(String(init?.body).includes("grant_type=authorization_code"));
      return new Response(
        JSON.stringify({
          access_token: "at",
          refresh_token: "rt",
          expires_in: 3600,
          scope:
            "openid email https://www.googleapis.com/auth/gmail.readonly " +
            "https://www.googleapis.com/auth/calendar.readonly " +
            "https://www.googleapis.com/auth/drive.metadata.readonly",
          token_type: "Bearer",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const client = new GoogleOAuthClient(
      { clientId: "cid", clientSecret: "csec", redirectUri: "https://example.test/cb" },
      store,
      f,
    );
    const tokens = await client.exchangeCode("the-code");
    assert.equal(tokens.accessToken, "at");
    assert.equal(tokens.refreshToken, "rt");
    const persisted = await store.load();
    assert.equal(persisted?.refreshToken, "rt");
  });

  it("refuses to persist tokens when scope was widened beyond the ADR-0009 §1 allowlist", async () => {
    // ADR-0009 §1 lifts gmail.modify, auth/drive, auth/calendar, etc.
    // The widening test now uses a still-forbidden scope: admin.directory
    // (workspace admin surfaces are never authorized).
    const store = new InMemoryTokenStore();
    const f = mockFetch(() =>
      new Response(
        JSON.stringify({
          access_token: "at",
          refresh_token: "rt",
          expires_in: 3600,
          scope:
            "openid https://www.googleapis.com/auth/gmail.modify " +
            "https://www.googleapis.com/auth/admin.directory.user",
          token_type: "Bearer",
        }),
        { status: 200 },
      ),
    );
    const client = new GoogleOAuthClient(
      { clientId: "cid", clientSecret: "csec", redirectUri: "https://example.test/cb" },
      store,
      f,
    );
    await assert.rejects(() => client.exchangeCode("the-code"), OAuthScopeWidenedError);
    assert.equal(await store.exists(), false, "no tokens should be persisted");
  });

  it("refreshes an expired access token, reusing the refresh token", async () => {
    const store = new InMemoryTokenStore();
    let now = 1_700_000_000_000;
    await store.save({
      accessToken: "old",
      refreshToken: "rt",
      accessTokenExpiresAt: now - 1000, // already expired
      scope: "openid https://www.googleapis.com/auth/gmail.readonly",
      tokenType: "Bearer",
      savedAt: now,
      bootstrappedFromEnv: false,
    });
    const f = mockFetch((_url, init) => {
      assert.ok(String(init?.body).includes("grant_type=refresh_token"));
      assert.ok(String(init?.body).includes("refresh_token=rt"));
      return new Response(
        JSON.stringify({
          access_token: "new",
          expires_in: 3600,
          scope: "openid https://www.googleapis.com/auth/gmail.readonly",
          token_type: "Bearer",
        }),
        { status: 200 },
      );
    });
    const client = new GoogleOAuthClient(
      { clientId: "cid", clientSecret: "csec", redirectUri: "https://example.test/cb" },
      store,
      f,
      () => now,
    );
    const tokens = await client.getAccessToken();
    assert.equal(tokens?.accessToken, "new");
    assert.equal(tokens?.refreshToken, "rt", "should reuse refresh token");
  });
});

describe("GmailClient (mocked fetch)", () => {
  it("returns minimised snippets with parsed From headers", async () => {
    const f = (((url: string | URL | Request) => {
      const s = String(url);
      if (s.includes("/users/me/messages?")) {
        return Promise.resolve(
          new Response(JSON.stringify({ messages: [{ id: "m1", threadId: "t1" }] }), {
            status: 200,
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: "m1",
            threadId: "t1",
            internalDate: "1700000000000",
            snippet: "hello there",
            labelIds: ["INBOX", "UNREAD"],
            payload: {
              headers: [
                { name: "From", value: '"Alice" <alice@example.test>' },
                { name: "Subject", value: "subject one" },
              ],
            },
          }),
          { status: 200 },
        ),
      );
    }) as unknown) as typeof fetch;
    const client = new GmailClient({ fetchImpl: f });
    const { items, partialFailures } = await client.listRecentInbox("at", 1);
    assert.equal(items.length, 1);
    assert.equal(items[0]?.fromName, "Alice");
    assert.equal(items[0]?.fromAddress, "alice@example.test");
    assert.equal(items[0]?.subject, "subject one");
    assert.equal(items[0]?.unread, true);
    assert.equal(partialFailures, 0);
  });

  it("treats a single bad message as a partial failure", async () => {
    let n = 0;
    const f = (((url: string | URL | Request) => {
      const s = String(url);
      if (s.includes("/users/me/messages?")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [
                { id: "m1", threadId: "t1" },
                { id: "m2", threadId: "t2" },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      n += 1;
      if (n === 1) return Promise.resolve(new Response("err", { status: 500 }));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: "m2",
            threadId: "t2",
            internalDate: "1700000001000",
            snippet: "ok",
            labelIds: [],
            payload: {
              headers: [{ name: "From", value: "bob@example.test" }, { name: "Subject", value: "two" }],
            },
          }),
          { status: 200 },
        ),
      );
    }) as unknown) as typeof fetch;
    const client = new GmailClient({ fetchImpl: f });
    const { items, partialFailures } = await client.listRecentInbox("at", 2);
    assert.equal(items.length, 1);
    assert.equal(partialFailures, 1);
    assert.equal(items[0]?.fromAddress, "bob@example.test");
  });

  it("paginates full-corpus memory listing and includes spam/trash", async () => {
    const requestedUrls: string[] = [];
    const f = (((url: string | URL | Request) => {
      const s = String(url);
      requestedUrls.push(s);
      if (s.includes("/users/me/messages?") && !s.includes("pageToken=")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              nextPageToken: "next-page",
              messages: [{ id: "m1", threadId: "t1" }],
            }),
            { status: 200 },
          ),
        );
      }
      if (s.includes("/users/me/messages?") && s.includes("pageToken=next-page")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ messages: [{ id: "m2", threadId: "t2" }] }),
            { status: 200 },
          ),
        );
      }
      const id = s.includes("/m1") ? "m1" : "m2";
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id,
            threadId: id === "m1" ? "t1" : "t2",
            internalDate: "1700000000000",
            snippet: "memory",
            labelIds: [],
            payload: {
              headers: [{ name: "From", value: "memory@example.test" }],
            },
          }),
          { status: 200 },
        ),
      );
    }) as unknown) as typeof fetch;

    const client = new GmailClient({ fetchImpl: f });
    const { items, partialFailures } = await client.listAllForMemory("at");

    assert.equal(items.length, 2);
    assert.equal(partialFailures, 0);
    assert.ok(
      requestedUrls
        .filter((u) => u.includes("/users/me/messages?"))
        .every((u) => u.includes("includeSpamTrash=true")),
    );
  });

  it("decodes attachment bytes from base64url via users.messages.attachments.get", async () => {
    const payload = Buffer.from("PDF-stub", "utf8");
    const base64url = payload
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
    let calledWith: string | null = null;
    const f = (((url: string | URL | Request) => {
      const s = String(url);
      calledWith = s;
      return Promise.resolve(
        new Response(
          JSON.stringify({ size: payload.byteLength, data: base64url }),
          { status: 200 },
        ),
      );
    }) as unknown) as typeof fetch;
    const client = new GmailClient({ fetchImpl: f });
    const out = await client.getAttachment("at", "MSG-id", "ATT-id");
    assert.ok(out);
    assert.equal(out!.size, payload.byteLength);
    assert.equal(out!.bytes.toString("utf8"), "PDF-stub");
    assert.match(
      calledWith ?? "",
      /\/users\/me\/messages\/MSG-id\/attachments\/ATT-id/,
    );
  });

  it("returns null on 404 for unknown attachment id", async () => {
    const f = (((_url: string | URL | Request) =>
      Promise.resolve(new Response("not found", { status: 404 }))) as unknown) as typeof fetch;
    const client = new GmailClient({ fetchImpl: f });
    const out = await client.getAttachment("at", "m1", "missing");
    assert.equal(out, null);
  });
});

describe("CalendarClient (mocked fetch)", () => {
  it("minimises attendees to a boolean and exposes all-day flag", async () => {
    const f = (((_url: string | URL | Request) =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                id: "e1",
                summary: "lunch",
                start: { dateTime: "2026-05-14T12:00:00Z" },
                end: { dateTime: "2026-05-14T13:00:00Z" },
                location: "café",
                attendees: [
                  { email: "labeeb@tilt.app", self: true },
                  { email: "external@example.test" },
                ],
              },
              {
                id: "e2",
                summary: "block",
                start: { date: "2026-05-15" },
                end: { date: "2026-05-16" },
              },
            ],
          }),
          { status: 200 },
        ),
      )) as unknown) as typeof fetch;
    const client = new CalendarClient({ fetchImpl: f });
    const { items } = await client.listUpcomingPrimary("at", 5, "2026-05-14T00:00:00Z");
    assert.equal(items.length, 2);
    assert.equal(items[0]?.hasAttendees, true);
    assert.equal(items[0]?.allDay, false);
    assert.equal(items[1]?.allDay, true);
    assert.equal(items[1]?.hasAttendees, false);
  });
});

describe("DriveClient (mocked fetch)", () => {
  it("returns id/name/mime/modified/webViewLink, never owners/permissions", async () => {
    const f = (((_url: string | URL | Request) =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            files: [
              {
                id: "f1",
                name: "notes.md",
                mimeType: "text/markdown",
                modifiedTime: "2026-05-13T20:00:00Z",
                webViewLink: "https://drive.example.test/f1",
                owners: [{ emailAddress: "secret@example.test" }],
              },
            ],
          }),
          { status: 200 },
        ),
      )) as unknown) as typeof fetch;
    const client = new DriveClient({ fetchImpl: f });
    const { items } = await client.listRecent("at", 1);
    assert.equal(items.length, 1);
    assert.equal(items[0]?.id, "f1");
    assert.equal(items[0]?.name, "notes.md");
    assert.equal(items[0]?.webViewLink, "https://drive.example.test/f1");
    // No owner info in the minimised shape:
    assert.equal(("owners" in (items[0] ?? {})) as boolean, false);
  });
});
