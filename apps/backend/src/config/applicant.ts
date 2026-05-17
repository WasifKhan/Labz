import type { AppConfig } from "../config.js";

import { readOptional, readString } from "./_env.js";

export type ApplicantConfig = AppConfig["applicant"];

export function loadApplicant(): ApplicantConfig {
  return {
    firstName: readString("WAZ_APPLICANT_FIRST_NAME", "Wasif"),
    lastName: readString("WAZ_APPLICANT_LAST_NAME", "Khan"),
    email: readString("WAZ_APPLICANT_EMAIL", "wasif.k1112@gmail.com"),
    phone: readOptional("WAZ_APPLICANT_PHONE"),
    location: readOptional("WAZ_APPLICANT_LOCATION"),
    linkedinUrl: readOptional("WAZ_APPLICANT_LINKEDIN_URL"),
    portfolioUrl: readOptional("WAZ_APPLICANT_PORTFOLIO_URL"),
    githubUrl: readOptional("WAZ_APPLICANT_GITHUB_URL"),
    salaryExpectation: readOptional("WAZ_APPLICANT_SALARY_EXPECTATION"),
    resumeNameHint: readString("WAZ_APPLICANT_RESUME_HINT", "resume"),
  };
}

export function redactApplicant(c: ApplicantConfig): Record<string, unknown> {
  return {
    // Applicant identity is non-secret; we still avoid echoing the
    // email back into general boot logs.
    firstName: c.firstName,
    lastName: c.lastName,
    emailPresent: Boolean(c.email),
    phonePresent: Boolean(c.phone),
    locationPresent: Boolean(c.location),
    linkedinUrlPresent: Boolean(c.linkedinUrl),
    portfolioUrlPresent: Boolean(c.portfolioUrl),
    githubUrlPresent: Boolean(c.githubUrl),
    salaryExpectationPresent: Boolean(c.salaryExpectation),
  };
}
