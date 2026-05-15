import type { JobDetail, JobListing } from "@waz/contracts";

import { FIXTURE_HTML_TEST_ONLY } from "./greenhouse.js";

const { buildFixtureHtml } = FIXTURE_HTML_TEST_ONLY;

/**
 * Fixture jobs for the Lever provider. INVENTED data only; the
 * `fixture: true` flag plus the rail "Lever · fixture" tag already
 * label the rows as non-live, so company names are realistic without
 * the "(fixture)" suffix that cluttered the early scaffolding.
 *
 * Shape mirrors `api.lever.co/v0/postings/{company}?mode=json` after
 * minimisation into `JobListing` / `JobDetail`. Lever does NOT expose
 * structured custom questions on the public postings API, so the
 * `customQuestions` array stays empty.
 */

const FIXTURE_COMPANY = "briar-systems";

export const LEVER_FIXTURE_LISTINGS: JobListing[] = [
  {
    id: "lever:lv-a1b2c3-engineering",
    provider: "lever",
    externalId: "lv-a1b2c3-engineering",
    title: "Backend Engineer — Identity & Permissioning",
    company: "Briar Systems",
    location: "Remote · Worldwide",
    team: "Engineering",
    employmentType: "Full-time",
    url: `https://jobs.lever.co/${FIXTURE_COMPANY}/lv-a1b2c3-engineering`,
    postedAt: "2026-04-30T11:00:00.000Z",
    summary:
      "Own the identity, scoped-permissioning, and audit pipeline for a " +
      "personal AI operating system.",
    compensation: {
      display: "$170k – $215k",
      min: 170_000,
      max: 215_000,
      currency: "USD",
      period: "year",
    },
    fixture: true,
  },
  {
    id: "lever:lv-d4e5f6-design",
    provider: "lever",
    externalId: "lv-d4e5f6-design",
    title: "Senior Product Designer — Trust Surfaces",
    company: "Briar Systems",
    location: "Hybrid · London, UK",
    team: "Design",
    employmentType: "Full-time",
    url: `https://jobs.lever.co/${FIXTURE_COMPANY}/lv-d4e5f6-design`,
    postedAt: "2026-05-04T08:45:00.000Z",
    summary:
      "Design approval prompts, audit timelines, and revocation surfaces " +
      "that make agentic actions legible and reversible.",
    compensation: null,
    fixture: true,
  },
  {
    id: "lever:lv-g7h8i9-infra",
    provider: "lever",
    externalId: "lv-g7h8i9-infra",
    title: "Infrastructure Engineer — Background Workers",
    company: "Briar Systems",
    location: "Remote · EU",
    team: "Infrastructure",
    employmentType: "Full-time",
    url: `https://jobs.lever.co/${FIXTURE_COMPANY}/lv-g7h8i9-infra`,
    postedAt: "2026-05-08T19:00:00.000Z",
    summary:
      "Run the background-execution runtime that powers scheduled jobs " +
      "and reactive workflows in a multi-agent personal AI.",
    compensation: {
      display: "€110k – €135k",
      min: 110_000,
      max: 135_000,
      currency: "EUR",
      period: "year",
    },
    fixture: true,
  },
];

const RESPONSIBILITIES_BY_ID: Record<string, string[]> = {
  "lv-a1b2c3-engineering": [
    "Own the OAuth / scoped-token flow end-to-end, from grant through refresh, revocation, and audit logging.",
    "Build the per-action authorization seam: every external action passes through a single typed `authorize` call.",
    "Run the threat-model review for any change touching scopes or secrets — bring receipts to design discussions.",
    "Define and enforce retention rules for credentials and audit entries; design the deletion path for revocation events.",
  ],
  "lv-d4e5f6-design": [
    "Design the approval prompt — title, intent line, payload preview, risk-class chip — that operators see for every medium- and high-risk action.",
    "Build the audit timeline: a glanceable, queryable, attention-respecting view of what the agent did and why.",
    "Lead inspection and revocation surfaces; the user should be able to see what's stored, who can access it, and undo it in one click.",
    "Partner with engineering on attention discipline. Less is more — every notification competes for trust.",
  ],
  "lv-g7h8i9-infra": [
    "Operate the background-execution runtime that powers cron jobs, reactive workflows, and approval-deadline timers.",
    "Define the on-call posture: what wakes someone, what doesn't, and what the page actually says.",
    "Stand up the retry / backoff / dead-letter posture for every scheduled action; make idempotency a first-class API.",
    "Quietly enforce least-privilege: workers run with the minimum scopes their job class requires.",
  ],
};

const REQUIREMENTS_BY_ID: Record<string, string[]> = {
  "lv-a1b2c3-engineering": [
    "4+ years building production identity / authorization systems.",
    "Comfortable with OAuth 2.0, refresh-token rotation, and scope minimisation in practice (not just on a whiteboard).",
    "You read incident retros for fun and have strong opinions about audit log design.",
    "Bonus: experience with prompt-injection-resistant agent designs.",
  ],
  "lv-d4e5f6-design": [
    "6+ years designing operator-facing software (admin tools, security dashboards, ops UIs).",
    "Portfolio that includes approval / consent / revocation flows.",
    "Strong systems thinker; comfortable making and defending tradeoffs in a written spec.",
    "Care deeply about attention discipline and accessible defaults.",
  ],
  "lv-g7h8i9-infra": [
    "4+ years operating production background-worker systems (Sidekiq, Temporal, Cadence, custom).",
    "You write runbooks before incidents, not after.",
    "Comfortable thinking in terms of action classes, retries, and reversibility.",
    "Bonus: have shipped a job system that survives a cold restart with zero data loss.",
  ],
};

export const LEVER_FIXTURE_DETAILS: Record<string, JobDetail> = Object.fromEntries(
  LEVER_FIXTURE_LISTINGS.map((listing) => {
    const responsibilities = RESPONSIBILITIES_BY_ID[listing.externalId] ?? [];
    const requirements = REQUIREMENTS_BY_ID[listing.externalId] ?? [];
    const respMd = responsibilities.map((r) => `- ${r}`).join("\n");
    const reqMd = requirements.map((r) => `- ${r}`).join("\n");
    return [
      listing.externalId,
      {
        ...listing,
        descriptionMarkdown:
          `## About the role\n\n${listing.summary}\n\n` +
          (respMd ? `### Day-to-day\n${respMd}\n\n` : "") +
          (reqMd ? `### About you\n${reqMd}\n` : ""),
        descriptionHtml: buildFixtureHtml(
          "About the role",
          listing.summary,
          ["Day-to-day", responsibilities],
          ["About you", requirements],
        ),
        customQuestions: [],
        hasApplyUrl: true,
        responsibilities,
        requirements,
      } satisfies JobDetail,
    ];
  }),
);

export const LEVER_DEMO_PUBLIC_COMPANY: string = FIXTURE_COMPANY;
