import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { GreenhouseProvider } from "../src/providers/jobs/greenhouse.js";
import { LeverProvider } from "../src/providers/jobs/lever.js";
import { AshbyProvider } from "../src/providers/jobs/ashby.js";
import type { ProviderConfig, ProviderSubmitInput } from "../src/providers/jobs/types.js";

/**
 * ADR-0017 wire-submit tests.
 *
 * These cover the per-provider POST helpers in isolation: the
 * request URL, method, and body shape produced by each provider for
 * the public embedding-style submit endpoint. The actual `fetch`
 * call is mocked via `ProviderConfig.fetchImpl` so no network
 * traffic ever leaves the process.
 */

interface CapturedRequest {
  url: string;
  method: string | undefined;
  headers: HeadersInit | undefined;
  body: BodyInit | null | undefined;
}

function captureFetch(status: number, text = "ok") {
  const captured: CapturedRequest[] = [];
  const fetchImpl = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ) => {
    captured.push({
      url: typeof url === "string" ? url : String(url),
      method: init?.method,
      headers: init?.headers,
      body: init?.body,
    });
    return new Response(text, { status });
  }) as unknown as typeof fetch;
  return { fetchImpl, captured };
}

function input(externalId: string): ProviderSubmitInput {
  return {
    externalId,
    contact: {
      firstName: "Wasif",
      lastName: "Khan",
      email: "wasif@example.invalid",
      phone: "+14165550000",
      location: "Toronto, ON",
      linkedinUrl: "https://linkedin.com/in/wasif",
      portfolioUrl: null,
      githubUrl: null,
    },
    resume: {
      bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]), // "%PDF"
      ref: {
        id: "drive-1",
        source: "drive",
        name: "Resume-Wasif.pdf",
        mimeType: "application/pdf",
        webViewLink: "https://drive.google.com/file/d/drive-1",
      },
    },
    coverLetter: { bytes: null, ref: null },
    customAnswers: [
      { questionId: "q1", label: "Why?", value: "I build agentic AI." },
    ],
  };
}

async function extractFormData(body: BodyInit | null | undefined): Promise<FormData> {
  // node-fetch / undici Body is a Request-compatible source. Wrap
  // it in a Response so we can call .formData() in tests.
  return await new Response(body as BodyInit).formData();
}

describe("GreenhouseProvider.submitApplication (ADR-0017)", () => {
  it("POSTs multipart to the embed endpoint with the configured slug", async () => {
    const { fetchImpl, captured } = captureFetch(200);
    const cfg: ProviderConfig = {
      mode: "live",
      liveBoardSlug: "anthropic",
      timeoutMs: 1000,
      fetchImpl,
    };
    const p = new GreenhouseProvider(cfg);
    const out = await p.submitApplication(input("gh-42"));
    assert.equal(out.ok, true);
    assert.equal(out.httpStatus, 200);
    assert.equal(out.endpointShape, "greenhouse:embedded-apply");
    assert.equal(captured.length, 1);
    assert.equal(captured[0]!.method, "POST");
    assert.equal(
      captured[0]!.url,
      "https://boards-api.greenhouse.io/v1/boards/anthropic/jobs/gh-42",
    );
    const form = await extractFormData(captured[0]!.body);
    assert.equal(form.get("first_name"), "Wasif");
    assert.equal(form.get("last_name"), "Khan");
    assert.equal(form.get("email"), "wasif@example.invalid");
    assert.equal(form.get("phone"), "+14165550000");
    assert.ok(form.get("resume"), "must include the resume file");
    assert.equal(form.get("question_q1"), "I build agentic AI.");
  });

  it("routes to the stamped slug when externalId carries one", async () => {
    const { fetchImpl, captured } = captureFetch(200);
    const cfg: ProviderConfig = {
      mode: "live",
      liveBoardSlug: "primary-co",
      liveBoardSlugs: ["primary-co", "cohere"],
      timeoutMs: 1000,
      fetchImpl,
    };
    const p = new GreenhouseProvider(cfg);
    await p.submitApplication(input("cohere::gh-99"));
    assert.equal(
      captured[0]!.url,
      "https://boards-api.greenhouse.io/v1/boards/cohere/jobs/gh-99",
    );
  });

  it("surfaces a non-2xx response as ok=false without throwing", async () => {
    const { fetchImpl } = captureFetch(422, '{"errors":["resume required"]}');
    const cfg: ProviderConfig = {
      mode: "live",
      liveBoardSlug: "anthropic",
      timeoutMs: 1000,
      fetchImpl,
    };
    const p = new GreenhouseProvider(cfg);
    const out = await p.submitApplication(input("gh-1"));
    assert.equal(out.ok, false);
    assert.equal(out.httpStatus, 422);
    assert.match(out.reason, /HTTP 422/);
  });
});

