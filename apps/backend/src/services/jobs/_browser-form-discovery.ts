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

export type DetectedFieldKind =
  | "text"
  | "textarea"
  | "select"
  | "checkbox"
  | "radio"
  | "file"
  | "unsupported";

export type DetectedFieldCategory =
  | "full-name"
  | "first-name"
  | "last-name"
  | "email"
  | "phone"
  | "location"
  | "linkedin"
  | "portfolio"
  | "github"
  | "resume"
  | "work-authorization"
  | "salary"
  | "eeo"
  | "tracking"
  | "custom-question"
  | "unsupported";

export interface DetectedFormField {
  fieldId: string;
  selector: string;
  kind: DetectedFieldKind;
  label: string;
  normalizedLabel: string;
  required: boolean;
  category: DetectedFieldCategory;
  options: string[];
}

export type FieldPlanStatus =
  | "fillable"
  | "upload"
  | "skip-optional"
  | "manual-review"
  | "unsupported";

export interface DetectedFieldPlan {
  field: DetectedFormField;
  status: FieldPlanStatus;
  value: string | null;
  redaction: "email" | "phone" | "text" | "none";
  reason: string;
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

export async function discoverFormFields(
  page: PuppeteerPage,
): Promise<DetectedFormField[]> {
  const raw = (await page.evaluate(`(() => {
    function normalize(s) {
      return (s || "")
        .replace(/\\s+/g, " ")
        .replace(/[*:]+$/g, "")
        .trim();
    }
    function cssEscape(s) {
      return s.replace(/([^a-zA-Z0-9_-])/g, "\\\\$1");
    }
    function selectorFor(n, index) {
      const tag = n.tagName.toLowerCase();
      if (n.id) return "#" + cssEscape(n.id);
      const name = n.getAttribute("name");
      if (name) return tag + '[name="' + name.replace(/"/g, '\\\\"') + '"]';
      const aria = n.getAttribute("aria-label");
      if (aria) return tag + '[aria-label="' + aria.replace(/"/g, '\\\\"') + '"]';
      const placeholder = n.getAttribute("placeholder");
      if (placeholder) return tag + '[placeholder="' + placeholder.replace(/"/g, '\\\\"') + '"]';
      return tag + '[data-waz-field-index="' + index + '"]';
    }
    function labelFor(n) {
      const parts = [];
      const inputType = (n.getAttribute("type") || "").toLowerCase();
      const groupFirst = inputType === "radio" || inputType === "checkbox";
      if (groupFirst) {
        const group = n.closest("fieldset, [role='group'], [aria-labelledby]");
        if (group) {
          const legend = group.querySelector("legend");
          if (legend) parts.push(legend.textContent || "");
          const labelledBy = group.getAttribute("aria-labelledby");
          if (labelledBy) {
            for (const key of labelledBy.split(/\\s+/)) {
              const el = document.getElementById(key);
              if (el) parts.push(el.textContent || "");
            }
          }
        }
      }
      const id = n.id;
      if (id) {
        const explicit = document.querySelector('label[for="' + CSS.escape(id) + '"]');
        if (explicit) parts.push(explicit.textContent || "");
      }
      const label = n.closest("label");
      if (label) parts.push(label.textContent || "");
      const group = groupFirst ? null : n.closest("fieldset, [role='group'], [aria-labelledby]");
      if (!groupFirst && group) {
        const legend = group.querySelector("legend");
        if (legend) parts.push(legend.textContent || "");
        const labelledBy = group.getAttribute("aria-labelledby");
        if (labelledBy) {
          for (const key of labelledBy.split(/\\s+/)) {
            const el = document.getElementById(key);
            if (el) parts.push(el.textContent || "");
          }
        }
      }
      parts.push(
        n.getAttribute("aria-label") || "",
        n.getAttribute("placeholder") || "",
        n.getAttribute("name") || "",
        n.id || "",
      );
      const first = parts.map(normalize).find(Boolean);
      return first || "Unlabeled field";
    }
    function controlLabelFor(n) {
      const parts = [];
      if (n.id) {
        const explicit = document.querySelector('label[for="' + CSS.escape(n.id) + '"]');
        if (explicit) parts.push(explicit.textContent || "");
      }
      const label = n.closest("label");
      if (label) parts.push(label.textContent || "");
      parts.push(n.value || "", n.getAttribute("aria-label") || "");
      return normalize(parts.join(" "));
    }
    function isRequired(n, label) {
      const aria = (n.getAttribute("aria-required") || "").toLowerCase();
      const container = n.closest("[aria-required='true'], .required, [class*='required' i]");
      return Boolean(
        n.required ||
          aria === "true" ||
          container ||
          /\\*/.test(label || "") ||
          /required/i.test(n.getAttribute("data-qa") || ""),
      );
    }
    function kindFor(n) {
      const tag = n.tagName.toLowerCase();
      if (tag === "textarea") return "textarea";
      if (tag === "select") return "select";
      if (tag !== "input") return "unsupported";
      const type = (n.getAttribute("type") || "text").toLowerCase();
      if (type === "file") return "file";
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (["text", "email", "tel", "url", "number", "search"].includes(type)) {
        return "text";
      }
      return "unsupported";
    }
    function optionLabels(n) {
      const tag = n.tagName.toLowerCase();
      if (tag === "select") {
        return Array.from(n.options || [])
          .map(function (o) { return normalize(o.textContent || o.value || ""); })
          .filter(Boolean);
      }
      const type = (n.getAttribute("type") || "").toLowerCase();
      if (type === "radio") {
        const name = n.getAttribute("name");
        if (!name) return [];
        return Array.from(document.querySelectorAll('input[type="radio"][name="' + name.replace(/"/g, '\\\\"') + '"]'))
          .map(controlLabelFor)
          .map(normalize)
          .filter(Boolean);
      }
      return [];
    }
    const nodes = Array.from(document.querySelectorAll(
      'input:not([type="hidden"]):not([type="submit"]):not([type="button"]), textarea, select',
    ));
    return nodes
      .filter(function (n) {
        const rect = n.getBoundingClientRect();
        const type = (n.getAttribute("type") || "").toLowerCase();
        return type === "file" || rect.width > 0 || rect.height > 0;
      })
      .map(function (n, index) {
        if (!n.id && !n.getAttribute("name") && !n.getAttribute("aria-label") && !n.getAttribute("placeholder")) {
          n.setAttribute("data-waz-field-index", String(index));
        }
        const label = labelFor(n);
        return {
          fieldId: (n.getAttribute("name") || n.id || "field-" + index).toString(),
          selector: selectorFor(n, index),
          kind: kindFor(n),
          label: normalize(label),
          required: isRequired(n, label),
          options: optionLabels(n),
        };
      });
  })()`)) as Array<{
    fieldId: string;
    selector: string;
    kind: DetectedFieldKind;
    label: string;
    required: boolean;
    options: string[];
  }>;

  return raw.map((field) => {
    const normalizedLabel = normalizeFieldLabel(field.label);
    return {
      ...field,
      fieldId: normalizeFieldId(field.fieldId || field.label),
      normalizedLabel,
      category: classifyField(normalizedLabel, field.kind),
    };
  });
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

export async function fillDetectedField(
  page: PuppeteerPage,
  field: DetectedFormField,
  value: string,
  delayMs: number,
): Promise<boolean> {
  if (field.kind === "text" || field.kind === "textarea") {
    await page.click(field.selector);
    await page.type(field.selector, value, { delay: delayMs });
    return true;
  }
  if (field.kind === "select") {
    return Boolean(
      await page.evaluate(
        `(function () {
          const el = document.querySelector(${JSON.stringify(field.selector)});
          const wanted = ${JSON.stringify(value)}.toLowerCase();
          if (!el || !el.options) return false;
          const opts = Array.from(el.options);
          const match = opts.find(function (o) {
            const txt = (o.textContent || "").trim().toLowerCase();
            const val = (o.value || "").trim().toLowerCase();
            return txt === wanted || val === wanted || txt.indexOf(wanted) >= 0;
          });
          if (!match) return false;
          el.value = match.value;
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        })()`,
      ),
    );
  }
  if (field.kind === "radio") {
    return Boolean(
      await page.evaluate(
        `(function () {
          const target = ${JSON.stringify(value)}.toLowerCase();
          const nodes = Array.from(document.querySelectorAll('input[type="radio"]'));
          function labelFor(n) {
            const parts = [];
            if (n.id) {
              const explicit = document.querySelector('label[for="' + CSS.escape(n.id) + '"]');
              if (explicit) parts.push(explicit.textContent || "");
            }
            const label = n.closest("label");
            if (label) parts.push(label.textContent || "");
            parts.push(n.value || "", n.getAttribute("aria-label") || "");
            return parts.join(" ").replace(/\\s+/g, " ").trim().toLowerCase();
          }
          const match = nodes.find(function (n) { return labelFor(n).indexOf(target) >= 0; });
          if (!match) return false;
          match.checked = true;
          match.dispatchEvent(new Event("input", { bubbles: true }));
          match.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        })()`,
      ),
    );
  }
  return false;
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

export function buildDetectedFieldPlans(
  fields: DetectedFormField[],
  applicant: BrowserApplyInput["applicant"],
): DetectedFieldPlan[] {
  return fields.map((field) => {
    const mapped = valueForField(field, applicant);
    if (field.kind === "file" || field.category === "resume") {
      return {
        field,
        status: "upload",
        value: null,
        redaction: "none",
        reason: "Resume upload field detected.",
      };
    }
    if (field.category === "tracking") {
      return {
        field,
        status: "skip-optional",
        value: null,
        redaction: "none",
        reason:
          "Internal application metadata field handled by the provider page.",
      };
    }
    if (field.category === "unsupported" || field.kind === "unsupported") {
      return {
        field,
        status: field.required ? "manual-review" : "unsupported",
        value: null,
        redaction: "none",
        reason: field.required
          ? "Required field type is not supported by the browser driver."
          : "Optional unsupported field intentionally skipped.",
      };
    }
    if (mapped.value) {
      return {
        field,
        status: "fillable",
        value: mapped.value,
        redaction: mapped.redaction,
        reason: "Mapped to Wasif profile data.",
      };
    }
    if (field.required) {
      return {
        field,
        status: "manual-review",
        value: null,
        redaction: "none",
        reason: mapped.reason ?? "Required field has no configured answer.",
      };
    }
    return {
      field,
      status: "skip-optional",
      value: null,
      redaction: "none",
      reason: mapped.reason ?? "Optional field intentionally skipped.",
    };
  });
}

export function formReadiness(plans: DetectedFieldPlan[]): {
  ready: boolean;
  requiredCount: number;
  optionalCount: number;
  unsupportedCount: number;
  manualReviewCount: number;
} {
  const requiredCount = plans.filter((p) => p.field.required).length;
  const optionalCount = plans.length - requiredCount;
  const unsupportedCount = plans.filter((p) => p.status === "unsupported").length;
  const manualReviewCount = plans.filter(
    (p) => p.status === "manual-review",
  ).length;
  return {
    ready: manualReviewCount === 0,
    requiredCount,
    optionalCount,
    unsupportedCount,
    manualReviewCount,
  };
}

export function normalizeFieldLabel(label: string): string {
  return label
    .toLowerCase()
    .replace(/[*:()]/g, " ")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeFieldId(value: string): string {
  const normalized = normalizeFieldLabel(value);
  return normalized.replace(/\s+/g, "-") || "field";
}

export function classifyField(
  normalizedLabel: string,
  kind: DetectedFieldKind,
): DetectedFieldCategory {
  const text = normalizedLabel;
  if (/^tags?\s*(?:\[\])?$/.test(text)) return "tracking";
  if (kind === "file" || /\b(resume|cv|curriculum vitae)\b/.test(text)) {
    return "resume";
  }
  if (/\b(first|given)\s+name\b/.test(text)) return "first-name";
  if (/\b(last|family|sur)\s+name\b/.test(text)) return "last-name";
  if (
    /\b(full|legal|preferred)?\s*name\b/.test(text) &&
    !/\b(first|last|family|given|sur)\b/.test(text)
  ) {
    return "full-name";
  }
  if (/\bemail|e-mail\b/.test(text)) return "email";
  if (/\b(phone|mobile|telephone|tel)\b/.test(text)) return "phone";
  if (/\b(linked\s*in|linkedin)\b/.test(text)) return "linkedin";
  if (/\b(github|git hub)\b/.test(text)) return "github";
  if (/\b(portfolio|website|personal site)\b/.test(text)) return "portfolio";
  if (/\b(location|city|address|province|state|country)\b/.test(text)) {
    return "location";
  }
  if (/\b(work authorization|authorized to work|sponsorship|sponsor|visa)\b/.test(text)) {
    return "work-authorization";
  }
  if (/\b(salary|compensation|pay expectation|expected pay)\b/.test(text)) {
    return "salary";
  }
  if (/\b(gender|race|ethnicity|veteran|disability|eeo|equal employment)\b/.test(text)) {
    return "eeo";
  }
  if (kind === "text" || kind === "textarea" || kind === "select" || kind === "radio") {
    return "custom-question";
  }
  return "unsupported";
}

function valueForField(
  field: DetectedFormField,
  applicant: BrowserApplyInput["applicant"],
): { value: string | null; redaction: "email" | "phone" | "text" | "none"; reason?: string } {
  switch (field.category) {
    case "full-name": {
      const full = `${applicant.firstName} ${applicant.lastName}`.trim();
      return { value: full || null, redaction: "none" };
    }
    case "first-name":
      return { value: applicant.firstName || null, redaction: "none" };
    case "last-name":
      return { value: applicant.lastName || null, redaction: "none" };
    case "email":
      return { value: applicant.email || null, redaction: "email" };
    case "phone":
      return { value: applicant.phone || null, redaction: "phone" };
    case "location":
      return { value: applicant.location || null, redaction: "none" };
    case "linkedin":
      return { value: applicant.linkedinUrl || null, redaction: "none" };
    case "portfolio":
      return { value: applicant.portfolioUrl || null, redaction: "none" };
    case "github":
      return { value: applicant.githubUrl || null, redaction: "none" };
    case "work-authorization": {
      const decline = chooseOption(field.options, [
        "prefer not",
        "decline",
        "do not wish",
        "not disclose",
      ]);
      if (decline) return { value: decline, redaction: "none" };
      return {
        value: null,
        redaction: "none",
        reason:
          "Work-authorization question detected, but no configured answer matches the page options.",
      };
    }
    case "eeo": {
      const decline = chooseOption(field.options, [
        "prefer not",
        "decline",
        "do not wish",
        "not disclose",
      ]);
      if (decline) return { value: decline, redaction: "none" };
      return {
        value: null,
        redaction: "none",
        reason: "EEO question detected; no page-compatible default answer.",
      };
    }
    case "salary":
      return {
        value: applicant.salaryExpectation || null,
        redaction: "none",
        reason: applicant.salaryExpectation
          ? undefined
          : "Salary expectation field detected; no configured salary answer.",
      };
    case "tracking":
      return {
        value: null,
        redaction: "none",
        reason: "Internal application metadata field.",
      };
    case "custom-question":
      return {
        value: null,
        redaction: "none",
        reason: "Custom question detected; no stored answer.",
      };
    case "resume":
    case "unsupported":
      return { value: null, redaction: "none" };
  }
}

function chooseOption(options: string[], needles: string[]): string | null {
  for (const option of options) {
    const normalized = normalizeFieldLabel(option);
    if (needles.some((needle) => normalized.includes(needle))) {
      return option;
    }
  }
  return null;
}
