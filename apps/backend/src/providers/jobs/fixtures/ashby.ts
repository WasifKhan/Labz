import type { JobDetail, JobListing } from "@waz/contracts";

import { FIXTURE_HTML_TEST_ONLY } from "./greenhouse.js";

const { buildFixtureHtml } = FIXTURE_HTML_TEST_ONLY;

/**
 * Fixture jobs for the Ashby provider. INVENTED data only. The
 * `fixture: true` flag plus the rail "Ashby · fixture" tag already
 * label the rows as non-live, so company names are realistic without
 * a "(fixture)" suffix in the user-facing string. Shape mirrors
 * `api.ashbyhq.com/posting-api/job-board/{org}` after we have
 * minimised it into `JobListing` / `JobDetail`. Ashby's public posting
 * API does not expose typed custom questions, so the array stays empty.
 */

const FIXTURE_ORG = "helix-memory-labs";

export const ASHBY_FIXTURE_LISTINGS: JobListing[] = [
  {
    id: "ashby:ash-78f3a210-fullstack",
    provider: "ashby",
    externalId: "ash-78f3a210-fullstack",
    title: "Full-Stack Engineer — Agent UX",
    company: "Helix Memory Labs",
    location: "Remote · North America",
    team: "Product",
    employmentType: "Full-time",
    url: `https://jobs.ashbyhq.com/${FIXTURE_ORG}/ash-78f3a210-fullstack`,
    postedAt: "2026-05-01T10:30:00.000Z",
    summary:
      "Ship the operator-facing surfaces of a personal AI agent: presence " +
      "indicators, briefings, alerts, and the approval queue.",
    compensation: {
      display: "$165k – $200k",
      min: 165_000,
      max: 200_000,
      currency: "USD",
      period: "year",
    },
    fixture: true,
  },
  {
    id: "ashby:ash-91d2e487-ml",
    provider: "ashby",
    externalId: "ash-91d2e487-ml",
    title: "ML Engineer — Memory & Retrieval",
    company: "Helix Memory Labs",
    location: "Toronto, ON",
    team: "ML / Memory",
    employmentType: "Full-time",
    url: `https://jobs.ashbyhq.com/${FIXTURE_ORG}/ash-91d2e487-ml`,
    postedAt: "2026-05-05T14:00:00.000Z",
    summary:
      "Design the durable and episodic memory layers of an agentic OS, " +
      "with first-class source attribution and retention rules.",
    compensation: {
      display: "CA$185k – CA$225k",
      min: 185_000,
      max: 225_000,
      currency: "CAD",
      period: "year",
    },
    fixture: true,
  },
  {
    id: "ashby:ash-ad0c4f55-security",
    provider: "ashby",
    externalId: "ash-ad0c4f55-security",
    title: "Security Engineer — Agentic Systems",
    company: "Helix Memory Labs",
    location: "Hybrid · Boston, MA",
    team: "Security",
    employmentType: "Full-time",
    url: `https://jobs.ashbyhq.com/${FIXTURE_ORG}/ash-ad0c4f55-security`,
    postedAt: "2026-05-09T09:00:00.000Z",
    summary:
      "Threat-model an agent that holds tokens to your inbox, calendar, " +
      "and drive. Own scopes, audit, prompt-injection defense.",
    compensation: {
      display: "$200k – $240k",
      min: 200_000,
      max: 240_000,
      currency: "USD",
      period: "year",
    },
    fixture: true,
  },
];

const RESPONSIBILITIES_BY_ID: Record<string, string[]> = {
  "ash-78f3a210-fullstack": [
    "Build the home-screen modules: Inbox, Calendar, Drive, Jobs, Finance, Approvals.",
    "Wire the Focus Panel — the single central interaction surface every module rail dispatches into.",
    "Own the typed contracts between the frontend and the backend so the home page never invents a shape.",
    "Hold the line on the horizontal command-center layout: no module-specific detail panes, no vertical scrolling feed.",
  ],
  "ash-91d2e487-ml": [
    "Design the durable / episodic / operational / sensitive memory model and own its retention policies.",
    "Stand up retrieval pipelines that explain themselves: every retrieved record carries source attribution.",
    "Build the inspection and revocation surfaces' read path — the user must be able to see what's stored.",
    "Pair with the platform team on evals that measure usefulness, not just recall.",
  ],
  "ash-ad0c4f55-security": [
    "Own the threat model for an agent that holds OAuth tokens to inbox, calendar, and drive.",
    "Drive scope minimisation across every integration; document and enforce the minimum required.",
    "Design and run the prompt-injection defense posture; turn lessons into structured input guards.",
    "Pair with audit / approvals on every change in scope, retention, or data class.",
  ],
};

const REQUIREMENTS_BY_ID: Record<string, string[]> = {
  "ash-78f3a210-fullstack": [
    "5+ years building production web apps with React + TypeScript.",
    "Comfortable with typed cross-process contracts (tRPC, GraphQL, hand-rolled).",
    "Care about accessibility, focus order, and keyboard-first design.",
    "Bonus: experience with realtime / event-driven UIs.",
  ],
  "ash-91d2e487-ml": [
    "4+ years applied ML or research engineering on retrieval / RAG systems.",
    "Strong systems instincts — your retrieval doesn't fall over at p99.",
    "Comfortable building evals that measure end-to-end utility, not just ANN recall.",
    "Bonus: published work or production experience on long-context memory.",
  ],
  "ash-ad0c4f55-security": [
    "5+ years in security engineering on consumer or fintech products.",
    "Hands-on with OAuth scope review, secrets management, and audit-log design.",
    "Familiar with the prompt-injection threat surface specifically.",
    "Bonus: have run a tabletop incident with a real on-call team.",
  ],
};

export const ASHBY_FIXTURE_DETAILS: Record<string, JobDetail> = Object.fromEntries(
  ASHBY_FIXTURE_LISTINGS.map((listing) => {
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
          (respMd ? `### What you'll work on\n${respMd}\n\n` : "") +
          (reqMd ? `### Who we hire\n${reqMd}\n` : ""),
        descriptionHtml: buildFixtureHtml(
          "About the role",
          listing.summary,
          ["What you'll work on", responsibilities],
          ["Who we hire", requirements],
        ),
        customQuestions: [],
        hasApplyUrl: true,
        responsibilities,
        requirements,
      } satisfies JobDetail,
    ];
  }),
);

export const ASHBY_DEMO_PUBLIC_ORG: string = FIXTURE_ORG;
