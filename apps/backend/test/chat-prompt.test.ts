import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  buildChatSystemPrompt,
  describeChatPromptContext,
} from "../src/services/chat.system-prompt.js";
import { directIdentityReply } from "../src/services/identity.js";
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

  it("instructs the model to resolve first-person and shared pronouns as Wasif context", () => {
    const prompt = buildChatSystemPrompt(describeChatPromptContext(personalStatus()));
    assert.match(prompt, /interpret those as references to Wasif K/);
    assert.match(prompt, /"we", "us", or "our"/);
    assert.match(prompt, /"When am I born\?" is a question about Wasif K's date of birth/);
    assert.match(prompt, /Which high school did we go to/);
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
    ["What's your name?", /^Waz\.$/],
    ["Who are you?", /I'm Waz — AI Wasif\./],
    ["Who am I?", /real Wasif/],
    ["Who are we?", /real Wasif.*Waz.*AI Wasif/],
    ["Why do you sound like me?", /AI version/],
    ["Are you Wasif?", /AI version.*real Wasif/],
    ["Are you me?", /AI version.*real Wasif/],
    ["Can you tell me what to do?", /can't command real Wasif/],
    ["Who is the real Wasif?", /You are.*AI Wasif/],
  ];

  for (const [prompt, expected] of cases) {
    it(`answers ${prompt}`, () => {
      assert.match(directIdentityReply(prompt) ?? "", expected);
    });
  }

  it("does not intercept memory-backed shared-context questions", () => {
    assert.equal(directIdentityReply("Which high school did we go to?"), null);
  });
});
