import type { JobCustomQuestion, JobDetail, JobListing } from "@waz/contracts";

/**
 * Fixture jobs for the Greenhouse provider. Every record is INVENTED
 * (no real company, employee, or salary appears here) but the
 * presentation does NOT label rows "(fixture)" inline — the
 * `fixture: true` flag and the rail "Greenhouse · fixture" tag already
 * mark the data as non-live. Per docs/integrations/CLAUDE.md §7,
 * fixtures may never be derived from real Wasif data.
 *
 * Shape mirrors the Greenhouse Job Board API
 * (`boards-api.greenhouse.io/v1/boards/{slug}/jobs`) after we have
 * minimised it into `JobListing` / `JobDetail`. The structured
 * `responsibilities` / `requirements` arrays are populated where the
 * provider would have exposed them; clients use them to render the
 * Focus Panel job detail view.
 */

const FIXTURE_BOARD = "northwave-robotics";

export const GREENHOUSE_FIXTURE_LISTINGS: JobListing[] = [
  {
    id: "greenhouse:gh-4471001",
    provider: "greenhouse",
    externalId: "gh-4471001",
    title: "Staff Software Engineer — Personal AI Platform",
    company: "Northwave Robotics",
    location: "Remote · US",
    team: "Engineering / Platform",
    employmentType: "Full-time",
    url: `https://boards.greenhouse.io/${FIXTURE_BOARD}/jobs/gh-4471001`,
    postedAt: "2026-04-22T14:00:00.000Z",
    summary:
      "Lead the design of a multi-agent runtime that serves personal AI " +
      "delegates. Own service contracts across orchestration, memory, " +
      "and approval surfaces.",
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
    company: "Northwave Robotics",
    location: "New York, NY",
    team: "Product Engineering",
    employmentType: "Full-time",
    url: `https://boards.greenhouse.io/${FIXTURE_BOARD}/jobs/gh-4471019`,
    postedAt: "2026-05-02T09:15:00.000Z",
    summary:
      "Build the human-in-the-loop surfaces (approval prompts, audit log, " +
      "revocation) for a permissioned personal-AI product.",
    compensation: {
      display: "$185k – $220k",
      min: 185_000,
      max: 220_000,
      currency: "USD",
      period: "year",
    },
    fixture: true,
  },
  {
    id: "greenhouse:gh-4471033",
    provider: "greenhouse",
    externalId: "gh-4471033",
    title: "Applied AI Research Engineer — Reasoning",
    company: "Northwave Robotics",
    location: "San Francisco, CA",
    team: "Research",
    employmentType: "Full-time",
    url: `https://boards.greenhouse.io/${FIXTURE_BOARD}/jobs/gh-4471033`,
    postedAt: "2026-05-10T16:30:00.000Z",
    summary:
      "Iterate on planner and tool-use scoring for a multi-agent operating " +
      "system. Strong ML eval / experimentation focus.",
    compensation: {
      display: "$220k – $290k",
      min: 220_000,
      max: 290_000,
      currency: "USD",
      period: "year",
    },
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

const RESPONSIBILITIES_BY_ID: Record<string, string[]> = {
  "gh-4471001": [
    "Own the end-to-end service contract for the multi-agent runtime — from request handling through orchestration, memory writes, and audit emission.",
    "Drive architectural reviews for new agent capabilities, with a bias toward reversibility and least-privilege scope expansion.",
    "Partner with the Safety & Approvals team on every change that touches user data; pair on incident retros and adversarial reviews.",
    "Set the platform's observability bar: structured logs, traces with stable action ids, and SLOs the on-call team can meaningfully act on.",
  ],
  "gh-4471019": [
    "Design and ship the approval prompt, audit timeline, and revocation surfaces operators interact with daily.",
    "Translate risk classifications into UI patterns that are honest about what an agent is about to do — never sugarcoat irreversible actions.",
    "Run usability studies with operators (5–10/quarter) and feed findings back into the approval gate UX.",
    "Hold the line on attention discipline: alerts and briefings respect the monitoring spec, not the urge to make the app louder.",
  ],
  "gh-4471033": [
    "Design eval suites for planner reasoning, tool selection, and multi-step workflow recovery.",
    "Iterate on scoring functions for partial credit on agent traces — not just final-answer accuracy.",
    "Collaborate with platform engineering to land model + harness changes safely behind feature flags.",
    "Publish internal reports that move the team's decisions, not just the numbers.",
  ],
};

const REQUIREMENTS_BY_ID: Record<string, string[]> = {
  "gh-4471001": [
    "5+ years building production backend systems at scale.",
    "Strong opinions on observability, on-call posture, and reversibility.",
    "Comfortable writing specs and ADRs before code.",
    "Experience with multi-agent or workflow-orchestration systems is a plus.",
  ],
  "gh-4471019": [
    "4+ years shipping operator-facing software (admin tools, dashboards, internal platforms).",
    "Fluent in accessibility fundamentals (keyboard, focus order, contrast, ARIA semantics).",
    "Comfortable building approval surfaces, audit timelines, and revocation flows.",
    "Strong writing and a habit of pushing back when the UX is dishonest about risk.",
  ],
  "gh-4471033": [
    "3+ years in applied ML or research engineering on language models.",
    "Familiarity with agent / tool-use eval harnesses (e.g. SWE-bench, τ-bench, custom).",
    "Strong stats fundamentals and a habit of stating the null hypothesis before running the experiment.",
    "Comfortable owning a single eval end-to-end, from prompt-design through reporting.",
  ],
};

export const GREENHOUSE_FIXTURE_DETAILS: Record<string, JobDetail> = Object.fromEntries(
  GREENHOUSE_FIXTURE_LISTINGS.map((listing) => {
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
          (respMd ? `### What you'll do\n${respMd}\n\n` : "") +
          (reqMd ? `### What we look for\n${reqMd}\n` : ""),
        descriptionHtml: buildFixtureHtml(
          "About the role",
          listing.summary,
          ["What you'll do", responsibilities],
          ["What we look for", requirements],
        ),
        customQuestions: GREENHOUSE_CUSTOM_QUESTIONS,
        hasApplyUrl: true,
        responsibilities,
        requirements,
      } satisfies JobDetail,
    ];
  }),
);

export const GREENHOUSE_DEMO_PUBLIC_BOARD: string = FIXTURE_BOARD;

/**
 * Build a small, well-formed HTML document for the rich description
 * surface. Used by every fixture file so the polished renderer has
 * something to show even before live mode connects to a real
 * provider. The HTML is short (no scripts, no images, no inline
 * styling); the frontend sanitizer is the gate regardless.
 */
function buildFixtureHtml(
  introHeading: string,
  intro: string,
  ...sections: Array<[string, string[]]>
): string {
  const parts: string[] = [];
  parts.push(`<h2>${escape(introHeading)}</h2>`);
  parts.push(`<p>${escape(intro)}</p>`);
  for (const [heading, items] of sections) {
    if (items.length === 0) continue;
    parts.push(`<h3>${escape(heading)}</h3>`);
    parts.push("<ul>");
    for (const item of items) {
      parts.push(`<li>${escape(item)}</li>`);
    }
    parts.push("</ul>");
  }
  return parts.join("");
}

function escape(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export const FIXTURE_HTML_TEST_ONLY = { buildFixtureHtml };
