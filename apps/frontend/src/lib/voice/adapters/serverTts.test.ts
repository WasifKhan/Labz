// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WAZ_VOICE_PROFILE } from "../profile";

import { ServerTtsAdapter } from "./serverTts";

/**
 * ServerTtsAdapter tests (ADR-0020).
 *
 * `fetch`, `Audio`, and `URL.createObjectURL` are stubbed — the
 * adapter is verified by what it sends to the backend and how it
 * handles the response. The real OpenAI call is the backend's
 * responsibility and is covered by apps/backend/test/voice.test.ts.
 */

class FakeAudio {
  static playError: unknown = null;
  src = "";
  preload = "";
  volume = 1;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private listeners: Record<string, Array<() => void>> = {};
  constructor(src: string) {
    this.src = src;
  }
  addEventListener(name: string, cb: () => void) {
    (this.listeners[name] ??= []).push(cb);
  }
  removeAttribute() {
    this.src = "";
  }
  load() {
    /* noop */
  }
  pause() {
    /* noop */
  }
  play() {
    if (FakeAudio.playError) return Promise.reject(FakeAudio.playError);
    return Promise.resolve();
  }
}

const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_AUDIO = (globalThis as { Audio?: unknown }).Audio;

beforeEach(() => {
  FakeAudio.playError = null;
  (globalThis as { Audio: unknown }).Audio = FakeAudio;
  globalThis.URL.createObjectURL = vi.fn(() => "blob:fake");
  globalThis.URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  (globalThis as { Audio?: unknown }).Audio = ORIGINAL_AUDIO;
  vi.restoreAllMocks();
});

describe("ServerTtsAdapter.isAvailable", () => {
  it("reports available when fetch + Audio + URL are present", () => {
    globalThis.fetch = vi.fn();
    const a = new ServerTtsAdapter();
    expect(a.isAvailable()).toBe(true);
  });
});

describe("ServerTtsAdapter.speak", () => {
  it("POSTs to /api/voice/speak with the profile stylePrompt as instructions", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(new Blob([new Uint8Array([1, 2, 3])], { type: "audio/mpeg" }), {
        status: 200,
        headers: { "Content-Type": "audio/mpeg" },
      }),
    );
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const adapter = new ServerTtsAdapter();
    adapter.speak("Hey Wasif, you're back.", WAZ_VOICE_PROFILE);
    // Microtask flush so the fire-and-forget fetch + blob() resolve.
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const call = fetchSpy.mock.calls[0]!;
    expect(call[0]).toMatch(/\/api\/voice\/speak$/);
    const init = call[1] as RequestInit;
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe(
      "application/json",
    );
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body.text).toBe("Hey Wasif, you're back.");
    expect(body.profileId).toBe(WAZ_VOICE_PROFILE.id);
    // The stylePrompt drives the chill / young-adult delivery on the
    // neural-TTS adapter; verify it surfaces in instructions.
    expect(String(body.instructions).toLowerCase()).toMatch(
      /(chill|laid[- ]?back|young|toronto|north american)/,
    );
  });

  it("silently no-ops on non-2xx responses and logs provider failure", async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 503 }));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const adapter = new ServerTtsAdapter();
    expect(() => adapter.speak("hi", WAZ_VOICE_PROFILE)).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchSpy).toHaveBeenCalled();
  });

  it("silently no-ops when fetch itself rejects", async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new Error("network down")) as unknown as typeof fetch;
    const adapter = new ServerTtsAdapter();
    expect(() => adapter.speak("hi", WAZ_VOICE_PROFILE)).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
  });

  it("classifies browser autoplay rejection separately from provider failure", async () => {
    const { subscribeVoiceStatus } = await import("../status");
    const reasons: string[] = [];
    const unsubscribe = subscribeVoiceStatus((event) => reasons.push(event.reason));
    FakeAudio.playError = new DOMException("gesture required", "NotAllowedError");
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(new Blob([new Uint8Array([1])], { type: "audio/mpeg" }), {
        status: 200,
      }),
    ) as unknown as typeof fetch;
    const adapter = new ServerTtsAdapter();
    adapter.speak("hi", WAZ_VOICE_PROFILE);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    unsubscribe();
    expect(reasons).toContain("autoplay-required");
    expect(reasons).not.toContain("voice-provider-failure");
  });

  it("does not include the OpenAI key or any other secret in the request body", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(new Blob([new Uint8Array([1])], { type: "audio/mpeg" }), {
        status: 200,
      }),
    );
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const adapter = new ServerTtsAdapter();
    adapter.speak("hi", WAZ_VOICE_PROFILE);
    await new Promise((r) => setTimeout(r, 0));
    const body = JSON.parse(
      (fetchSpy.mock.calls[0]![1] as RequestInit).body as string,
    ) as Record<string, unknown>;
    expect(JSON.stringify(body)).not.toMatch(/sk-|OPENAI|API_KEY|Bearer/i);
  });
});
