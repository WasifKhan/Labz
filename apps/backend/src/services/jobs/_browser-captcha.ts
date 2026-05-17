import {
  BLOCKER_SIGNATURES,
  type BlockerSignature,
} from "./browser-apply-port.js";
import type { ChallengeType } from "../captcha/types.js";
import type { PuppeteerPage } from "./_browser-puppeteer-types.js";

/**
 * Map a `BlockerSignature.selector` to a `ChallengeType` for the
 * solver. Returns null when the selector isn't solver-eligible (auth
 * blockers, or CAPTCHA shapes the local code hasn't authorized).
 */
export function mapSelectorToChallengeType(
  selector: string,
): ChallengeType | null {
  if (selector.includes("recaptcha")) return "recaptcha-v2";
  if (selector.includes("hcaptcha") || selector.includes("h-captcha")) {
    return "hcaptcha";
  }
  if (
    selector.includes("turnstile") ||
    selector.includes("challenges.cloudflare.com")
  ) {
    return "turnstile";
  }
  return null;
}

/**
 * Extract the challenge sitekey from the DOM. Looks first for the
 * standard `data-sitekey` attribute (the typical reCAPTCHA / hCaptcha
 * / Turnstile widget shape), then falls back to the iframe `src` URL
 * params (`?k=` for reCAPTCHA, `?sitekey=` for hCaptcha and
 * Turnstile). Returns null when nothing usable was found; the caller
 * treats null as "can't solve" and falls back to manual resolution.
 */
export async function extractSitekey(
  page: PuppeteerPage,
  type: ChallengeType,
): Promise<string | null> {
  try {
    return await page.evaluate(`(() => {
      var TYPE = ${JSON.stringify(type)};
      var widgetSelector =
        TYPE === "hcaptcha" ? ".h-captcha[data-sitekey]"
        : TYPE === "turnstile" ? ".cf-turnstile[data-sitekey], [data-sitekey][data-callback*='turnstile' i]"
        : ".g-recaptcha[data-sitekey], [data-sitekey]";
      var widget = document.querySelector(widgetSelector);
      if (widget) {
        var k = widget.getAttribute("data-sitekey");
        if (k && k.length > 0) return k;
      }
      var iframeSelector =
        TYPE === "hcaptcha" ? 'iframe[src*="hcaptcha"]'
        : TYPE === "turnstile" ? 'iframe[src*="turnstile"], iframe[src*="challenges.cloudflare.com"]'
        : 'iframe[src*="recaptcha"]';
      var iframe = document.querySelector(iframeSelector);
      if (iframe) {
        try {
          var u = new URL(iframe.getAttribute("src") || "", window.location.origin);
          var param = (TYPE === "recaptcha-v2" || TYPE === "recaptcha-v3") ? "k" : "sitekey";
          var v = u.searchParams.get(param);
          if (v && v.length > 0) return v;
        } catch (e) { /* ignore */ }
      }
      return null;
    })()`);
  } catch {
    return null;
  }
}

/**
 * Inject the solver's response token into the challenge form's
 * expected hidden input. Returns true on success. The selectors used
 * here are the documented "where the solved token goes" pattern from
 * each provider's official integration docs.
 */
export async function injectChallengeToken(
  page: PuppeteerPage,
  type: ChallengeType,
  token: string,
): Promise<boolean> {
  try {
    return await page.evaluate(`(() => {
      var TYPE = ${JSON.stringify(type)};
      var TOKEN = ${JSON.stringify(token)};
      function setValue(el, value) {
        if (!el) return false;
        // Only write to elements that natively expose .value (the
        // documented CAPTCHA-framework hidden inputs / textareas).
        // Refuse non-form elements rather than fall back to
        // innerHTML, which would be an XSS vector if a future
        // selector matched a generic element.
        if (!("value" in el)) return false;
        try {
          el.value = value;
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        } catch (e) { return false; }
      }
      var selectors =
        TYPE === "hcaptcha" ? ['[name="h-captcha-response"]', '[name="g-recaptcha-response"]']
        : TYPE === "turnstile" ? ['[name="cf-turnstile-response"]']
        : ['#g-recaptcha-response', '[name="g-recaptcha-response"]'];
      var ok = false;
      for (var i = 0; i < selectors.length; i++) {
        var matches = document.querySelectorAll(selectors[i]);
        for (var j = 0; j < matches.length; j++) {
          if (setValue(matches[j], TOKEN)) ok = true;
        }
      }
      return ok;
    })()`);
  } catch {
    return false;
  }
}

/**
 * Scan the page for any known CAPTCHA / login / MFA widget. Returns
 * the first signature that matched, or null when the page is clean.
 */
export async function detectBlocker(
  page: PuppeteerPage,
  kind?: BlockerSignature["kind"],
): Promise<BlockerSignature | null> {
  for (const sig of BLOCKER_SIGNATURES) {
    if (kind && sig.kind !== kind) continue;
    try {
      const handle = await page.$(sig.selector);
      if (handle) return sig;
    } catch {
      /* selector engine errors fall through */
    }
  }
  return null;
}
