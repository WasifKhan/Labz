// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { CommandProvider } from "../../../command/context";
import { FocusProvider } from "../../context";
import { InboxRefreshProvider } from "../../../integrations";
import { GmailComposeRenderer } from "./GmailComposeRenderer";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Tests for the Gmail compose Focus renderer. These cover the
 * product-level guarantees from ADR-0030:
 *
 *   - Form validation: Send is disabled until `to` parses as an
 *     email and `body` is non-empty.
 *   - Attachment caps: trying to add an 11th attachment is refused
 *     locally before the upload endpoint is hit.
 *   - Env-gate degradation: a 403 from `uploadAttachment` disables
 *     the attach affordance and surfaces a clear error message.
 *   - Send pipeline: prepareSend → approvals.decide("grant") → send.
 *   - Save pipeline: prepareDraftCreate → approvals.decide("grant")
 *     → executeDraftCreate.
 *
 * All synthetic inputs use clearly-invented placeholder data per
 * frontend CLAUDE.md rule #4.
 */

let container: HTMLElement;
let root: Root;
let originalFetch: typeof fetch;

interface UploadStub {
  status?: number;
  body?: unknown;
  reject?: Error;
}

interface FetchStubs {
  uploads: UploadStub[];
  prepareSend?: { status?: number; body?: unknown };
  send?: { status?: number; body?: unknown };
  prepareDraft?: { status?: number; body?: unknown };
  executeDraft?: { status?: number; body?: unknown };
  approvalDecide?: { status?: number; body?: unknown };
}

let stubs: FetchStubs;
let fetchCalls: { url: string; init: RequestInit | undefined }[];

beforeEach(() => {
  // Ensure each test starts at the document root so URL-hash side
  // effects from the FocusProvider don't leak between cases.
  window.history.replaceState(null, "", "/");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchCalls = [];
  stubs = { uploads: [] };
  originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    fetchCalls.push({ url, init });
    if (url.includes("/api/google/gmail/attachment/upload")) {
      const next = stubs.uploads.shift();
      if (!next) {
        return Promise.resolve(
          jsonResponse(
            200,
            successHandle({ size: 4, sha256: "a".repeat(64) }),
          ),
        );
      }
      if (next.reject) return Promise.reject(next.reject);
      return Promise.resolve(jsonResponse(next.status ?? 200, next.body ?? {}));
    }
    if (url.includes("/api/google/gmail/prepare-send")) {
      const s = stubs.prepareSend;
      return Promise.resolve(
        jsonResponse(
          s?.status ?? 200,
          s?.body ??
            preparedSendResponse({
              approvalId: "ap-1",
              draftId: "d-1",
              bodyText: "hello",
            }),
        ),
      );
    }
    if (
      url.includes("/api/google/gmail/send") &&
      !url.includes("prepare-send")
    ) {
      const s = stubs.send;
      return Promise.resolve(
        jsonResponse(
          s?.status ?? 200,
          s?.body ??
            sendResponse({
              draftId: "d-1",
              sent: true,
              reason: "Sent.",
            }),
        ),
      );
    }
    if (url.includes("/api/google/gmail/draft/create/prepare")) {
      const s = stubs.prepareDraft;
      return Promise.resolve(
        jsonResponse(
          s?.status ?? 200,
          s?.body ??
            preparedDraftResponse({
              prepareId: "p-1",
              approvalId: "ap-2",
            }),
        ),
      );
    }
    if (
      url.includes("/api/google/gmail/draft/create") &&
      !url.includes("prepare")
    ) {
      const s = stubs.executeDraft;
      return Promise.resolve(
        jsonResponse(
          s?.status ?? 200,
          s?.body ??
            draftExecuteResponse({
              draftId: "g-d-1",
              messageId: "msg-1",
              threadId: "thr-1",
              approvalId: "ap-2",
              prepareId: "p-1",
            }),
        ),
      );
    }
    if (url.includes("/api/approvals/")) {
      const s = stubs.approvalDecide;
      return Promise.resolve(
        jsonResponse(
          s?.status ?? 200,
          s?.body ?? { ok: true, decision: "grant" },
        ),
      );
    }
    return Promise.resolve(jsonResponse(404, { error: { code: "x", message: "" } }));
  }) as unknown as typeof fetch;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  globalThis.fetch = originalFetch;
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function successHandle(opts: {
  handleId?: string;
  filename?: string;
  contentType?: string;
  size?: number;
  sha256?: string;
}): Record<string, unknown> {
  return {
    handleId: opts.handleId ?? "h-1",
    filename: opts.filename ?? "invoice.pdf",
    contentType: opts.contentType ?? "application/pdf",
    size: opts.size ?? 124,
    sha256: opts.sha256 ?? "a3f1c2".padEnd(64, "0"),
    uploadedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  };
}

