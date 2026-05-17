// Façade — the driver class shell lives in ./puppeteer-driver/_entry.ts,
// the apply pipeline body in ./puppeteer-driver/_pipeline.ts, and the
// test-only re-exports in ./puppeteer-driver/_test-only.ts.
//
// External consumers continue to import from this path; the public
// surface is identical (detectBlocker re-export from _browser-captcha,
// PuppeteerBrowserApplyDriver class, TEST_ONLY constant).

export { detectBlocker } from "./_browser-captcha.js";
export { PuppeteerBrowserApplyDriver } from "./puppeteer-driver/_entry.js";
export { TEST_ONLY } from "./puppeteer-driver/_test-only.js";
