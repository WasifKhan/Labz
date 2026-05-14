#!/usr/bin/env node
// scripts/plaid-link.mjs
//
// One-shot helper to link a real institution (CIBC) via Plaid Link
// and capture a durable access_token for Waz.
//
// Prereqs in /Users/wasif/Waz/.env:
//   PLAID_CLIENT_ID
//   PLAID_CLIENT_SECRET
//   PLAID_ENV          (default: development)
//
// Flow:
//   1. POST /link/token/create with products=[transactions,liabilities],
//      country_codes=[CA].
//   2. Serve http://localhost:5400/ — a tiny page that initializes
//      Plaid Link with that link_token.
//   3. User clicks Connect → picks CIBC → logs in. CIBC credentials
//      go from the browser to Plaid directly. They never touch this
//      machine.
//   4. On success the page POSTs the public_token back to /exchange.
//   5. Server calls /item/public_token/exchange → access_token.
//   6. Server writes PLAID_ACCESS_TOKEN (and BANKING_PROVIDER=plaid)
//      into .env, preserving the rest of the file.
//   7. Prints success and shuts down. Restart the Waz backend.
//
// This script makes no money-movement calls. It uses /link/token/create
// and /item/public_token/exchange only — the same two endpoints any
// Link integration needs. The resulting access_token is read-only;
// Waz never enables transfer / payment_initiation products.

import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const ENV_PATH = path.join(REPO, ".env");
const PORT = Number(process.env.PLAID_LINK_HELPER_PORT || 5400);

const env = await loadDotenv(ENV_PATH);

const CLIENT_ID = env.PLAID_CLIENT_ID;
const SECRET = env.PLAID_CLIENT_SECRET;
const ENV_NAME = (env.PLAID_ENV || "development").trim();

if (!CLIENT_ID || !SECRET) {
  console.error("");
  console.error("ERROR: PLAID_CLIENT_ID and/or PLAID_CLIENT_SECRET missing in .env.");
  console.error("  1. Go to https://dashboard.plaid.com → Team Settings → Keys");
  console.error("  2. Copy client_id and the secret for your chosen environment");
  console.error(`  3. Paste both into ${ENV_PATH}:`);
  console.error("       PLAID_CLIENT_ID=...");
  console.error("       PLAID_CLIENT_SECRET=...");
  console.error("       PLAID_ENV=development   # or production");
  console.error("");
  process.exit(1);
}

if (!["sandbox", "development", "production"].includes(ENV_NAME)) {
  console.error(`ERROR: PLAID_ENV must be sandbox|development|production (got "${ENV_NAME}").`);
  process.exit(1);
}

const PLAID_HOST = `https://${ENV_NAME}.plaid.com`;