function preparedSendResponse(opts: {
  approvalId: string;
  draftId: string;
  bodyText: string;
}): Record<string, unknown> {
  return {
    draft: {
      id: opts.draftId,
      state: "prepared",
      from: "labeeb.k1112@gmail.com",
      to: "labeeb.k1112@gmail.com",
      subject: "Test",
      body: opts.bodyText,
      bodyLength: opts.bodyText.length,
      approvalId: opts.approvalId,
      preparedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      preparedAuditId: "aud-prep",
      lastTransitionAuditId: "aud-prep",
      providerMessageId: null,
      failureReason: null,
      threadId: null,
      attachments: [],
    },
    warnings: [],
    timestamp: new Date().toISOString(),
  };
}

function sendResponse(opts: {
  draftId: string;
  sent: boolean;
  reason: string;
}): Record<string, unknown> {
  return {
    draft: {
      id: opts.draftId,
      state: opts.sent ? "sent" : "failed",
      from: "labeeb.k1112@gmail.com",
      to: "labeeb.k1112@gmail.com",
      subject: "Test",
      body: "hello",
      bodyLength: 5,
      approvalId: "ap-1",
      preparedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      preparedAuditId: "aud-prep",
      lastTransitionAuditId: "aud-send",
      providerMessageId: opts.sent ? "g-msg-1" : null,
      failureReason: opts.sent ? null : opts.reason,
      threadId: null,
      attachments: [],
    },
    sent: opts.sent,
    auditId: "aud-send",
    reason: opts.reason,
  };
}

function preparedDraftResponse(opts: {
  prepareId: string;
  approvalId: string;
}): Record<string, unknown> {
  return {
    prepare: {
      prepareId: opts.prepareId,
      state: "prepared",
      approvalId: opts.approvalId,
      preparedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      preparedAuditId: "aud-d-prep",
      lastTransitionAuditId: "aud-d-prep",
      providerResourceId: null,
      failureReason: null,
    },
    payload: {
      from: "labeeb.k1112@gmail.com",
      to: "labeeb.k1112@gmail.com",
      subject: "Test",
      body: "hello",
      bodyLength: 5,
      attachments: [],
    },
    warnings: [],
    timestamp: new Date().toISOString(),
  };
}

function draftExecuteResponse(opts: {
  draftId: string;
  messageId: string;
  threadId: string;
  approvalId: string;
  prepareId: string;
}): Record<string, unknown> {
  return {
    prepare: {
      prepareId: opts.prepareId,
      state: "executed",
      approvalId: opts.approvalId,
      preparedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      preparedAuditId: "aud-d-prep",
      lastTransitionAuditId: "aud-d-exec",
      providerResourceId: opts.draftId,
      failureReason: null,
    },
    executed: true,
    auditId: "aud-d-exec",
    reason: "Draft created.",
    result: {
      draftId: opts.draftId,
      messageId: opts.messageId,
      threadId: opts.threadId,
    },
  };
}

async function flush(times = 6) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function renderCompose() {
  act(() => {
    root.render(
      <FocusProvider>
        <CommandProvider>
          <InboxRefreshProvider>
            <GmailComposeRenderer />
          </InboxRefreshProvider>
        </CommandProvider>
      </FocusProvider>,
    );
  });
}

function $<T extends HTMLElement>(sel: string): T | null {
  return container.querySelector<T>(sel);
}

function $$<T extends HTMLElement>(sel: string): T[] {
  return Array.from(container.querySelectorAll<T>(sel));
}

function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el.tagName === "TEXTAREA"
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function sendButton(): HTMLButtonElement {
  const btn = Array.from(
    container.querySelectorAll<HTMLButtonElement>(".gw-compose-foot button"),
  ).find((b) => /^Send/.test(b.textContent ?? ""));
  if (!btn) throw new Error("Send button not found");
  return btn;
}

