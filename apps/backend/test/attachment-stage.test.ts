import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { InMemoryAuditLog } from "../src/services/audit.js";
import {
  ATTACHMENT_STAGE_LIMITS,
  AttachmentStageError,
  AttachmentStageService,
  detectOoxmlMacroPart,
  sanitizeFilename,
} from "../src/services/google-mutations/attachment-stage.js";

function pdfBytes(len = 256): Buffer {
  const head = Buffer.from("%PDF-1.4\n", "ascii");
  return Buffer.concat([head, Buffer.alloc(Math.max(0, len - head.length), 0x20)]);
}

function pngBytes(len = 256): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, Buffer.alloc(Math.max(0, len - sig.length), 0x42)]);
}

function fakeOoxml(includeVba: boolean): Buffer {
  // Two local file headers in a fake ZIP. The header layout is
  // 0x04034b50 LE + 26 bytes filler + name len + extra + name +
  // compressed-size bytes. Compressed-size = 0 so the scanner falls
  // into the next-header search.
  const headerFor = (name: string): Buffer => {
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(name.length, 26); // filename length
    header.writeUInt16LE(0, 28); // extra length
    header.writeUInt32LE(0, 18); // compressed size = 0
    return Buffer.concat([header, Buffer.from(name, "utf8")]);
  };
  const docXml = headerFor("word/document.xml");
  const vba = headerFor("word/vbaProject.bin");
  return includeVba ? Buffer.concat([docXml, vba]) : docXml;
}

function makeService(live = true): { svc: AttachmentStageService; audit: InMemoryAuditLog } {
  const audit = new InMemoryAuditLog(500);
  const svc = new AttachmentStageService({ audit, liveFlag: () => live });
  return { svc, audit };
}

