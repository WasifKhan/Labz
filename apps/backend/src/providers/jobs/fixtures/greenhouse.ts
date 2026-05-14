import type { JobCustomQuestion, JobDetail, JobListing } from "@waz/contracts";

/**
 * Fixture jobs for the Greenhouse provider. Every record is INVENTED
 * and clearly labeled. No real company, person, or salary number
 * appears here. Per integrations/CLAUDE.md §8 and docs/integrations/CLAUDE.md §7,
 * fixtures may never be derived from real Wasif data.
 *
 * The shape mirrors the Greenhouse Job Board API
 * (`boards-api.greenhouse.io/v1/boards/{slug}/jobs`) after we have
 * minimised it into `JobListing` / `JobDetail`.
 */

const FIXTURE_BOARD = "examplecompany";

export const GREENHOUSE_FIXTURE_LISTINGS: JobListing[] = [
  {
    id: "greenhouse:gh-4471001",
    provider: "greenhouse",
    externalId: "gh-4471001",
    title: "Staff Software Engineer — Personal AI Platform",
    company: "Example Robotics (fixture)",
    location: "Remote · US",
    team: "Engineering / Platform",
    employmentType: "Full-time",
    url: `https://boards.greenhouse.io/${FIXTURE_BOARD}/jobs/gh-4471001`,
    postedAt: "2026-04-22T14:00:00.000Z",
    summary:
      "Lead the design of a multi-agent runtime that serves personal AI " +
      "delegates. You will own service contracts across orchestration, " +
      "memory, and approval surfaces. (Fixture data.)",
    compensation: {
      display: "$210k – $260k",
      min: 210_000,
      max: 260_000,
      currency: "USD",
      period: "year",
    },
    fixture: true,
  },
  {
    id: "greenhouse:gh-4471019",
    provider: "greenhouse",
    externalId: "gh-4471019",
    title: "Senior Product Engineer — Approvals & Safety UX",
    company: "Example Robotics (fixture)",
    location: "New York, NY",
    team: "Product Engineering",
    employmentType: "Full-time",
    url: `https://boards.greenhouse.io/${FIXTURE_BOARD}/jobs/gh-4471019`,
    postedAt: "2026-05-02T09:15:00.000Z",
    summary:
      "Build the human-in-the-loop surfaces (approval prompts, audit log, " +
      "revocation) for a permissioned personal-AI product. (Fixture data.)",
    compensation: null,
    fixture: true,
  },
  {
    id: "greenhouse:gh-4471033",
    provider: "greenhouse",
    externalId: "gh-4471033",
    title: "Applied AI Research Engineer — Reasoning",
    company: "Example Robotics (fixture)",
    location: "San Francisco, CA",
    team: "Research",
    employmentType: "Full-time",
    url: `https://boards.greenhouse.io/${FIXTURE_BOARD}/jobs/gh-4471033`,
    postedAt: "2026-05-10T16:30:00.000Z",
    summary:
      "Iterate on planner and tool-use scoring for a multi-agent operating " +
      "system. Strong ML eval / experimentation focus. (Fixture data.)",
    compensation: null,
    fixture: true,
  },
];

const GREENHOUSE_CUSTOM_QUESTIONS: JobCustomQuestion[] = [
  {
    id: "gh-q-portfolio",
    label: "Portfolio or sample of recent work (URL)",
    kind: "text",
    required: false,
    options: [],
  },
  {
    id: "gh-q-availability",
    label: "Earliest start date",
    kind: "text",
    required: true,
    options: [],
  },
  {
    id: "gh-q-source",
    label: "How did you hear about us?",
    kind: "select",
    required: false,
    options: [
      "LinkedIn",
      "Referral",
      "Company website",
      "Conference / event",
      "Other",
    ],
  },
];

export const GREENHOUSE_FIXTURE_DETAILS: Record<string, JobDetail> = Object.fromEntries(
  GREENHOUSE_FIXTURE_LISTINGS.map((listing) => [
    listing.externalId,
    {
      ...listing,
      descriptionMarkdown:
        `## About the role (fixture)\n\n${listing.summary}\n\n` +
        "### What you'll do\n" +
        "- Own a critical service contract end-to-end.\n" +
        "- Collaborate with the safety and approvals team on every change.\n" +
        "- Write specs and ADRs before code, the way grown-ups do.\n\n" +
        "### What we look for\n" +
        "- 5+ years building production systems.\n" +
        "- Strong opinions on observability, on-call posture, and reversibility.\n",
      customQuestions: GREENHOUSE_CUSTOM_QUESTIONS,
      hasApplyUrl: true,
    } satisfies JobDetail,
  ]),
);

export const GREENHOUSE_DEMO_PUBLIC_BOARD: string = FIXTURE_BOARD;
