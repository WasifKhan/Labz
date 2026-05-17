export function renderEmailPreview(args: {
  from: string;
  to: string;
  subject: string;
  body: string;
  bodyLength: number;
}): string {
  const bodyPreview =
    args.body.length > 800 ? `${args.body.slice(0, 800)}\n…(${args.body.length - 800} more chars)` : args.body;
  return [
    `From: ${args.from}`,
    `To: ${args.to}`,
    `Subject: ${args.subject}`,
    "",
    bodyPreview,
  ].join("\n");
}

export function decodeBody(
  text: string | undefined,
  bytesBase64: string | undefined,
  mimeType: string,
): { bytes: Buffer | null; contentPreview: string; size: number } {
  if (bytesBase64) {
    const buf = Buffer.from(bytesBase64, "base64");
    return { bytes: buf, contentPreview: "", size: buf.byteLength };
  }
  if (text !== undefined) {
    const buf = Buffer.from(text, "utf8");
    const preview = text.length > 800 ? `${text.slice(0, 800)}\n…(${text.length - 800} more chars)` : text;
    return { bytes: buf, contentPreview: mimeType.startsWith("text/") ? preview : "", size: buf.byteLength };
  }
  return { bytes: null, contentPreview: "", size: 0 };
}
