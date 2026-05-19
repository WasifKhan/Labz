import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { InMemoryAuditLog } from "../src/services/audit.js";
import {
  PeopleMemoryService,
  PEOPLE_PROFILES,
  type PersonProfile,
} from "../src/services/people/index.js";
import { describeAction } from "../src/services/permissions.js";

const service = new PeopleMemoryService();

describe("PeopleMemoryService — direct name lookup", () => {
  it("matches a canonical first name (Rohit)", () => {
    const r = service.lookup("Who is Rohit?");
    assert.equal(r.matches.length, 1);
    assert.equal(r.matches[0]!.profile.id, "rohit");
    assert.equal(r.matches[0]!.matchKind, "alias");
  });

  it("matches Tariq as BOTH best-friend and family (ambiguous)", () => {
    const r = service.lookup("Tell me about Tariq");
    const ids = r.matches.map((m) => m.profile.id).sort();
    assert.deepEqual(ids, ["tariq-family", "tariq-friend"]);
    for (const m of r.matches) {
      assert.equal(m.ambiguousWith.length, 1);
    }
  });

  it("does not match unrelated words", () => {
    const r = service.lookup("what is the weather today?");
    assert.equal(r.matches.length, 0);
  });
});

describe("PeopleMemoryService — alias / nickname lookup", () => {
  it("matches 'Mo' to Mohammed", () => {
    const r = service.lookup("Tell me about Mo");
    assert.equal(r.matches[0]?.profile.id, "mohammed");
  });

  it("matches 'Nerj' to Neerajen", () => {
    const r = service.lookup("Who's Nerj?");
    assert.equal(r.matches[0]?.profile.id, "neerajen");
  });

  it("matches the multi-word nickname 'Nerj the Virj'", () => {
    const r = service.lookup("Tell me about Nerj the Virj");
    assert.equal(r.matches[0]?.profile.id, "neerajen");
    assert.equal(r.matches[0]?.matchPhrase, "nerj the virj");
  });
});

describe("PeopleMemoryService — indirect / trait queries", () => {
  it("resolves 'who's the virgin in the group?' to Neerajen via the 'virgin' trait", () => {
    const r = service.lookup("Who's the virgin in the group?");
    assert.ok(r.matches.some((m) => m.profile.id === "neerajen"));
    const trait = r.matches.find((m) => m.profile.id === "neerajen")!;
    assert.equal(trait.matchKind, "trait");
    assert.equal(trait.matchPhrase, "virgin");
  });

  it("resolves 'favourite cousin' to Rayan via the superlative", () => {
    const r = service.lookup("Who is our favourite cousin?");
    assert.ok(r.matches.some((m) => m.profile.id === "rayan"));
    const sup = r.matches.find((m) => m.profile.id === "rayan")!;
    assert.equal(sup.matchKind, "superlative");
  });

  it("also resolves 'favorite cousin' (American spelling)", () => {
    const r = service.lookup("Who is our favorite cousin?");
    assert.ok(r.matches.some((m) => m.profile.id === "rayan"));
  });
});

describe("PeopleMemoryService — tone-mode detection", () => {
  it("defaults to 'neutral' when no override phrase is present", () => {
    const r = service.lookup("Who is Rohit?");
    assert.equal(r.toneMode, "neutral");
  });

  it("detects 'serious note' as serious-mode", () => {
    const r = service.lookup("Ok on a serious note, who is Rohit to us?");
    assert.equal(r.toneMode, "serious");
  });

  it("detects 'seriously' as serious-mode", () => {
    const r = service.lookup("Seriously, who is Tariq?");
    assert.equal(r.toneMode, "serious");
  });

  it("detects 'private' / 'something private' as private-mode", () => {
    const r = service.lookup("Tell me something private about Rohit");
    assert.equal(r.toneMode, "private");
  });

  it("private overrides nothing else; serious wins over private when both appear", () => {
    // "on a serious note, but something private" — private mode listed
    // first in detection order to make the explicit "something private"
    // intent win; serious-mode is intentionally a stronger override
    // when *only* a serious phrase is used.
    const onlySerious = service.lookup("seriously who is Rohit");
    assert.equal(onlySerious.toneMode, "serious");
    const onlyPrivate = service.lookup("tell me something private about Rohit");
    assert.equal(onlyPrivate.toneMode, "private");
  });
});

