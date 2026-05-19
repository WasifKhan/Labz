import type { AppConfig } from "../config.js";

import { readOptional, readString } from "./_env.js";

export type ApplicantConfig = AppConfig["applicant"];

export function loadApplicant(): ApplicantConfig {
  return {
    firstName: readString("LABZ_OWNER_FIRST_NAME", "Labeeb"),
    lastName: readString("LABZ_OWNER_LAST_NAME", "Khan"),
    email: readString("LABZ_OWNER_EMAIL", "labeeb.k1112@gmail.com"),
    phone: readOptional("LABZ_OWNER_PHONE"),
    location: readOptional("LABZ_OWNER_LOCATION"),
    linkedinUrl: readOptional("LABZ_OWNER_LINKEDIN_URL"),
    portfolioUrl: readOptional("LABZ_OWNER_PORTFOLIO_URL"),
    githubUrl: readOptional("LABZ_OWNER_GITHUB_URL"),
  };
}

export function redactApplicant(c: ApplicantConfig): Record<string, unknown> {
  return {
    // Owner identity is non-secret; we still avoid echoing the
    // email back into general boot logs.
    firstName: c.firstName,
    lastName: c.lastName,
    emailPresent: Boolean(c.email),
    phonePresent: Boolean(c.phone),
    locationPresent: Boolean(c.location),
    linkedinUrlPresent: Boolean(c.linkedinUrl),
    portfolioUrlPresent: Boolean(c.portfolioUrl),
    githubUrlPresent: Boolean(c.githubUrl),
  };
}