async function plaidPost(p, body) {
  const res = await fetch(`${PLAID_HOST}${p}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: CLIENT_ID, secret: SECRET, ...body }),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not json */ }
  if (!res.ok) {
    const code = parsed?.error_code ?? `HTTP_${res.status}`;
    const msg = parsed?.error_message ?? text.slice(0, 200);
    throw new Error(`Plaid ${p} ${code}: ${msg}`);
  }
  return parsed;
}

console.log(`Plaid env: ${ENV_NAME}`);
console.log("Creating link_token...");
const linkTokenResp = await plaidPost("/link/token/create", {
  user: { client_user_id: "wasif" },
  client_name: "Waz",
  products: ["transactions", "liabilities"],
  country_codes: ["CA"],
  language: "en",
});
const LINK_TOKEN = linkTokenResp.link_token;
console.log("link_token created.\n");

const HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Waz · Link CIBC</title>
  <style>
    :root { color-scheme: light dark; }
    body {
      font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      max-width: 520px; margin: 64px auto; padding: 0 24px; line-height: 1.5;
    }
    h1 { font-size: 18px; margin-bottom: 8px; }
    p { margin: 12px 0; }
    button {
      background: #0a0a0a; color: white; border: 0; padding: 12px 22px;
      font-size: 14px; border-radius: 8px; cursor: pointer; font-weight: 600;
    }
    button:hover { filter: brightness(1.1); }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .muted { color: #6b7280; font-size: 13px; }
    .ok { color: #047857; }
    .err { color: #b91c1c; }
  </style>
</head>
<body>
  <h1>Link CIBC to Waz</h1>
  <p>Click below. Plaid will ask for your CIBC online-banking credentials.
  Those go to Plaid directly &mdash; they never touch this machine.</p>
  <button id="launch">Connect CIBC</button>
  <p id="status" class="muted"></p>
  <p class="muted">Environment: <code>${ENV_NAME}</code></p>
  <script src="https://cdn.plaid.com/link/v2/stable/link-initialize.js"></script>
  <script>
    const status = document.getElementById("status");
    const button = document.getElementById("launch");
    const handler = Plaid.create({
      token: ${JSON.stringify(LINK_TOKEN)},
      onSuccess: async (public_token, metadata) => {
        button.disabled = true;
        status.textContent = "Got public_token, exchanging…";
        try {
          const res = await fetch("/exchange", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ public_token, institution: metadata.institution }),
          });
          const body = await res.json();
          if (body.ok) {
            status.innerHTML = '<span class="ok">Success. access_token written to .env. You can close this tab.</span>';
          } else {
            status.innerHTML = '<span class="err">Exchange failed: ' + (body.error || "unknown") + '</span>';
            button.disabled = false;
          }
        } catch (e) {
          status.innerHTML = '<span class="err">Network error: ' + e.message + '</span>';
          button.disabled = false;
        }
      },
      onExit: (err) => {
        if (err) {
          status.innerHTML = '<span class="err">Exited: ' + (err.display_message || err.error_code || "unknown") + '</span>';
        } else {
          status.textContent = "Link cancelled.";
        }
      },
    });
    button.addEventListener("click", () => handler.open());
  </script>
</body>
</html>`;

async function writeAccessTokenToEnv(token, itemId, institutionName) {
  const current = await fs.readFile(ENV_PATH, "utf8");
  const lines = current.split("\n");
  const setOrAppend = (key, value) => {
    const idx = lines.findIndex((l) => l.startsWith(key + "="));
    const line = `${key}=${value}`;
    if (idx >= 0) lines[idx] = line;
    else lines.push(line);
  };
  setOrAppend("BANKING_PROVIDER", "plaid");
  if (institutionName) setOrAppend("BANKING_INSTITUTION_NAME", institutionName);
  setOrAppend("PLAID_ACCESS_TOKEN", token);
  await fs.writeFile(ENV_PATH, lines.join("\n"));
  return { envPath: ENV_PATH, itemId };
}

let server;
function shutdownLater(code = 0) {
  setTimeout(() => {
    if (server) server.close();
    process.exit(code);
  }, 800);
}

server = http.createServer(async (req, res) => {
  if (req.method === "GET" && (req.url === "/" || req.url === "")) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(HTML);
    return;
  }
  if (req.method === "POST" && req.url === "/exchange") {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const exchange = await plaidPost("/item/public_token/exchange", {
        public_token: body.public_token,
      });
      const institutionName = body.institution?.name || "CIBC";
      const { envPath } = await writeAccessTokenToEnv(
        exchange.access_token,
        exchange.item_id,
        institutionName,
      );
      console.log("");
      console.log(`✓ access_token captured.`);
      console.log(`  item_id:     ${exchange.item_id}`);
      console.log(`  institution: ${institutionName}`);
      console.log(`  wrote PLAID_ACCESS_TOKEN to ${envPath}`);
      console.log("");
      console.log("Next: restart the Waz backend to pick up the new token.");
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true }));
      shutdownLater(0);
    } catch (err) {
      console.error("exchange failed:", err.message);
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
    return;
  }
  res.statusCode = 404;
  res.end("Not found");
});

server.listen(PORT, () => {
  console.log(`Link helper running at http://localhost:${PORT}/`);
  console.log("Open that URL in your browser, click Connect, pick CIBC, log in.");
  console.log("This process exits automatically after the token is captured.");
});

// ---- helpers ---------------------------------------------------------

async function loadDotenv(filePath) {
  let raw;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") {
      console.error(`ERROR: ${filePath} not found.`);
      process.exit(1);
    }
    throw e;
  }
  const out = {};
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}
