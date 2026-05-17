import type { BrowserApplyInput } from "./browser-apply-port.js";
import type { PuppeteerPage } from "./_browser-puppeteer-types.js";

/**
 * Field-name synonyms the driver matches when filling. Each entry
 * lists the candidate `name`/`id` patterns plus the operator-facing
 * label and a mask kind. The match is `(name|id|placeholder).includes(synonym)`,
 * lower-cased. Conservative on purpose: a field the driver cannot
 * identify is recorded as "unknown field skipped" rather than guessed.
 */
export interface FieldSpec {
  fieldId: string;
  fieldLabel: string;
  synonyms: ReadonlyArray<string>;
  value: string | null;
  redact: "email" | "phone" | "text" | "none";
}

export interface ConfirmationSignature {
  /** Substring matched (case-insensitive) against the page body text. */
  bodyText: string;
  /** Short headline the validator records as evidence. */
  headline: string;
}

/**
 * Confirmation-page heuristics. Conservative — false-positives here
 * cause the row to claim `submitted` when it isn't, which is worse
 * than a false-negative (`unverified`).
 */
export const CONFIRMATION_SIGNATURES: ReadonlyArray<ConfirmationSignature> = [
  { bodyText: "thanks for applying", headline: "Confirmation page: \"Thanks for applying\"." },
  { bodyText: "application received", headline: "Confirmation page: \"Application received\"." },
  { bodyText: "we have received your application", headline: "Confirmation page: \"We have received your application\"." },
  { bodyText: "your application has been submitted", headline: "Confirmation page: \"Your application has been submitted\"." },
  { bodyText: "thank you for your interest", headline: "Confirmation page: \"Thank you for your interest\"." },
];

/**
 * Walk the DOM for the application form. Returns a small description
 * including the form selector and the number of fields / file inputs
 * the driver will be working with. Null when no form is detected.
 */
export async function discoverForm(page: PuppeteerPage): Promise<{
  formSelector: string | null;
  fieldCount: number;
  fileInputCount: number;
} | null> {
  // Body runs in the browser context where DOM globals exist; the Node
  // typechecker cannot type-check it. The function is serialised to a
  // string by Puppeteer before execution.
  return page.evaluate(`(() => {
    const candidates = Array.from(document.querySelectorAll("form"));
    let target = null;
    let bestScore = 0;
    for (const f of candidates) {
      const inputs = f.querySelectorAll(
        'input:not([type="hidden"]), textarea, select',
      );
      const score = inputs.length;
      if (score > bestScore) {
        bestScore = score;
        target = f;
      }
    }
    if (!target) {
      const containers = Array.from(document.querySelectorAll(
        '[id*="application" i], [class*="application" i], [data-qa*="application" i], main, body',
      ));
      for (const c of containers) {
        const inputs = c.querySelectorAll(
          'input:not([type="hidden"]):not([type="submit"]):not([type="button"]), textarea, select',
        );
        const fileInputs = c.querySelectorAll('input[type="file"]');
        if (inputs.length + fileInputs.length === 0) continue;
        const submitControls = c.querySelectorAll(
          'button[type="submit"], input[type="submit"], button[id*="submit" i], button[data-qa*="submit" i]',
        );
        const applicationHint =
          (c.id || "").toLowerCase().indexOf("application") >= 0 ||
          (c.className || "").toString().toLowerCase().indexOf("application") >= 0 ||
          (c.getAttribute("data-qa") || "").toLowerCase().indexOf("application") >= 0;
        const score =
          inputs.length + fileInputs.length * 2 + submitControls.length * 2 +
          (applicationHint ? 3 : 0);
        if (score > bestScore) {
          bestScore = score;
          target = c;
        }
      }
    }
    if (!target || bestScore <= 0) return null;
    const fieldCount = target.querySelectorAll(
      'input:not([type="hidden"]):not([type="submit"]):not([type="button"]), textarea, select',
    ).length;
    const fileInputCount =
      target.querySelectorAll('input[type="file"]').length;
    const tag = target.tagName.toLowerCase();
    let selector = tag;
    function cssEscape(s) { return s.replace(/([^a-zA-Z0-9_-])/g, "\\\\$1"); }
    if (target.id) selector = tag + "#" + cssEscape(target.id);
    else if (target.getAttribute("name")) selector = tag + '[name="' + target.getAttribute("name").replace(/"/g, '\\\\"') + '"]';
    else if (target.getAttribute("data-qa")) selector = tag + '[data-qa="' + target.getAttribute("data-qa").replace(/"/g, '\\\\"') + '"]';
    return { formSelector: selector, fieldCount: fieldCount, fileInputCount: fileInputCount };
  })()`);
}

/**
 * Find the first `input`/`textarea` whose attributes match any of the
 * synonyms. Match is `(name|id|placeholder|aria-label).toLowerCase()
 * .includes(synonym)`. Returns a fully-qualified selector the driver
 * can pass back into `page.type`.
 */
