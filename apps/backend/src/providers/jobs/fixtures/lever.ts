import type { JobDetail, JobListing } from "@waz/contracts";

/**
 * Fixture jobs for the Lever provider. INVENTED data only; shape
 * mirrors `api.lever.co/v0/postings/{company}?mode=json` after we have
 * minimised it into `JobListing` / `JobDetail`. Lever does NOT expose
 * structured custom questions on the public postings API, so the
 * `customQuestions` array stays empty.
 */

const FIXTURE_COMPANY = "example-corp";

export const LEVER_FIXTURE_LISTINGS: JobListing[] = [
  {
    id: "lever:lv-a1b2c3-engineering",
    provider: "lever",
    externalId: "lv-a1b2c3-engineering",
    title: "Backend Engineer — Identity & Permissioning",
    company: "Example Corp (fixture)",
    location: "Remote · Worldwide",
    team: "Engineering",
    employmentType: "Full-time",
    url: `https://jobs.lever.co/${FIXTURE_COMPANY}/lv-a1b2c3-engineering`,
    postedAt: "2026-04-30T11:00:00.000Z",
    summary:
      "Own the identity, scoped-permissioning, and audit pipeline for a " +
      "personal AI operating system. Fixture data.",
    compensation: null,
    fixture: true,
  },
  {
    id: "lever:lv-d4e5f6-design",
    provider: "lever",
    externalId: "lv-d4e5f6-design",
    title: "Senior Product Designer — Trust Surfaces",
    company: "Example Corp (fixture)",
    location: "Hybrid · London, UK",
    team: "Design",
    employmentType: "Full-time",
    url: `https://jobs.lever.co/${FIXTURE_COMPANY}/lv-d4e5f6-design`,
    postedAt: "2026-05-04T08:45:00.000Z",
    summary:
      "Design approval prompts, audit timelines, and revocation surfaces " +
      "that make agentic actions legible and reversible. Fixture data.",
    compensation: null,
    fixture: true,
  },
  {
    id: "lever:lv-g7h8i9-infra",
    provider: "lever",
    externalId: "lv-g7h8i9-infra",
    title: "Infrastructure Engineer — Background Workers",
    company: "Example Corp (fixture)",
    location: "Remote · EU",
    team: "Infrastructure",
    employmentType: "Full-time",
    url: `https://jobs.lever.co/${FIXTURE_COMPANY}/lv-g7h8i9-infra`,
    postedAt: "2026-05-08T19:00:00.000Z",
    summary:
      "Run the background-execution runtime that powers scheduled jobs " +
      "and reactive workflows in a multi-agent personal AI. Fixture data.",
    compensation: null,
    fixture: true,
  },
];

export const LEVER_FIXTURE_DETAILS: Record<string, JobDetail> = Object.fromEntries(
  LEVER_FIXTURE_LISTINGS.map((listing) => [
    listing.externalId,
    {
      ...listing,
      descriptionMarkdown:
        `## About the role (fixture)\n\n${listing.summary}\n\n` +
        "### Day-to-day\n" +
        "- Build small, sharp services with strong typed contracts.\n" +
        "- Defend reversibility and audit coverage in design reviews.\n" +
        "- Pair with the safety team early, not late.\n\n" +
        "### About you\n" +
        "- You ship boring software that does scary things safely.\n" +
        "- You write specs before code and ADRs before refactors.\n",
      customQuestions: [],
      hasApplyUrl: true,
    } satisfies JobDetail,
  ]),
);

export const LEVER_DEMO_PUBLIC_COMPANY: string = FIXTURE_COMPANY;