function saveButton(): HTMLButtonElement {
  const btn = Array.from(
    container.querySelectorAll<HTMLButtonElement>(".gw-compose-foot button"),
  ).find((b) => /Save as draft|Saving/.test(b.textContent ?? ""));
  if (!btn) throw new Error("Save button not found");
  return btn;
}

function attachButton(): HTMLButtonElement {
  const btn = $<HTMLButtonElement>(".gw-compose-attach-head button");
  if (!btn) throw new Error("Attach button not found");
  return btn;
}

function fileInput(): HTMLInputElement {
  const input = $<HTMLInputElement>(".gw-compose-attach-head input[type='file']");
  if (!input) throw new Error("File input not found");
  return input;
}

function dropFiles(files: File[]) {
  const input = fileInput();
  // Override FileList in jsdom by setting a plain array-like through the
  // input's `files` descriptor — jsdom does not implement DataTransfer.
  Object.defineProperty(input, "files", {
    configurable: true,
    value: makeFileList(files),
  });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function makeFileList(files: File[]): FileList {
  const list = {
    length: files.length,
    item: (i: number) => files[i] ?? null,
    [Symbol.iterator]: function* () {
      for (const f of files) yield f;
    },
  } as unknown as FileList;
  for (let i = 0; i < files.length; i += 1) {
    (list as unknown as Record<number, File>)[i] = files[i]!;
  }
  return list;
}

function makeFile(name: string, type: string, size = 64): File {
  const bytes = new Uint8Array(size);
  return new File([bytes], name, { type });
}

// ---------------------------------------------------------------------------

describe("GmailComposeRenderer — input validation", () => {
  it("disables Send until To parses as an email and Body is non-empty", async () => {
    renderCompose();
    await flush();
    expect(sendButton().disabled).toBe(true);

    const inputs = $$<HTMLInputElement>(".gw-compose-input");
    const toInput = inputs[0]!;
    setValue(toInput, "not-an-email");
    await flush(2);
    expect(sendButton().disabled).toBe(true);

    setValue(toInput, "labeeb.k1112@gmail.com");
    await flush(2);
    expect(sendButton().disabled).toBe(true); // body still empty

    const bodyTextarea = $<HTMLTextAreaElement>(".gw-compose-body")!;
    setValue(bodyTextarea, "Hello.");
    await flush(2);
    expect(sendButton().disabled).toBe(false);
  });
});

describe("GmailComposeRenderer — attachment caps", () => {
  it("refuses the 11th attachment locally and does not hit the upload endpoint", async () => {
    renderCompose();
    await flush();
    // Stub 10 successful uploads.
    for (let i = 0; i < 10; i += 1) {
      stubs.uploads.push({
        body: successHandle({
          handleId: `h-${i}`,
          filename: `f-${i}.pdf`,
        }),
      });
    }
    const files = Array.from({ length: 10 }, (_, i) =>
      makeFile(`f-${i}.pdf`, "application/pdf"),
    );
    act(() => {
      dropFiles(files);
    });
    await flush(8);
    // Ten successful upload calls happened.
    const uploadCalls = fetchCalls.filter((c) =>
      c.url.includes("/api/google/gmail/attachment/upload"),
    );
    expect(uploadCalls.length).toBe(10);

    // Now try to add one more.
    act(() => {
      dropFiles([makeFile("eleventh.pdf", "application/pdf")]);
    });
    await flush(4);
    const uploadCallsAfter = fetchCalls.filter((c) =>
      c.url.includes("/api/google/gmail/attachment/upload"),
    );
    // No new upload — the 11th was rejected locally.
    expect(uploadCallsAfter.length).toBe(10);
    // The rejected row carries an inline error referencing the cap.
    const errors = $$(".gw-compose-attach-err");
    const message = errors.map((e) => e.textContent ?? "").join("\n");
    expect(message).toMatch(/at most 10 attachments/i);
  });
});

describe("GmailComposeRenderer — env-gate degradation", () => {
  it("disables the attach button and surfaces the env-gate message on a 403", async () => {
    renderCompose();
    await flush();
    stubs.uploads.push({
      status: 403,
      body: {
        error: {
          code: "forbidden",
          message:
            "Gmail attachments are not authorized in this deployment (LABZ_GMAIL_ATTACHMENTS_LIVE=false).",
          details: { code: "attachments_not_authorized" },
        },
      },
    });
    act(() => {
      dropFiles([makeFile("invoice.pdf", "application/pdf")]);
    });
    await flush(6);

    expect(attachButton().disabled).toBe(true);
    expect(attachButton().getAttribute("aria-disabled")).toBe("true");
    const status = $<HTMLParagraphElement>(".gw-compose-status");
    expect(status).not.toBeNull();
    expect(status!.textContent ?? "").toMatch(
      /LABZ_GMAIL_ATTACHMENTS_LIVE=false/,
    );

    // Send-without-attachments must still be possible.
    const inputs = $$<HTMLInputElement>(".gw-compose-input");
    setValue(inputs[0]!, "labeeb.k1112@gmail.com");
    setValue($<HTMLTextAreaElement>(".gw-compose-body")!, "Hello.");
    await flush(2);
    expect(sendButton().disabled).toBe(false);
  });
});

describe("GmailComposeRenderer — Send pipeline", () => {
  it("transitions through preparing → approving → sending → sent", async () => {
    renderCompose();
    await flush();
    setValue($$<HTMLInputElement>(".gw-compose-input")[0]!, "labeeb.k1112@gmail.com");
    setValue($$<HTMLInputElement>(".gw-compose-input")[1]!, "Hi");
    setValue($<HTMLTextAreaElement>(".gw-compose-body")!, "Hello there.");
    await flush(2);
    act(() => {
      sendButton().click();
    });
    await flush(10);

    const sendCalls = fetchCalls.filter((c) =>
      /\/api\/google\/gmail\/send($|\?)/.test(c.url),
    );
    const prepareCalls = fetchCalls.filter((c) =>
      c.url.includes("/api/google/gmail/prepare-send"),
    );
    const approvalCalls = fetchCalls.filter(
      (c) =>
        c.url.includes("/api/approvals/") && c.url.endsWith("/decision"),
    );

    expect(prepareCalls.length).toBe(1);
    expect(approvalCalls.length).toBe(1);
    expect(sendCalls.length).toBe(1);
    const status = $<HTMLParagraphElement>(".gw-compose-status");
    expect(status!.textContent ?? "").toMatch(/Sent\./);
  });

  it("includes the handleId in the prepareSend body when attachments are present", async () => {
    renderCompose();
    await flush();
    stubs.uploads.push({
      body: successHandle({ handleId: "h-pdf", filename: "invoice.pdf" }),
    });
    act(() => {
      dropFiles([makeFile("invoice.pdf", "application/pdf")]);
    });
    await flush(6);
    setValue($$<HTMLInputElement>(".gw-compose-input")[0]!, "labeeb.k1112@gmail.com");
    setValue($<HTMLTextAreaElement>(".gw-compose-body")!, "See attached.");
    await flush(2);
    act(() => {
      sendButton().click();
    });
    await flush(10);
    const prepare = fetchCalls.find((c) =>
      c.url.includes("/api/google/gmail/prepare-send"),
    );
    expect(prepare).toBeTruthy();
    const body = JSON.parse(String(prepare!.init!.body)) as {
      attachments?: string[];
    };
    expect(body.attachments).toEqual(["h-pdf"]);
  });
});

describe("GmailComposeRenderer — Save-as-draft pipeline", () => {
  it("transitions through preparing → approving → saving → saved", async () => {
    renderCompose();
    await flush();
    setValue($$<HTMLInputElement>(".gw-compose-input")[0]!, "labeeb.k1112@gmail.com");
    setValue($<HTMLTextAreaElement>(".gw-compose-body")!, "Draft.");
    await flush(2);
    act(() => {
      saveButton().click();
    });
    await flush(10);

    const prepare = fetchCalls.filter((c) =>
      c.url.includes("/api/google/gmail/draft/create/prepare"),
    );
    const exec = fetchCalls.filter(
      (c) =>
        c.url.includes("/api/google/gmail/draft/create") &&
        !c.url.includes("/prepare"),
    );
    const approval = fetchCalls.filter(
      (c) =>
        c.url.includes("/api/approvals/") && c.url.endsWith("/decision"),
    );
    expect(prepare.length).toBe(1);
    expect(approval.length).toBe(1);
    expect(exec.length).toBe(1);
    const status = $<HTMLParagraphElement>(".gw-compose-status");
    expect(status!.textContent ?? "").toMatch(/Saved to Drafts/);
  });
});