export async function findFieldSelector(
  page: PuppeteerPage,
  synonyms: ReadonlyArray<string>,
): Promise<string | null> {
  // Serialise the synonym list into the function body — Puppeteer's
  // string-evaluate form does not accept extra args. The synonyms are
  // already a short, controlled list (see `buildFieldSpecs`); inlining
  // them is safe.
  const synLit = JSON.stringify(synonyms);
  return page.evaluate(`(() => {
    const syns = ${synLit};
    const nodes = Array.from(
      document.querySelectorAll(
        'input:not([type="hidden"]):not([type="file"]):not([type="submit"]), textarea',
      ),
    );
    function cssEscape(s) { return s.replace(/([^a-zA-Z0-9_-])/g, "\\\\$1"); }
    for (const n of nodes) {
      const haystack = [
        n.getAttribute("name") || "",
        n.id || "",
        n.getAttribute("placeholder") || "",
        n.getAttribute("aria-label") || "",
      ].join(" ").toLowerCase();
      if (syns.some(function (s) { return haystack.indexOf(s) >= 0; })) {
        if (n.id) return "#" + cssEscape(n.id);
        if (n.getAttribute("name")) {
          const name = n.getAttribute("name");
          return n.tagName.toLowerCase() + '[name="' + name.replace(/"/g, '\\\\"') + '"]';
        }
      }
    }
    return null;
  })()`);
}

export async function findFileInputSelector(
  page: PuppeteerPage,
): Promise<string | null> {
  return page.evaluate(`(() => {
    const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
    for (const n of inputs) {
      if (n.id) return "#" + n.id.replace(/([^a-zA-Z0-9_-])/g, "\\\\$1");
      const name = n.getAttribute("name");
      if (name) return 'input[type="file"][name="' + name.replace(/"/g, '\\\\"') + '"]';
    }
    return inputs.length > 0 ? 'input[type="file"]' : null;
  })()`);
}

export async function findSubmitSelector(page: PuppeteerPage): Promise<string | null> {
  return page.evaluate(`(() => {
    const candidates = Array.from(
      document.querySelectorAll(
        'button[type="submit"], input[type="submit"], button.btn-primary, button[aria-label*="submit" i]',
      ),
    );
    const visible = candidates.find(function (el) {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    if (!visible) return null;
    if (visible.id) return "#" + visible.id.replace(/([^a-zA-Z0-9_-])/g, "\\\\$1");
    if (visible.tagName.toLowerCase() === "button") return 'button[type="submit"]';
    return 'input[type="submit"]';
  })()`);
}

export async function detectConfirmation(
  page: PuppeteerPage,
  budgetMs: number,
): Promise<{ headline: string } | null> {
  // Give the page a short window to settle after submit click. If the
  // budget is exhausted we still take one snapshot — better than
  // returning nothing.
  const settle = Math.min(5_000, Math.max(0, budgetMs));
  if (settle > 0) await new Promise((res) => setTimeout(res, settle));
  let body: string;
  try {
    body = (await page.content()).toLowerCase();
  } catch {
    return null;
  }
  for (const sig of CONFIRMATION_SIGNATURES) {
    if (body.includes(sig.bodyText)) {
      return { headline: sig.headline };
    }
  }
  return null;
}

export function buildFieldSpecs(applicant: BrowserApplyInput["applicant"]): FieldSpec[] {
  return [
    {
      fieldId: "first-name",
      fieldLabel: "First name",
      synonyms: ["first_name", "firstname", "first-name", "given_name"],
      value: applicant.firstName || null,
      redact: "none",
    },
    {
      fieldId: "last-name",
      fieldLabel: "Last name",
      synonyms: ["last_name", "lastname", "last-name", "family_name", "surname"],
      value: applicant.lastName || null,
      redact: "none",
    },
    {
      fieldId: "email",
      fieldLabel: "Email",
      synonyms: ["email"],
      value: applicant.email || null,
      redact: "email",
    },
    {
      fieldId: "phone",
      fieldLabel: "Phone",
      synonyms: ["phone", "mobile", "tel"],
      value: applicant.phone || null,
      redact: "phone",
    },
    {
      fieldId: "location",
      fieldLabel: "Location",
      synonyms: ["location", "city", "address"],
      value: applicant.location || null,
      redact: "none",
    },
    {
      fieldId: "linkedin",
      fieldLabel: "LinkedIn",
      synonyms: ["linkedin"],
      value: applicant.linkedinUrl || null,
      redact: "none",
    },
    {
      fieldId: "portfolio",
      fieldLabel: "Portfolio",
      synonyms: ["portfolio", "website"],
      value: applicant.portfolioUrl || null,
      redact: "none",
    },
    {
      fieldId: "github",
      fieldLabel: "GitHub",
      synonyms: ["github"],
      value: applicant.githubUrl || null,
      redact: "none",
    },
  ];
}
