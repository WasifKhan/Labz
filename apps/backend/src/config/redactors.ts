// Façade — per-domain redactors live in their own files. See ../config.ts
// for the composition root.

export { redactApplicant } from "./applicant.js";
export { redactAuth } from "./auth.js";
export { redactBanking } from "./banking.js";
export { redactCaptcha } from "./captcha.js";
export { redactDatabase } from "./database.js";
export { redactGoogle } from "./google.js";
export { redactHealth } from "./health.js";
export { redactJobs } from "./jobs.js";
export { redactLlm } from "./llm.js";
export { redactMemory } from "./memory.js";
export { redactPhone } from "./phone.js";
export { redactSocial } from "./social.js";
export { redactWeather } from "./weather.js";
