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

describe("validateScopeString", () => {
  it("accepts the foundation-slice scope set", () => {
    const r = validateScopeString(
      "openid email profile " +
        "https://www.googleapis.com/auth/gmail.readonly " +
        "https://www.googleapis.com/auth/calendar.readonly " +
        "https://www.googleapis.com/auth/drive.metadata.readonly",
    );
    assert.equal(r.ok, true);
    assert.equal(r.forbidden.length, 0);
  });

  it("rejects modify-scope expansion", () => {
    const r = validateScopeString(
      "openid https://www.googleapis.com/auth/gmail.modify",
    );
    assert.equal(r.ok, false);
    assert.ok(r.forbidden.some((s) => s.includes("gmail.modify")));
  });

  it("rejects broad drive scope while accepting drive.metadata.readonly", () => {
    const r = validateScopeString(
      "openid https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/drive.metadata.readonly",
    );
    assert.equal(r.ok, false);
    assert.ok(r.forbidden.some((s) => s.endsWith("auth/drive")));
  });
});

describe("FileTokenStore", () => {
  let dir: string;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), "waz-tokens-"));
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
    assert.ok(a.url.includes("scope=") && a.url.includes("gmail.readonly"));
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

  it("refuses to persist tokens when scope was widened", async () => {
    const store = new InMemoryTokenStore();
    const f = mockFetch(() =>
      new Response(
        JSON.stringify({
          access_token: "at",
          refresh_token: "rt",
          expires_in: 3600,
          scope: "https://www.googleapis.com/auth/gmail.modify",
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
                  { email: "wasif@tilt.app", self: true },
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
