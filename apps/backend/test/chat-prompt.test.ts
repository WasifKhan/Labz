import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  buildChatSystemPrompt,
  describeChatPromptContext,
} from "../src/services/chat.system-prompt.js";
import { looksLikePersonalContextQuestion } from "../src/services/chat.js";
import {
  directIdentityReply,
  expandIdentityKeywords,
  promptUsesIdentityToken,
} from "../src/services/identity.js";
import type { PersonalContextSource, PersonalContextStatus } from "@waz/contracts";

function source(
  id: string,
  state: PersonalContextSource["state"],
  required = true,
  reason = "",
): PersonalContextSource {
  return { id, label: id, state, required, reason };
}

function personalStatus(partial: Partial<PersonalContextStatus> = {}): PersonalContextStatus {
  return {
    name: "personal",
    status: "ready",
    notes: "",
    identityLoaded: true,
    displayName: "Wasif K",
    primaryEmail: "wasif@example.invalid",
    sources: [
      source("identity", "ready"),
      source("llm.openai", "ready"),
      source("google.identity", "ready"),
      source("google.gmail", "ready"),
      source("google.calendar", "ready"),
      source("google.drive", "ready"),
    ],
    ...partial,
  };
}

describe("buildChatSystemPrompt — Wasif-first identity (ADR-0007)", () => {
  it("embeds the configured display name and primary email", () => {
    const prompt = buildChatSystemPrompt(describeChatPromptContext(personalStatus()));
    assert.match(prompt, /Waz — AI Wasif/);
    assert.match(prompt, /persistent AI version of Wasif K/);
    assert.match(prompt, /primary email is wasif@example\.invalid/);
  });

  it("instructs the model to resolve first-person, shared, AND second-person pronouns as Wasif context", () => {
    const prompt = buildChatSystemPrompt(describeChatPromptContext(personalStatus()));
    assert.match(prompt, /resolve to the same person: Wasif K/);
    // First-person, shared, AND second-person all listed.
    assert.match(prompt, /"I", "me", "my", "myself", "mine"/);
    assert.match(prompt, /"we", "us", "our", "ours", "ourselves"/);
    assert.match(prompt, /"you", "your", "yours", "yourself"/);
    // The high-school example must list all three pronoun framings so
    // the model collapses them into one Wasif-memory lookup.
    assert.match(prompt, /Which high school did we go to/);
    assert.match(prompt, /your high school days/);
    assert.match(prompt, /my high school days/);
    assert.match(prompt, /"When am I born\?" is a question about Wasif K's date of birth/);
  });

  it("embeds the AI Wasif identity doctrine and direct identity examples", () => {
    const prompt = buildChatSystemPrompt(describeChatPromptContext(personalStatus()));
    assert.match(prompt, /Waz is AI Wasif/);
    assert.match(prompt, /The human user is real Wasif/);
    assert.match(prompt, /What.?s my name\? -> Wasif\./);
    assert.match(prompt, /Who are you\? -> I.m Waz . AI Wasif/);
    assert.match(prompt, /Can you tell me what to do\? -> I can suggest/);
  });

  it("lists configured personal-data sources with their state", () => {
    const prompt = buildChatSystemPrompt(describeChatPromptContext(personalStatus()));
    assert.match(prompt, /google\.gmail/);
    assert.match(prompt, /google\.calendar/);
    assert.match(prompt, /google\.drive/);
  });

  it("directs the model to surface app-config problems for missing sources, not generic refusals", () => {
    const prompt = buildChatSystemPrompt(
      describeChatPromptContext(
        personalStatus({
          sources: [
            source("identity", "ready"),
            source("llm.openai", "ready"),
            source("google.identity", "not-configured", true, "GOOGLE_CLIENT_ID missing"),
            source("google.gmail", "not-configured", true, "GOOGLE_CLIENT_ID missing"),
            source("google.calendar", "not-configured", true, "GOOGLE_CLIENT_ID missing"),
            source("google.drive", "not-configured", true, "GOOGLE_CLIENT_ID missing"),
          ],
        }),
      ),
    );
    assert.match(prompt, /app-config problem/);
    assert.match(prompt, /not-configured/);
    // The prompt must explicitly instruct the model NOT to default to
    // the generic "I don't have access to personal information" reply.
    assert.match(
      prompt,
      /do NOT respond with a generic "I don't have access to personal information"/,
    );
  });

  it("injects the chill-Toronto persona block (banter, anti-corporate)", () => {
    const prompt = buildChatSystemPrompt(describeChatPromptContext(personalStatus()));
    // Personality framing.
    assert.match(prompt, /Personality:/);
    assert.match(prompt, /chill, laid-back|laid[- ]back/i);
    assert.match(prompt, /Toronto/);
    assert.match(prompt, /friend/);
    // Anti-corporate assistant phrasing — banned openers explicitly listed.
    assert.match(prompt, /Certainly|I'd be happy to assist|As an AI/);
    // Banter guardrails — non-negotiable.
    assert.match(prompt, /Banter guardrails/);
    assert.match(prompt, /frustrated|stressed|serious|professional tone/);
    assert.match(prompt, /protected attributes|slurs|sexual content/);
  });

  it("falls back to 'Wasif' when display name is not configured", () => {
    const prompt = buildChatSystemPrompt(
      describeChatPromptContext(
        personalStatus({ displayName: null, primaryEmail: null, identityLoaded: false }),
      ),
    );
    assert.match(prompt, /persistent AI version of Wasif/);
    assert.doesNotMatch(prompt, /undefined|null/);
  });
});

describe("directIdentityReply — AI Wasif conversation invariants", () => {
  const cases: Array<[string, RegExp]> = [
    ["What's my name?", /^Wasif\.$/],
    ["whats my name", /^Wasif\.$/],
    ["What is my name?", /^Wasif\.$/],
    ["What's your name?", /^Waz\.$/],
    ["Who are you?", /I'm Waz — AI Wasif\./],
    ["Who am I?", /real Wasif/],
    ["Who are we?", /real Wasif.*Waz.*AI Wasif/],
    ["Why do you sound like me?", /AI version/],
    ["Why do you talk like me?", /AI version/],
    ["Are you Wasif?", /AI version.*real Wasif/],
    ["Are you me?", /AI version.*real Wasif/],
    ["Are you the real Wasif?", /AI version.*real Wasif/],
    ["Are you AI Wasif?", /AI version.*real Wasif/],
    ["Can you tell me what to do?", /can't command real Wasif/],
    ["Who is the real Wasif?", /You are.*AI Wasif/],
    ["Who's the real Wasif?", /You are.*AI Wasif/],
    ["who's the real wasif", /You are.*AI Wasif/],
  ];

  for (const [prompt, expected] of cases) {
    it(`answers ${prompt}`, () => {
      assert.match(directIdentityReply(prompt) ?? "", expected);
    });
  }

  it("does not intercept memory-backed shared-context questions", () => {
    assert.equal(directIdentityReply("Which high school did we go to?"), null);
  });

  it("does not intercept second-person memory questions — they go to retrieval, not canned reply", () => {
    assert.equal(
      directIdentityReply("Tell me about memories from your high school days."),
      null,
    );
    assert.equal(
      directIdentityReply("Tell me about memories from our high school days."),
      null,
    );
    assert.equal(
      directIdentityReply("Tell me about memories from my high school days."),
      null,
    );
  });
});

describe("promptUsesIdentityToken — pronoun-collapse detection", () => {
  it("recognises first-person pronouns", () => {
    assert.equal(promptUsesIdentityToken("Which high school did I go to?"), true);
    assert.equal(promptUsesIdentityToken("Tell me about my diary"), true);
    assert.equal(promptUsesIdentityToken("when am I born"), true);
  });

  it("recognises second-person pronouns addressed to Waz", () => {
    assert.equal(
      promptUsesIdentityToken("Tell me about memories from your high school days."),
      true,
    );
    assert.equal(promptUsesIdentityToken("what are your long term goals"), true);
    assert.equal(promptUsesIdentityToken("what's yours"), true);
  });

  it("recognises shared pronouns", () => {
    assert.equal(promptUsesIdentityToken("Which high school did we go to?"), true);
    assert.equal(promptUsesIdentityToken("memories from our high school days"), true);
    assert.equal(promptUsesIdentityToken("us"), true);
  });

  it("recognises identity aliases", () => {
    assert.equal(promptUsesIdentityToken("when was Wasif born"), true);
    assert.equal(promptUsesIdentityToken("hey AI Wasif"), true);
    assert.equal(promptUsesIdentityToken("Waz, are you there?"), true);
  });

  it("returns false for prompts with no identity reference", () => {
    assert.equal(promptUsesIdentityToken("what is the weather today"), false);
    assert.equal(promptUsesIdentityToken("define photosynthesis"), false);
  });
});

describe("expandIdentityKeywords — anchor injection for retrieval", () => {
  it("returns ['wasif'] when the prompt uses any identity pronoun", () => {
    assert.deepEqual(expandIdentityKeywords("your high school days"), ["wasif"]);
    assert.deepEqual(expandIdentityKeywords("my high school days"), ["wasif"]);
    assert.deepEqual(expandIdentityKeywords("our high school days"), ["wasif"]);
    assert.deepEqual(expandIdentityKeywords("we went where for school?"), ["wasif"]);
  });

  it("returns [] for prompts with no identity reference", () => {
    assert.deepEqual(expandIdentityKeywords("what is the weather today"), []);
  });

  it("returns ['wasif'] when the prompt already names Wasif (idempotent at the retrieval layer)", () => {
    assert.deepEqual(expandIdentityKeywords("when was Wasif born"), ["wasif"]);
  });
});

describe("looksLikePersonalContextQuestion — second-person treated as personal", () => {
  it("treats 'your X' / 'yours' / 'yourself' as Wasif-memory questions", () => {
    assert.equal(
      looksLikePersonalContextQuestion("Tell me about memories from your high school days."),
      true,
    );
    assert.equal(looksLikePersonalContextQuestion("what's yours"), true);
    assert.equal(looksLikePersonalContextQuestion("introduce yourself"), true);
  });

  it("still treats first-person and shared pronouns as personal", () => {
    assert.equal(looksLikePersonalContextQuestion("my high school"), true);
    assert.equal(looksLikePersonalContextQuestion("our diary"), true);
  });

  it("does not treat a generic factual prompt as personal", () => {
    assert.equal(looksLikePersonalContextQuestion("what is the weather today"), false);
    assert.equal(looksLikePersonalContextQuestion("who is the prime minister"), false);
  });
});
