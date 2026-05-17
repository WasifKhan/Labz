import {
  buildDetectedFieldPlans,
  classifyField,
  CONFIRMATION_SIGNATURES,
  discoverFormFields,
  fillDetectedField,
  formReadiness,
} from "../_browser-form-discovery.js";

/**
 * Re-export the helpers tested by `application-runner.test.ts` /
 * `browser-apply.test.ts`. The original `puppeteer-driver.ts`
 * exposed these via a `TEST_ONLY` const; the façade keeps that
 * shape verbatim.
 */
export const TEST_ONLY = {
  buildDetectedFieldPlans,
  classifyField,
  discoverFormFields,
  fillDetectedField,
  formReadiness,
  CONFIRMATION_SIGNATURES,
};