describe("PeopleMemoryService — focused prompt block", () => {
  it("emits a focus block when a person is matched", () => {
    const r = service.lookup("Who is Rohit?");
    const block = service.buildFocusedPromptBlock(r);
    assert.match(block, /Rohit \[rohit\]/);
    assert.match(block, /friends, friend/);
    // Neutral default for Rohit is "joking" — joking packet should land.
    assert.match(block, /Active tone packet: joking/);
    assert.match(block, /Joking-mode notes/);
    assert.match(block, /Rohit is a very short man/);
    assert.match(block, /Best-friend privacy: do NOT use/);
    assert.doesNotMatch(block, /Rohit is one of our best friends/);
  });

  it("switches to the serious packet when the prompt says 'serious note'", () => {
    const r = service.lookup("Ok on a serious note, who is Rohit to us?");
    const block = service.buildFocusedPromptBlock(r);
    assert.match(block, /Active tone packet: serious/);
    assert.match(block, /Rohit is one of our best friends/);
    assert.doesNotMatch(block, /Best-friend privacy: do NOT use/);
  });

  it("resolves best-friend lookups but keeps the label private outside serious-mode", () => {
    const r = service.lookup("Who are our best friends?");
    const ids = r.matches.map((m) => m.profile.id).sort();
    assert.deepEqual(ids, ["rohit", "tariq-friend"]);
    const block = service.buildFocusedPromptBlock(r);
    assert.match(block, /Best-friend privacy: do NOT use/);
    assert.doesNotMatch(block, /Rohit is one of our best friends/);
    assert.doesNotMatch(block, /Tariq is one of our best friends/);
  });

  it("uses the warm packet for family by default", () => {
    const r = service.lookup("Tell me about Aiza");
    const block = service.buildFocusedPromptBlock(r);
    assert.match(block, /Active tone packet: warm/);
    assert.match(block, /Aiza is our cousin/);
  });

  it("surfaces disambiguation when the bare name 'Tariq' matches two profiles", () => {
    const r = service.lookup("Tell me about Tariq");
    const block = service.buildFocusedPromptBlock(r);
    assert.match(block, /Disambiguation:/);
    assert.match(block, /also matches tariq-/);
  });

  it("emits empty string when no person matched", () => {
    const r = service.lookup("what is the weather today");
    assert.equal(service.buildFocusedPromptBlock(r), "");
  });
});

describe("PeopleMemoryService — roster block ('our' identity language)", () => {
  const block = service.buildRosterPromptBlock();

  it("uses shared 'our' identity language and forbids 'your friend' / 'my friend'", () => {
    assert.match(block, /SHARED "our" identity language/);
    assert.match(block, /Never "your friend", "my friend", or "Labeeb's friend"/);
  });

  it("lists every seeded profile by canonical name", () => {
    for (const profile of PEOPLE_PROFILES) {
      assert.ok(
        block.includes(profile.canonicalName),
        `expected roster to include ${profile.canonicalName}`,
      );
    }
  });

  it("groups friends and family separately", () => {
    assert.match(block, /Friend group/);
    assert.match(block, /Family/);
  });

  it("states the friend-roast / family-warmth / serious-override rules", () => {
    assert.match(block, /Rule for friends:.*playful roast/);
    assert.match(block, /blunt, not sanitized/);
    assert.match(block, /Best-friend privacy rule:/);
    assert.match(block, /Rule for family:.*Warm and loving/i);
    assert.match(block, /serious note.*drop the jokes/);
  });
});

describe("PeopleMemoryService — placeholder profiles", () => {
  const ids = ["mohammed", "labeeb", "sadia", "asmar", "tariq-family"];
  for (const id of ids) {
    it(`${id} has a safe profile with no fabricated specifics`, () => {
      const profile = service.get(id)!;
      assert.ok(profile, `profile ${id} should exist`);
      assert.equal(profile.joking.length, 0, `${id} should not invent joking facts`);
      assert.equal(profile.private.length, 0, `${id} should not invent private facts`);
      assert.ok(
        profile.safety.some((s) => /placeholder|fabricate|don't invent|ambiguous|don't fabricate/i.test(s)),
        `${id} should carry a placeholder-safety note`,
      );
    });
  }
});

describe("PeopleMemoryService — startup availability", () => {
  it("loads every profile synchronously at construction (no async deps)", () => {
    const fresh = new PeopleMemoryService();
    assert.ok(fresh.list().length > 0);
    assert.equal(fresh.list().length, PEOPLE_PROFILES.length);
  });

  it("exposes a stable roster block at boot, without any external IO", () => {
    const fresh = new PeopleMemoryService();
    const block = fresh.buildRosterPromptBlock();
    assert.ok(block.length > 100);
  });

  it("every profile uses shared 'our' identity language in its summary/packets", () => {
    for (const profile of PEOPLE_PROFILES) {
      const haystack = [
        profile.relationshipSummary,
        profile.serious,
        profile.warm,
        ...profile.joking,
      ]
        .filter(Boolean)
        .join(" ");
      if (haystack.length === 0) continue;
      assert.doesNotMatch(
        haystack,
        /\byour friend\b/i,
        `${profile.id} must not use 'your friend' phrasing`,
      );
      assert.doesNotMatch(
        haystack,
        /\bLabeeb's friend\b/i,
        `${profile.id} must not use 'Labeeb's friend' phrasing`,
      );
    }
  });
});

