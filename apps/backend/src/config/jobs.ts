import type { AppConfig } from "../config.js";

import { mergeSlugs, readNumber, readOptional } from "./_env.js";

export type JobsConfig = AppConfig["jobs"];

export function loadJobs(): JobsConfig {
  const greenhousePrimary = readOptional("JOB_BOARDS_GREENHOUSE_BOARD");
  const leverPrimary = readOptional("JOB_BOARDS_LEVER_COMPANY");
  const ashbyPrimary = readOptional("JOB_BOARDS_ASHBY_ORG");
  const greenhouseBoards = mergeSlugs(
    greenhousePrimary,
    readOptional("JOB_BOARDS_GREENHOUSE_BOARDS"),
  );
  const leverCompanies = mergeSlugs(
    leverPrimary,
    readOptional("JOB_BOARDS_LEVER_COMPANIES"),
  );
  const ashbyOrgs = mergeSlugs(
    ashbyPrimary,
    readOptional("JOB_BOARDS_ASHBY_ORGS"),
  );
  const browserRaw = (readOptional("WAZ_APPLY_BROWSER") ?? "puppeteer")
    .toLowerCase();
  return {
    liveFetch: (readOptional("JOB_BOARDS_LIVE") ?? "").toLowerCase() === "true",
    submissionsAuthorized: false as const,
    greenhouseBoard: greenhousePrimary,
    greenhouseBoards,
    leverCompany: leverPrimary,
    leverCompanies,
    ashbyOrg: ashbyPrimary,
    ashbyOrgs,
    timeoutMs: readNumber("JOB_BOARDS_TIMEOUT_MS", 5_000),
    browserApplyEnabled: browserRaw !== "off",
  };
}

export function redactJobs(c: JobsConfig): Record<string, unknown> {
  return {
    liveFetch: c.liveFetch,
    submissionsAuthorized: c.submissionsAuthorized,
    greenhouseBoardPresent: Boolean(c.greenhouseBoard),
    greenhouseBoardCount: c.greenhouseBoards.length,
    leverCompanyPresent: Boolean(c.leverCompany),
    leverCompanyCount: c.leverCompanies.length,
    ashbyOrgPresent: Boolean(c.ashbyOrg),
    ashbyOrgCount: c.ashbyOrgs.length,
    timeoutMs: c.timeoutMs,
  };
}
