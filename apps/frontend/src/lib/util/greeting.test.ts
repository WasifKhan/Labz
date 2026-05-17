import { describe, expect, it } from "vitest";

import {
  generateWakeupGreeting,
  seededRng,
  type GreetingContext,
} from "./greeting";

const MORNING = new Date("2026-05-14T08:30:00"); // Thursday
const AFTERNOON = new Date("2026-05-14T13:30:00");
const EVENING = new Date("2026-05-14T20:30:00");
const LATE_NIGHT = new Date("2026-05-15T02:30:00");
const PI_DAY = new Date("2026-03-14T10:00:00"); // Saturday
const FRIDAY = new Date("2026-05-15T10:00:00");

function ctx(overrides: Partial<GreetingContext> = {}): GreetingContext {
  return {
    userName: "Wasif",
    now: MORNING,
    rng: seededRng(1),
    ...overrides,
  };
}

describe("generateWakeupGreeting — shape and basics", () => {
  it("returns a non-empty message, category, and debug info", () => {
    const g = generateWakeupGreeting(ctx());
    expect(g.message.length).toBeGreaterThan(0);
    expect(g.message.length).toBeLessThan(180);
    expect([
      "welcome",
      "time-of-day",
      "day-of-week",
      "date-fact",
      "calm-state",
      "app-state",
      "current-context",
    ]).toContain(g.category);
    expect(g.debug.isoDate).toBe("2026-05-14");
    expect(g.debug.dayOfWeek).toBe("Thursday");
  });

  it("addresses Wasif by name", () => {
    const g = generateWakeupGreeting(ctx());
    expect(g.message).toContain("Wasif");
  });

  it("falls back to 'Wasif' when no name is supplied", () => {
    const g = generateWakeupGreeting({
      now: MORNING,
      rng: seededRng(2),
      userName: null,
    });
    expect(g.message).toContain("Wasif");
  });

  it("falls back to 'Wasif' on blank name (whitespace-only)", () => {
    const g = generateWakeupGreeting({
      now: MORNING,
      rng: seededRng(3),
      userName: "   ",
    });
    expect(g.message).toContain("Wasif");
  });
});

describe("generateWakeupGreeting — variation", () => {
  it("produces different messages across seeds", () => {
    const seen = new Set<string>();
    for (let s = 0; s < 32; s++) {
      const g = generateWakeupGreeting(ctx({ rng: seededRng(s) }));
      seen.add(g.message);
    }
    // Bank size means we should easily clear 3 distinct lines.
    expect(seen.size).toBeGreaterThan(3);
  });

  it("is deterministic for a given seed and timestamp", () => {
    const a = generateWakeupGreeting(ctx({ rng: seededRng(42) }));
    const b = generateWakeupGreeting(ctx({ rng: seededRng(42) }));
    expect(a).toEqual(b);
  });
});

describe("generateWakeupGreeting — time of day", () => {
  it("classifies morning / afternoon / evening / late-night", () => {
    expect(generateWakeupGreeting(ctx({ now: MORNING })).debug.timeOfDay).toBe(
      "morning",
    );
    expect(
      generateWakeupGreeting(ctx({ now: AFTERNOON })).debug.timeOfDay,
    ).toBe("afternoon");
    expect(generateWakeupGreeting(ctx({ now: EVENING })).debug.timeOfDay).toBe(
      "evening",
    );
    expect(
      generateWakeupGreeting(ctx({ now: LATE_NIGHT })).debug.timeOfDay,
    ).toBe("late-night");
  });

  it("at least sometimes uses a time-of-day template at the right hour", () => {
    let hit = false;
    for (let s = 0; s < 64; s++) {
      const g = generateWakeupGreeting(ctx({ now: MORNING, rng: seededRng(s) }));
      if (g.category === "time-of-day" && /morning/i.test(g.message)) {
        hit = true;
        break;
      }
    }
    expect(hit).toBe(true);
  });
});