describe("LeverProvider.submitApplication (ADR-0017)", () => {
  it("POSTs to the embed-apply URL with name/email/resume", async () => {
    const { fetchImpl, captured } = captureFetch(200);
    const cfg: ProviderConfig = {
      mode: "live",
      liveBoardSlug: "mistral",
      timeoutMs: 1000,
      fetchImpl,
    };
    const p = new LeverProvider(cfg);
    const out = await p.submitApplication(input("lv-abc"));
    assert.equal(out.ok, true);
    assert.equal(out.endpointShape, "lever:embedded-apply");
    assert.equal(captured[0]!.url, "https://jobs.lever.co/mistral/lv-abc/apply");
    const form = await extractFormData(captured[0]!.body);
    assert.equal(form.get("name"), "Wasif Khan");
    assert.equal(form.get("email"), "wasif@example.invalid");
    assert.equal(form.get("urls[LinkedIn]"), "https://linkedin.com/in/wasif");
    assert.ok(form.get("resume"), "must include the resume file");
  });
});

describe("AshbyProvider.submitApplication (ADR-0017)", () => {
  it("POSTs to the posting-api application URL with jobId + applicant fields", async () => {
    const { fetchImpl, captured } = captureFetch(200);
    const cfg: ProviderConfig = {
      mode: "live",
      liveBoardSlug: "ramp",
      timeoutMs: 1000,
      fetchImpl,
    };
    const p = new AshbyProvider(cfg);
    const out = await p.submitApplication(input("ash-xyz"));
    assert.equal(out.ok, true);
    assert.equal(out.endpointShape, "ashby:embedded-apply");
    assert.equal(
      captured[0]!.url,
      "https://api.ashbyhq.com/posting-api/job-board/ramp/application",
    );
    const form = await extractFormData(captured[0]!.body);
    assert.equal(form.get("jobId"), "ash-xyz");
    assert.equal(form.get("name"), "Wasif Khan");
    assert.equal(form.get("email"), "wasif@example.invalid");
    assert.equal(form.get("fieldSubmissions[q1]"), "I build agentic AI.");
  });

  it("falls back to resumeUrl when no bytes are provided", async () => {
    const { fetchImpl, captured } = captureFetch(200);
    const cfg: ProviderConfig = {
      mode: "live",
      liveBoardSlug: "ramp",
      timeoutMs: 1000,
      fetchImpl,
    };
    const p = new AshbyProvider(cfg);
    const i = input("ash-1");
    i.resume.bytes = null;
    await p.submitApplication(i);
    const form = await extractFormData(captured[0]!.body);
    assert.equal(form.get("resume"), null);
    assert.equal(
      form.get("resumeUrl"),
      "https://drive.google.com/file/d/drive-1",
    );
  });

  it("fails cleanly when no slug is configured", async () => {
    const { fetchImpl, captured } = captureFetch(200);
    const cfg: ProviderConfig = {
      mode: "live",
      liveBoardSlug: null,
      timeoutMs: 1000,
      fetchImpl,
    };
    const p = new AshbyProvider(cfg);
    const out = await p.submitApplication(input("ash-1"));
    assert.equal(out.ok, false);
    assert.equal(captured.length, 0, "no wire call when slug missing");
    assert.match(out.reason, /slug/i);
  });
});

describe("Wire submit — network error handling", () => {
  it("turns a thrown fetch error into ok=false", async () => {
    const fetchImpl = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const cfg: ProviderConfig = {
      mode: "live",
      liveBoardSlug: "anthropic",
      timeoutMs: 1000,
      fetchImpl,
    };
    const p = new GreenhouseProvider(cfg);
    const out = await p.submitApplication(input("gh-1"));
    assert.equal(out.ok, false);
    assert.equal(out.httpStatus, null);
    assert.match(out.reason, /failed/i);
  });
});
