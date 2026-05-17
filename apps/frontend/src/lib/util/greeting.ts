// Wakeup greeting generator for Waz.
//
// The home screen greets Wasif on first load with a short, warm,
// slightly-spontaneous line in Waz's voice. The greeting is generated
// once per session (see `WazHeader`); rerenders and hot reloads must
// not retrigger it.
//
// Safety rules:
//   - This file generates greetings purely from the supplied
//     `GreetingContext`. It does NOT fetch news, headlines, or any
//     "current events" of its own. Live world context is only allowed
//     via `context.currentContext`, which must come from a verified
//     provider. There is no provider today, so today the greeting
//     never references world news.
//   - Templates must not pretend to know data they don't have. If
//     `unreadEmailCount` is omitted, we don't say "you have 0 emails";
//     we just pick a non-state template.
//   - Date facts are taken from a small, locally-curated list of
//     uncontroversial month/day pairs. No invented holidays.
//
// Public surface:
//   generateWakeupGreeting(context) → WakeupGreeting
//   pickTemplate(...)              → exported for tests / debug

export interface GreetingContext {
  /** Display name. Falls back to "Wasif" if absent. */
  userName?: string | null;
  /** A Date the generator should treat as "now". Defaults to new Date(). */
  now?: Date;
  /** App-state hints. All optional. Omit when unknown — do not pass 0. */
  unreadEmailCount?: number;
  nextCalendarEvent?: { title: string; startsAt: Date } | null;
  pendingJobsCount?: number;
  pendingActionsCount?: number;
  /**
   * Externally-verified world context (e.g., a curated daily summary).
   * No provider exists today — leave undefined. When a provider is added,
   * it must be safe-for-display, factual, and freshness-stamped at the
   * source.
   */
  currentContext?: { text: string; fetchedAt: Date } | null;
  /** App mode hint. Used only to label debug output. */
  appMode?: "prod" | "dev";
  /**
   * Deterministic RNG (returns [0, 1)). Tests pass a seeded function;
   * production passes Math.random or omits.
   */
  rng?: () => number;
}

export type GreetingCategory =
  | "welcome"
  | "time-of-day"
  | "day-of-week"
  | "date-fact"
  | "calm-state"
  | "app-state"
  | "current-context";

export interface WakeupGreeting {
  message: string;
  category: GreetingCategory;
  /** True if voice should speak this greeting. False for very long lines. */
  shouldSpeak: boolean;
  /** Surfaces what inputs the picker had — useful for debugging. */
  debug: {
    timeOfDay: TimeOfDay;
    dayOfWeek: string;
    isoDate: string;
    hadAppState: boolean;
    hadCurrentContext: boolean;
  };
}

type TimeOfDay = "morning" | "afternoon" | "evening" | "late-night";

const DOW = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

// Light, locally-curated facts. Only widely-recognised, uncontroversial
// entries. Keys are `MM-DD`. Do not add holidays that require regional
// or religious qualification without a real data source.
const DATE_FACTS: Record<string, string> = {
  "01-01": "New year, fresh slate.",
  "02-14": "Valentine's Day, for what it's worth.",
  "03-14": "Pi Day — nice day for numbers.",
  "04-01": "April 1st. Trust nothing you read today.",
  "05-04": "May the fourth, if you're into that.",
  "07-04": "Fourth of July — fireworks and grilling weather.",
  "10-31": "Halloween. Carve carefully.",
  "11-11": "11/11 — make a wish if you're into that.",
  "12-25": "December 25th. Quiet kind of day.",
  "12-31": "Last day of the year. Soft landing.",
};