describe("AttachmentStageService — ADR-0030 §3 / §4", () => {
  it("stages a PDF, returns a handle, audits the stage row", async () => {
    const { svc, audit } = makeService();
    const bytes = pdfBytes(1024);
    const handle = await svc.stage({
      filename: "report.pdf",
      contentType: "application/pdf",
      bytes,
      regions: [bytes],
    });
    assert.ok(handle.handleId.startsWith("gma-"));
    assert.equal(handle.size, 1024);
    assert.equal(handle.contentType, "application/pdf");
    assert.equal(handle.sha256, createHash("sha256").update(bytes).digest("hex"));
    const entries = audit.list({ actionPrefix: "google.gmail.attachment" });
    assert.equal(entries.entries.length, 1);
    assert.equal(entries.entries[0]!.outcome, "success");
    assert.equal(entries.entries[0]!.detail.handleId, handle.handleId);
  });

  it("refuses unknown MIME types with a mime-blocked failure entry", async () => {
    const { svc, audit } = makeService();
    await assert.rejects(
      svc.stage({
        filename: "evil.exe",
        contentType: "application/x-msdownload",
        bytes: Buffer.from("MZ test"),
        regions: [Buffer.from("MZ test")],
      }),
      (err: unknown) => err instanceof AttachmentStageError && err.stageCode === "mime-blocked",
    );
    const rows = audit.list({ actionPrefix: "google.gmail.attachment" });
    assert.equal(rows.entries.some((e) => e.detail.failureCode === "mime-blocked"), true);
  });

  it("rejects HTML payload declared as text/plain (sniff mismatch §7b)", async () => {
    const { svc } = makeService();
    const html = Buffer.from("<html><body>boo</body></html>", "utf8");
    await assert.rejects(
      svc.stage({
        filename: "evil.txt",
        contentType: "text/plain",
        bytes: html,
        regions: [html],
      }),
      (err: unknown) => err instanceof AttachmentStageError && err.stageCode === "mime-blocked",
    );
  });

  it("rejects a sniff mismatch (PNG declared but JPEG bytes)", async () => {
    const { svc } = makeService();
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(120)]);
    await assert.rejects(
      svc.stage({
        filename: "decoy.png",
        contentType: "image/png",
        bytes: jpeg,
        regions: [jpeg],
      }),
      (err: unknown) => err instanceof AttachmentStageError && err.stageCode === "mime-blocked",
    );
  });

  it("rejects OOXML files containing a vbaProject.bin part", async () => {
    const { svc } = makeService();
    const docx = fakeOoxml(true);
    await assert.rejects(
      svc.stage({
        filename: "macro.docx",
        contentType:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        bytes: docx,
        regions: [docx],
      }),
      (err: unknown) => err instanceof AttachmentStageError && err.stageCode === "mime-blocked",
    );
  });

  it("accepts an OOXML file without a vbaProject part", async () => {
    const { svc } = makeService();
    const docx = fakeOoxml(false);
    const h = await svc.stage({
      filename: "clean.docx",
      contentType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      bytes: docx,
      regions: [docx],
    });
    assert.equal(h.contentType,
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
  });

  it("bind() returns metadata-only previews and pins the handle", async () => {
    const { svc } = makeService();
    const bytes = pngBytes(256);
    const handle = await svc.stage({
      filename: "image.png",
      contentType: "image/png",
      bytes,
      regions: [bytes],
    });
    const previews = svc.bind([handle.handleId]);
    assert.equal(previews.length, 1);
    assert.equal(previews[0]!.sha256Prefix.length, 12);
    assert.equal(Object.keys(previews[0]!).sort().join(","), "contentType,filename,sha256Prefix,size");
  });

  it("bind() rejects > 10 handles", async () => {
    const { svc } = makeService();
    const ids: string[] = [];
    for (let i = 0; i < 11; i += 1) {
      const b = pngBytes(64);
      const h = await svc.stage({ filename: `i${i}.png`, contentType: "image/png", bytes: b, regions: [b] });
      ids.push(h.handleId);
    }
    assert.throws(
      () => svc.bind(ids),
      (err: unknown) => err instanceof AttachmentStageError && err.stageCode === "oversize",
    );
  });

  it("bind() rejects when total size > 25 MB", async () => {
    const { svc } = makeService();
    // Three 9 MB attachments: total 27 MB
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const b = pdfBytes(9 * 1024 * 1024);
      const h = await svc.stage({ filename: `x${i}.pdf`, contentType: "application/pdf", bytes: b, regions: [b] });
      ids.push(h.handleId);
    }
    assert.throws(
      () => svc.bind(ids),
      (err: unknown) => err instanceof AttachmentStageError && err.stageCode === "oversize",
    );
  });

  it("consume() returns the bytes and destroy() zero-fills every region", async () => {
    const { svc } = makeService();
    const r1 = pdfBytes(128);
    const r2 = pdfBytes(128);
    const combined = Buffer.concat([r1, r2]);
    const handle = await svc.stage({
      filename: "x.pdf",
      contentType: "application/pdf",
      bytes: combined,
      regions: [r1, r2],
    });
    svc.bind([handle.handleId]);
    const out = svc.consume([handle.handleId]);
    assert.equal(out.length, 1);
    assert.equal(out[0]!.bytes.byteLength, 256);
    svc.destroy(handle.handleId);
    assert.deepEqual(r1, Buffer.alloc(128));
    assert.deepEqual(r2, Buffer.alloc(128));
    assert.equal(svc.liveCount(), 0);
    assert.equal(svc.liveBytes(), 0);
  });

  it("tick() destroys an un-bound handle past its 15-min TTL", async () => {
    const audit = new InMemoryAuditLog(50);
    let t = 1_000;
    const svc = new AttachmentStageService({
      audit,
      liveFlag: () => true,
      now: () => t,
    });
    const b = pdfBytes(64);
    await svc.stage({ filename: "a.pdf", contentType: "application/pdf", bytes: b, regions: [b] });
    t += ATTACHMENT_STAGE_LIMITS.hardTtlMs + 1_000;
    const destroyed = svc.tick();
    assert.equal(destroyed, 1);
    assert.equal(svc.liveCount(), 0);
  });

  it("returns attachments_not_authorized when the live flag is off", async () => {
    const { svc } = makeService(false);
    const b = pdfBytes(64);
    await assert.rejects(
      svc.stage({ filename: "a.pdf", contentType: "application/pdf", bytes: b, regions: [b] }),
      (err: unknown) =>
        err instanceof AttachmentStageError && err.stageCode === "attachments_not_authorized",
    );
  });

  it("reserveInflight / releaseInflight enforce the global cap across concurrent uploads (§4 amendment 9)", () => {
    const { svc } = makeService();
    // Simulate two concurrent uploads: each tries to stream 60 MB of
    // chunks. With the old implementation both passed because the
    // running per-request total alone never crossed 100 MB. The
    // cross-request reservation rejects the second upload once the
    // sum crosses 100 MB even though neither has called `stage()`.
    const sixtyMB = 60 * 1024 * 1024;
    svc.reserveInflight(sixtyMB);
    assert.throws(
      () => svc.reserveInflight(sixtyMB),
      (err: unknown) =>
        err instanceof AttachmentStageError && err.stageCode === "capacity",
    );
    // Release the first upload's reservation; the second one now fits.
    svc.releaseInflight(sixtyMB);
    svc.reserveInflight(sixtyMB);
    svc.releaseInflight(sixtyMB);
  });

  it("AttachmentStageError statusCode is 507 for capacity, 403 otherwise", () => {
    const cap = new AttachmentStageError("capacity", "x");
    assert.equal(cap.statusCode, 507);
    const mime = new AttachmentStageError("mime-blocked", "x");
    assert.equal(mime.statusCode, 403);
    const handle = new AttachmentStageError("handle-expired", "x");
    assert.equal(handle.statusCode, 403);
    const oversize = new AttachmentStageError("oversize", "x");
    assert.equal(oversize.statusCode, 403);
    const auth = new AttachmentStageError("attachments_not_authorized", "x");
    assert.equal(auth.statusCode, 403);
  });

  it("peekDigest returns the full sha256 for a staged handle and null for an unknown id", async () => {
    const { svc } = makeService();
    const bytes = pdfBytes(256);
    const handle = await svc.stage({
      filename: "report.pdf",
      contentType: "application/pdf",
      bytes,
      regions: [bytes],
    });
    const digest = svc.peekDigest(handle.handleId);
    assert.equal(digest, createHash("sha256").update(bytes).digest("hex"));
    assert.equal(digest!.length, 64);
    assert.equal(svc.peekDigest("gma-does-not-exist"), null);
    svc.destroy(handle.handleId);
    assert.equal(svc.peekDigest(handle.handleId), null);
  });

  it("enforces the 30-uploads-per-60s rate limit", async () => {
    const audit = new InMemoryAuditLog(500);
    let t = 1_000;
    const svc = new AttachmentStageService({
      audit,
      liveFlag: () => true,
      now: () => t,
    });
    // Free up handles as we go so the per-session cap doesn't fire
    // before the per-minute rate limit. The rate-limit timestamps
    // persist on the service even after handle destruction.
    for (let i = 0; i < 30; i += 1) {
      t += 1;
      const b = pdfBytes(64);
      const h = await svc.stage({
        filename: `i${i}.pdf`,
        contentType: "application/pdf",
        bytes: b,
        regions: [b],
      });
      svc.destroy(h.handleId);
    }
    const b = pdfBytes(64);
    await assert.rejects(
      svc.stage({ filename: "boom.pdf", contentType: "application/pdf", bytes: b, regions: [b] }),
      /Too many attachment uploads/,
    );
  });
});

describe("sanitizeFilename — ADR-0030 §3.3 / §7e", () => {
  it("NFC-normalizes and replaces control codepoints with U+FFFD", () => {
    const result = sanitizeFilename("inv\rno\nlines‮rev.pdf");
    assert.ok(!result.includes("\r"));
    assert.ok(!result.includes("\n"));
    assert.ok(!result.includes("‮"));
    assert.ok(result.includes("�"));
  });

  it("strips path separators", () => {
    assert.equal(sanitizeFilename("../../etc/passwd"), ".._.._etc_passwd");
  });

  it("strips quote, backslash, and semicolon (defense-in-depth for header params)", () => {
    assert.equal(sanitizeFilename('a"b\\c;d.pdf'), "a_b_c_d.pdf");
  });
});

describe("detectOoxmlMacroPart — ADR-0030 §2 amendment 1", () => {
  it("finds vbaProject.bin in a fake OOXML container", () => {
    const result = detectOoxmlMacroPart(fakeOoxml(true));
    assert.ok(result?.endsWith("vbaProject.bin"));
  });

  it("returns null for a benign OOXML container", () => {
    assert.equal(detectOoxmlMacroPart(fakeOoxml(false)), null);
  });
});
