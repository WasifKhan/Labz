import type { JobDetail, JobListing } from "@waz/contracts";

/**
 * Fixture jobs for the Ashby provider. INVENTED data only; shape
 * mirrors `api.ashbyhq.com/posting-api/job-board/{org}` after we have
 * minimised it into `JobListing` / `JobDetail`. Ashby's public posting
 * API does not expose typed custom questions, so the array stays empty.
 */

const FIXTURE_ORG = "example-labs";

export const ASHBY_FIXTURE_LISTINGS: JobListing[] = [
  {
    id: "ashby:ash-78f3a210-fullstack",
    provider: "ashby",
    externalId: "ash-78f3a210-fullstack",
    title: "Full-Stack Engineer — Agent UX",
    company: "Example Labs (fixture)",
    location: "Remote · North America",
    team: "Product",
    employmentType: "Full-time",
    url: `https://jobs.ashbyhq.com/${FIXTURE_ORG}/ash-78f3a210-fullstack`,
    postedAt: "2026-05-01T10:30:00.000Z",
    summary:
      "Ship the operator-facing surfaces of a personal AI agent: presence " +
      "indicators, briefings, alerts, and the approval queue. Fixture data.",
    compensation: null,
    fixture: true,
  },
  {
    id: "ashby:ash-91d2e487-ml",
    provider: "ashby",
    externalId: "ash-91d2e487-ml",
    title: "ML Engineer — Memory & Retrieval",
    company: "Example Labs (fixture)",
    location: "Toronto, ON",
    team: "ML / Memory",
    employmentType: "Full-time",
    url: `https://jobs.ashbyhq.com/${FIXTURE_ORG}/ash-91d2e487-ml`,
    postedAt: "2026-05-05T14:00:00.000Z",
    summary:
      "Design the durable + episodic memory layers of an agentic OS, with " +
      "first-class source attribution and retention rules. Fixture data.",
    compensation: null,
    fixture: true,
  },
  {
    id: "ashby:ash-ad0c4f55-security",
    provider: "ashby",
    externalId: "ash-ad0c4f55-security",
    title: "Security Engineer — Agentic Systems",
    company: "Example Labs (fixture)",
    location: "Hybrid · Boston, MA",
    team: "Security",
    employmentType: "Full-time",
    url: `https://jobs.ashbyhq.com/${FIXTURE_ORG}/ash-ad0c4f55-security`,
    postedAt: "2026-05-09T09:00:00.000Z",
    summary:
      "Threat-model an agent that holds tokens to your inbox, calendar, " +
      "and drive. Own scopes, audit, prompt-injection defense. Fixture data.",
    compensation: null,
    fixture: true,
  },
];

export const ASHBY_FIXTURE_DETAILS: Record<string, JobDetail> = Object.fromEntries(
  ASHBY_FIXTURE_LISTINGS.map((listing) => [
    listing.externalId,
    {
      ...listing,
      descriptionMarkdown:
        `## About the role (fixture)\n\n${listing.summary}\n\n` +
        "### What you'll work on\n" +
        "- A single, opinionated, multi-agent runtime — not a framework.\n" +
        "- Risk-classifying every action before it executes.\n" +
        "- Making the user feel in control without making them feel watched.\n\n" +
        "### Who we hire\n" +
        "- Operators who write the spec, then the code, then the test.\n" +
        "- People who push back on bad scope expansions.\n",
      customQuestions: [],
      hasApplyUrl: true,
    } satisfies JobDetail,
  ]),
);

export const ASHBY_DEMO_PUBLIC_ORG: string = FIXTURE_ORG;