function timeOfDay(d: Date): TimeOfDay {
  const h = d.getHours();
  if (h < 5) return "late-night";
  if (h < 12) return "morning";
  if (h < 17) return "afternoon";
  if (h < 22) return "evening";
  return "late-night";
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function isoDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function monthDayKey(d: Date): string {
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function pick<T>(arr: readonly T[], rng: () => number): T {
  // arr is never empty in this module — callers always supply ≥1.
  const i = Math.floor(rng() * arr.length) % arr.length;
  return arr[i] as T;
}

// ----- Template banks ---------------------------------------------------
//
// Each template is a function so it can splice in the name / time / etc.
// Keep lines short, warm, slightly varied. Avoid corporate phrases
// ("welcome to your dashboard"), childish phrases, or anything that
// reads like a stock greeting.

function welcomeLines(name: string): string[] {
  return [
    `Hey ${name}, nice to have you back.`,
    `Good to see you, ${name}.`,
    `Welcome back, ${name}.`,
    `Hey ${name}.`,
    `${name}. I'm here.`,
  ];
}

function timeOfDayLines(name: string, tod: TimeOfDay): string[] {
  switch (tod) {
    case "morning":
      return [
        `Morning, ${name}. I've got the dashboard warmed up.`,
        `Morning, ${name}. Let's see what's moving today.`,
        `Hey ${name} — fresh morning. Pacing myself.`,
      ];
    case "afternoon":
      return [
        `Afternoon, ${name}. Steady so far.`,
        `Hey ${name}. Afternoon check-in.`,
        `${name} — still watching the important stuff.`,
      ];
    case "evening":
      return [
        `Evening, ${name}. Winding down or winding up?`,
        `Hey ${name}. Evening shift.`,
        `${name}, evening. I'll keep things quiet.`,
      ];
    case "late-night":
      return [
        `It's late, ${name}. I'll keep this quiet.`,
        `Late one, ${name}. I'm still here.`,
        `${name} — middle-of-the-night version of Waz signing on.`,
      ];
  }
}

function dayOfWeekLines(name: string, dow: string): string[] {
  switch (dow) {
    case "Monday":
      return [
        `Monday's loaded, ${name}. I'll keep things organized.`,
        `Hey ${name}. Monday — easing in.`,
      ];
    case "Friday":
      return [
        `Happy Friday, ${name}.`,
        `${name}, it's Friday. Light on the noise.`,
      ];
    case "Saturday":
      return [
        `Saturday, ${name}. Background-mode is on.`,
        `Hey ${name}. Saturday — I won't bug you unless it matters.`,
      ];
    case "Sunday":
      return [
        `Sunday, ${name}. I'll prep things gently for the week.`,
        `${name}, Sunday. Soft start.`,
      ];
    default:
      return [
        `${dow}, ${name}. I'm on.`,
        `Hey ${name} — ${dow}.`,
      ];
  }
}

function calmStateLines(name: string): string[] {
  return [
    `Quiet start so far, ${name}. I'm watching the important stuff.`,
    `No urgent signals, ${name}. I'll keep watching.`,
    `${name} — nothing pressing. I'll flag what matters.`,
    `All quiet on your end, ${name}. I'll flag what matters.`,
  ];
}

function appStateLines(name: string, ctx: GreetingContext): string[] {
  const lines: string[] = [];
  const unread = ctx.unreadEmailCount ?? 0;
  const jobs = ctx.pendingJobsCount ?? 0;
  const actions = ctx.pendingActionsCount ?? 0;
  const next = ctx.nextCalendarEvent ?? null;

  if (unread > 0 && next) {
    lines.push(
      `${name}, you've got ${unread} unread email${unread === 1 ? "" : "s"} and ${next.title} coming up.`,
    );
  }
  if (unread > 0 && !next) {
    lines.push(
      `${name}, ${unread} unread email${unread === 1 ? "" : "s"} waiting. Nothing urgent on the calendar.`,
    );
  }
  if (jobs > 0) {
    lines.push(
      `${name}, I found ${jobs} job${jobs === 1 ? "" : "s"} worth checking.`,
    );
  }
  if (actions > 0) {
    lines.push(
      `${name}, you've got ${actions} pending action${actions === 1 ? "" : "s"} waiting on you.`,
    );
  }
  return lines;
}

// ----- Public picker ----------------------------------------------------

export function generateWakeupGreeting(
  context: GreetingContext = {},
): WakeupGreeting {
  const now = context.now ?? new Date();
  const rng = context.rng ?? Math.random;
  const name = (context.userName ?? "Wasif").trim() || "Wasif";
  const tod = timeOfDay(now);
  // DOW has length 7; getDay() ∈ [0,6]. The fallback satisfies
  // noUncheckedIndexedAccess without changing runtime behavior.
  const dow = DOW[now.getDay()] ?? "Today";
  const factKey = monthDayKey(now);
  const dateFact = DATE_FACTS[factKey] ?? null;

  const hadAppState =
    context.unreadEmailCount !== undefined ||
    context.pendingJobsCount !== undefined ||
    context.pendingActionsCount !== undefined ||
    context.nextCalendarEvent !== undefined;
  const hadCurrentContext = Boolean(context.currentContext?.text);

  // Weighted category roll. We hand-pick weights to feel natural:
  //  - welcome is always available
  //  - time-of-day and day-of-week are always available
  //  - date-fact only when one exists
  //  - app-state only when context was provided
  //  - current-context only when a real provider supplied text
  type Candidate = {
    category: GreetingCategory;
    weight: number;
    lines: string[];
  };
  const candidates: Candidate[] = [];
  candidates.push({ category: "welcome", weight: 2, lines: welcomeLines(name) });
  candidates.push({
    category: "time-of-day",
    weight: 3,
    lines: timeOfDayLines(name, tod),
  });
  candidates.push({
    category: "day-of-week",
    weight: 2,
    lines: dayOfWeekLines(name, dow),
  });
  if (dateFact) {
    candidates.push({
      category: "date-fact",
      weight: 4, // Slight boost — facts feel fresh and personal.
      lines: [`${dateFact} Welcome back, ${name}.`, `${name} — ${dateFact}`],
    });
  }
  const appLines = appStateLines(name, context);
  if (hadAppState && appLines.length > 0) {
    candidates.push({ category: "app-state", weight: 4, lines: appLines });
  } else if (hadAppState) {
    // App state was supplied but nothing actionable.
    candidates.push({
      category: "calm-state",
      weight: 2,
      lines: calmStateLines(name),
    });
  }
  if (hadCurrentContext && context.currentContext) {
    candidates.push({
      category: "current-context",
      weight: 3,
      lines: [`${context.currentContext.text} — welcome back, ${name}.`],
    });
  }

  // Weighted pick. The first candidate is always present (we push
  // `welcome` unconditionally above).
  const total = candidates.reduce((s, c) => s + c.weight, 0);
  let roll = rng() * total;
  let chosen: Candidate = candidates[0] as Candidate;
  for (const c of candidates) {
    if (roll < c.weight) {
      chosen = c;
      break;
    }
    roll -= c.weight;
  }

  const message = pick(chosen.lines, rng);
  return {
    message,
    category: chosen.category,
    shouldSpeak: message.length <= 140,
    debug: {
      timeOfDay: tod,
      dayOfWeek: dow,
      isoDate: isoDate(now),
      hadAppState,
      hadCurrentContext,
    },
  };
}

/**
 * Tiny deterministic RNG for tests. Same seed → same sequence.
 * Mulberry32; ample mixing for the size of the bank.
 */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
