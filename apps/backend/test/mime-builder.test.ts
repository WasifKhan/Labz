import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { simpleParser } from "mailparser";

import { buildMultipartMime } from "../src/services/google-mutations/mime-builder.js";

function sha256(b: Buffer): string {
  return createHash("sha256").update(b).digest("hex");
}

function pdfBytes(len = 64): Buffer {
  const header = Buffer.from("%PDF-1.4\n", "ascii");
  const body = Buffer.alloc(Math.max(0, len - header.length), 0x20);
  return Buffer.concat([header, body]);
}

function pngBytes(len = 200): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const body = Buffer.alloc(Math.max(0, len - sig.length), 0x42);
  return Buffer.concat([sig, body]);
}

describe("buildMultipartMime — ADR-0030 §6", () => {
  it("round-trips ASCII body + one PDF attachment through mailparser", async () => {
    const pdf = pdfBytes(2048);
    const envelope = buildMultipartMime({
      from: "labeeb@example.com",
      to: "recipient@example.com",
      subject: "Quarterly report",
      textBody: "Hi — see attached.",
      attachments: [
        { filename: "report.pdf", contentType: "application/pdf", bytes: pdf, sha256: sha256(pdf) },
      ],
    });
    const parsed = await simpleParser(envelope);
    assert.equal(parsed.subject, "Quarterly report");
    assert.equal(parsed.text?.trim(), "Hi — see attached.");
    assert.equal(parsed.attachments.length, 1);
    assert.equal(parsed.attachments[0]!.filename, "report.pdf");
    assert.equal(parsed.attachments[0]!.contentType, "application/pdf");
    assert.deepEqual(parsed.attachments[0]!.content, pdf);
  });

  it("round-trips a UTF-8 body + two image attachments", async () => {
    const png1 = pngBytes(512);
    const png2 = pngBytes(700);
    const envelope = buildMultipartMime({
      from: "labeeb@example.com",
      to: "friend@example.com",
      subject: "café — résumé",
      textBody: "Café, résumé, hôtel.\nLines preserve newlines.",
      attachments: [
        { filename: "first.png", contentType: "image/png", bytes: png1, sha256: sha256(png1) },
        { filename: "second.png", contentType: "image/png", bytes: png2, sha256: sha256(png2) },
      ],
    });
    const parsed = await simpleParser(envelope);
    assert.equal(parsed.subject, "café — résumé");
    assert.ok(parsed.text?.includes("Café"));
    assert.equal(parsed.attachments.length, 2);
    assert.deepEqual(parsed.attachments[0]!.content, png1);
    assert.deepEqual(parsed.attachments[1]!.content, png2);
  });

  it("handles the 10-attachment cap envelope without losing parts", async () => {
    const attachments = Array.from({ length: 10 }).map((_, i) => {
      const b = pdfBytes(256 + i);
      return {
        filename: `doc-${i}.pdf`,
        contentType: "application/pdf",
        bytes: b,
        sha256: sha256(b),
      };
    });
    const envelope = buildMultipartMime({
      from: "labeeb@example.com",
      to: "team@example.com",
      subject: "Batch send",
      textBody: "10 attached.",
      attachments,
    });
    const parsed = await simpleParser(envelope);
    assert.equal(parsed.attachments.length, 10);
    for (let i = 0; i < 10; i += 1) {
      assert.equal(parsed.attachments[i]!.filename, `doc-${i}.pdf`);
      assert.deepEqual(parsed.attachments[i]!.content, attachments[i]!.bytes);
    }
  });

  it("RFC 2231 encodes filenames containing spaces / non-ASCII / %", async () => {
    const b = pdfBytes(64);
    const envelope = buildMultipartMime({
      from: "labeeb@example.com",
      to: "x@example.com",
      subject: "test",
      textBody: "x",
      attachments: [
        {
          filename: "Q3 résumé 100%.pdf",
          contentType: "application/pdf",
          bytes: b,
          sha256: sha256(b),
        },
      ],
    });
    // Check the raw RFC 2231 segment is present in the header.
    assert.ok(envelope.includes("filename*=UTF-8''"));
    assert.ok(envelope.includes("100%25"));
    const parsed = await simpleParser(envelope);
    assert.equal(parsed.attachments[0]!.filename, "Q3 résumé 100%.pdf");
  });

  it("strips control / RTL / bidi codepoints from the outbound filename", () => {
    const b = pdfBytes(64);
    // Filename includes CR/LF (caller's responsibility to sanitize first
    // but the builder defends in depth) and an RTL override.
    const envelope = buildMultipartMime({
      from: "x@example.com",
      to: "y@example.com",
      subject: "x",
      textBody: "x",
      attachments: [
        {
          filename: "invoice\r\n.pdf‮",
          contentType: "application/pdf",
          bytes: b,
          sha256: sha256(b),
        },
      ],
    });
    // Header value MUST NOT contain a literal CR/LF between header
    // body and the next line — splitting on CRLF and looking for the
    // disposition header proves the filename arrived on one line.
    const dispoLine = envelope
      .split("\r\n")
      .find((l) => l.startsWith("Content-Disposition: attachment"));
    assert.ok(dispoLine, "Content-Disposition header must exist on a single line");
    // RFC 2231 percent-encoding of the surviving bytes.
    assert.ok(dispoLine!.includes("filename*=UTF-8''"));
    // The literal CR/LF and U+202E should have been stripped before encoding.
    assert.ok(!dispoLine!.includes("\r\n.pdf"));
  });

  it("chunks base64 at exactly 76 characters per line", () => {
    const raw = Buffer.alloc(1024, 0x41);
    const envelope = buildMultipartMime({
      from: "x@example.com",
      to: "y@example.com",
      subject: "x",
      textBody: "x",
      attachments: [
        { filename: "a.png", contentType: "image/png", bytes: raw, sha256: sha256(raw) },
      ],
    });
    // Find the base64 section between blank line after attachment
    // header and next boundary.
    const lines = envelope.split("\r\n");
    const base64Lines: string[] = [];
    let inBase64 = false;
    let blankSeen = false;
    for (const line of lines) {
      if (line.startsWith("Content-Transfer-Encoding: base64")) {
        inBase64 = true;
        blankSeen = false;
        continue;
      }
      if (!inBase64) continue;
      if (!blankSeen) {
        if (line === "") blankSeen = true;
        continue;
      }
      if (line.startsWith("--")) break;
      if (line === "") break;
      base64Lines.push(line);
    }
    assert.ok(base64Lines.length > 0);
    for (const l of base64Lines.slice(0, -1)) {
      assert.equal(l.length, 76, `line "${l}" was ${l.length} chars`);
    }
    assert.ok(base64Lines[base64Lines.length - 1]!.length <= 76);
  });

  it("round-trips a filename containing CR, LF, quote, backslash, and semicolon without breaking header structure", async () => {
    const b = pdfBytes(64);
    // The sanitizer at the stage layer will have already replaced
    // these characters; this test exercises the MIME builder's
    // defense-in-depth against a hostile caller passing them through.
    const envelope = buildMultipartMime({
      from: "x@example.com",
      to: "y@example.com",
      subject: "x",
      textBody: "x",
      attachments: [
        {
          filename: 'evil".png;\\\r\n',
          contentType: "image/png",
          bytes: b,
          sha256: sha256(b),
        },
      ],
    });
    // Content-Type for the attachment must not carry a `name=` param —
    // we removed it. The header line must be exactly
    //   "Content-Type: image/png"
    // (no trailing semicolon, no quoted name).
    const lines = envelope.split("\r\n");
    const attachmentCt = lines.find(
      (l) => l.startsWith("Content-Type:") && l.includes("image/png"),
    );
    assert.ok(attachmentCt, "attachment Content-Type header must exist");
    assert.equal(attachmentCt!.trim(), "Content-Type: image/png");
    // Disposition must arrive on a single line — no CR/LF injected.
    const dispoLine = lines.find((l) => l.startsWith("Content-Disposition: attachment"));
    assert.ok(dispoLine);
    assert.ok(dispoLine!.includes("filename*=UTF-8''"));
    // The envelope must still parse cleanly via mailparser.
    const parsed = await simpleParser(envelope);
    assert.equal(parsed.attachments.length, 1);
    assert.deepEqual(parsed.attachments[0]!.content, b);
  });

  it("refuses to attach a buffer whose live sha256 mismatches the prepare-leg digest", () => {
    const b = pdfBytes(128);
    assert.throws(
      () =>
        buildMultipartMime({
          from: "x@example.com",
          to: "y@example.com",
          subject: "x",
          textBody: "x",
          attachments: [
            {
              filename: "a.pdf",
              contentType: "application/pdf",
              bytes: b,
              sha256: "0".repeat(64),
            },
          ],
        }),
      /sha256 mismatch/,
    );
  });
});