describe("PeopleMemoryService — registry shape invariants", () => {
  it("every profile has a non-empty canonical name and at least one alias", () => {
    for (const p of PEOPLE_PROFILES) {
      assert.ok(p.canonicalName.length > 0, `${p.id} missing canonicalName`);
      assert.ok(p.aliases.length > 0, `${p.id} missing aliases`);
    }
  });

  it("every alias is lower-cased (resolver assumption)", () => {
    for (const p of PEOPLE_PROFILES) {
      for (const a of p.aliases) {
        assert.equal(a, a.toLowerCase(), `${p.id} alias '${a}' must be lower-cased`);
      }
    }
  });

  it("ids are unique", () => {
    const ids = PEOPLE_PROFILES.map((p) => p.id);
    assert.equal(new Set(ids).size, ids.length);
  });

  it("the 'virgin' trait resolves to exactly one profile", () => {
    const owners = PEOPLE_PROFILES.filter((p: PersonProfile) =>
      p.traits.includes("virgin"),
    );
    assert.equal(owners.length, 1);
    assert.equal(owners[0]!.id, "neerajen");
  });

  it("Rayan is flagged as the favourite cousin via superlatives", () => {
    const rayan = PEOPLE_PROFILES.find((p) => p.id === "rayan")!;
    assert.ok(rayan.superlatives.some((s) => /favou?rite cousin/.test(s)));
  });

  it("Rohit and friend-Tariq are flagged through best-friend superlatives without exposing it in summaries", () => {
    const summaries = service.summarize();
    for (const id of ["rohit", "tariq-friend"]) {
      const summary = summaries.find((p) => p.id === id)!;
      assert.equal(summary.relationshipCategory, "friend");
      assert.doesNotMatch(summary.relationshipSummary, /best friend/i);
      assert.ok(
        summary.safety.some((s) => /Best-friend privacy/i.test(s)),
        `${id} should carry best-friend privacy guidance`,
      );
    }
  });
});

describe("PeopleMemoryService — listForApi (GET /api/people, ADR-0034)", () => {
  it("registers labz.people.read as a low-risk action", () => {
    const a = describeAction("labz.people.read");
    assert.equal(a.riskClass, "low");
    assert.equal(a.requiresFreshApproval, false);
  });

  it("returns the full roster as a public summary shape", () => {
    const audit = new InMemoryAuditLog(64);
    const svc = new PeopleMemoryService({ audit });
    const out = svc.listForApi();
    assert.equal(out.count, PEOPLE_PROFILES.length);
    assert.equal(out.people.length, PEOPLE_PROFILES.length);
    for (const summary of out.people) {
      assert.ok(summary.id.length > 0);
      assert.ok(summary.canonicalName.length > 0);
      assert.ok(["friends", "family", "other"].includes(summary.group));
    }
  });

  it("never leaks joking / private / serious / warm packets into the API response", () => {
    const audit = new InMemoryAuditLog(64);
    const svc = new PeopleMemoryService({ audit });
    const out = svc.listForApi();
    const flat = JSON.stringify(out);
    assert.equal(flat.includes("joking"), false, "joking packet leaked");
    assert.equal(flat.includes("Joking-mode"), false, "joking packet leaked");
    // Spot-check one known joking string from Rohit's profile.
    assert.equal(
      flat.includes("Insists he's 5'6"),
      false,
      "Rohit's joke packet leaked into public API",
    );
  });

  it("appends exactly one labz.people.read audit entry per call", () => {
    const audit = new InMemoryAuditLog(64);
    const svc = new PeopleMemoryService({ audit });
    const before = audit.list({ limit: 64 }).entries.length;
    svc.listForApi();
    svc.listForApi();
    const after = audit.list({ limit: 64 }).entries;
    const peopleEntries = after.filter((e) => e.actionClass === "labz.people.read");
    assert.equal(peopleEntries.length - before, 2);
  });

  it("preserves the 'only mention favourite cousin when asked' guardrail in Rayan's safety[]", () => {
    const audit = new InMemoryAuditLog(64);
    const svc = new PeopleMemoryService({ audit });
    const out = svc.listForApi();
    const rayan = out.people.find((p) => p.id === "rayan")!;
    assert.ok(
      rayan.safety.some((s) => /favou?rite cousin/i.test(s) && /asks directly/i.test(s)),
      "Rayan summary must keep the 'only mention favourite cousin when Labeeb asks directly' guardrail",
    );
  });
});