describe("generateWakeupGreeting — date facts", () => {
  it("can surface the Pi Day fact on March 14", () => {
    let saw = false;
    for (let s = 0; s < 64; s++) {
      const g = generateWakeupGreeting({
        userName: "Wasif",
        now: PI_DAY,
        rng: seededRng(s),
      });
      if (g.category === "date-fact" && /pi day/i.test(g.message)) {
        saw = true;
        break;
      }
    }
    expect(saw).toBe(true);
  });

  it("does not invent a date fact on an ordinary day", () => {
    for (let s = 0; s < 32; s++) {
      const g = generateWakeupGreeting(ctx({ now: MORNING, rng: seededRng(s) }));
      expect(g.category).not.toBe("date-fact");
    }
  });
});

describe("generateWakeupGreeting — day of week", () => {
  it("can produce a Friday-flavored line on Friday", () => {
    let saw = false;
    for (let s = 0; s < 64; s++) {
      const g = generateWakeupGreeting({
        userName: "Wasif",
        now: FRIDAY,
        rng: seededRng(s),
      });
      if (/friday/i.test(g.message)) {
        saw = true;
        break;
      }
    }
    expect(saw).toBe(true);
  });
});

describe("generateWakeupGreeting — app state", () => {
  it("mentions unread mail when count > 0", () => {
    let saw = false;
    for (let s = 0; s < 64; s++) {
      const g = generateWakeupGreeting(
        ctx({ unreadEmailCount: 3, rng: seededRng(s) }),
      );
      if (g.category === "app-state" && /3 unread/.test(g.message)) {
        saw = true;
        break;
      }
    }
    expect(saw).toBe(true);
  });

  it("uses singular form for one unread", () => {
    let saw = false;
    for (let s = 0; s < 64; s++) {
      const g = generateWakeupGreeting(
        ctx({ unreadEmailCount: 1, rng: seededRng(s) }),
      );
      if (g.category === "app-state" && /1 unread email\b/.test(g.message)) {
        saw = true;
        break;
      }
    }
    expect(saw).toBe(true);
  });

  it("can produce a calm-state line when all counts are zero", () => {
    let saw = false;
    for (let s = 0; s < 64; s++) {
      const g = generateWakeupGreeting(
        ctx({
          unreadEmailCount: 0,
          pendingJobsCount: 0,
          pendingActionsCount: 0,
          nextCalendarEvent: null,
          rng: seededRng(s),
        }),
      );
      if (g.category === "calm-state") {
        saw = true;
        break;
      }
    }
    expect(saw).toBe(true);
  });

  it("never produces an app-state line when no state was supplied", () => {
    for (let s = 0; s < 64; s++) {
      const g = generateWakeupGreeting(ctx({ rng: seededRng(s) }));
      expect(g.category).not.toBe("app-state");
      expect(g.category).not.toBe("calm-state");
    }
  });
});

describe("generateWakeupGreeting — safety: no fake news", () => {
  it("never produces a current-context greeting without a provider", () => {
    for (let s = 0; s < 200; s++) {
      const g = generateWakeupGreeting(ctx({ rng: seededRng(s) }));
      expect(g.category).not.toBe("current-context");
      expect(g.debug.hadCurrentContext).toBe(false);
    }
  });

  it("never mentions wars, elections, headlines, or breaking news", () => {
    const forbidden = /\b(war|breaking|headline|election|attack|stocks?|markets?|trump|biden|harris|crisis)\b/i;
    for (let s = 0; s < 200; s++) {
      const g = generateWakeupGreeting(
        ctx({
          rng: seededRng(s),
          now: new Date(2026, s % 12, ((s * 7) % 27) + 1, 10),
          unreadEmailCount: s % 5,
          pendingJobsCount: s % 4,
        }),
      );
      expect(g.message).not.toMatch(forbidden);
    }
  });

  it("only references current context when a provider supplied text", () => {
    const g = generateWakeupGreeting(
      ctx({
        currentContext: {
          text: "Calm news day overall",
          fetchedAt: new Date(),
        },
        // Force the picker toward current-context with many seeds.
      }),
    );
    expect(g.debug.hadCurrentContext).toBe(true);
  });
});

describe("generateWakeupGreeting — shouldSpeak", () => {
  it("marks short messages as speakable", () => {
    const g = generateWakeupGreeting(ctx({ rng: seededRng(0) }));
    expect(g.shouldSpeak).toBe(true);
  });
});
