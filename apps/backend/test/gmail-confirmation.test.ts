import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { TEST_ONLY } from "../src/services/jobs/gmail-validator.js";

/**
 * Coverage for the Gmail-confirmation validator query construction
 * (ADR-0018 + the validator already required by ADR-0010 / 0017).
 *
 *   1. Confirmation subject patterns match the canonical phrases
 *      Greenhouse/Lever/Ashby emit; reject unrelated subjects.
 *   2. Company normalisation strips the legal suffixes ("Inc",
 *      "LLC", "Ltd", …) and non-alphanumerics so a confirmation
 *      from "Acme Inc." matches a canonical row company of "Acme".
 *   3. Domain-carries-company helper accepts "@careers.acme.com"
 *      but rejects "@notification.unrelated.com".
 *   4. Title tokenisation drops generic words ("Senior", "Engineer",
 *      "Manager", "of", "the", level qualifiers) so a confirmation
 *      with a different role at the same company isn't a match.
 */

describe("SUBJECT_PATTERNS", () => {
  const fixtures: { subject: string; expect: boolean }[] = [
    { subject: "Application received: Senior Engineer at Acme", expect: true },
    { subject: "Thanks for applying to Anthropic", expect: true },
    { subject: "We've received your application", expect: true },
    { subject: "Your application has been received", expect: true },
    { subject: "Your application to Lever", expect: true },
    { subject: "Application submitted — Anthropic", expect: true },
    { subject: "Thank you for your interest in BlockCo", expect: true },
    { subject: "Re: project update", expect: false },
    { subject: "Your weekly digest", expect: false },
  ];
  for (const { subject, expect } of fixtures) {
    it(`${expect ? "matches" : "rejects"} "${subject}"`, () => {
      const hit = TEST_ONLY.SUBJECT_PATTERNS.some((re) => re.test(subject));
      assert.equal(hit, expect);
    });
  }
});

describe("normaliseCompany", () => {
  it("strips legal suffixes and non-alphanumerics", () => {
    assert.equal(TEST_ONLY.normaliseCompany("Acme, Inc."), "acme");
    assert.equal(TEST_ONLY.normaliseCompany("Acme Inc"), "acme");
    assert.equal(TEST_ONLY.normaliseCompany("Anthropic"), "anthropic");
    assert.equal(TEST_ONLY.normaliseCompany("Acme LLC"), "acme");
  });
});

describe("domainCarriesCompany", () => {
  it("accepts an exact-domain match", () => {
    assert.equal(
      TEST_ONLY.domainCarriesCompany("careers@anthropic.com", "anthropic"),
      true,
    );
  });
  it("accepts a subdomain that contains the company token", () => {
    assert.equal(
      TEST_ONLY.domainCarriesCompany("no-reply@careers.acme.com", "acme"),
      true,
    );
  });
  it("rejects an unrelated domain", () => {
    assert.equal(
      TEST_ONLY.domainCarriesCompany("no-reply@notification.example.com", "acme"),
      false,
    );
  });
});

describe("tokenizeTitle", () => {
  it("drops level qualifiers and generic suffixes", () => {
    const tokens = TEST_ONLY.tokenizeTitle("Senior Backend Engineer");
    assert.ok(tokens.includes("backend"));
    assert.ok(!tokens.includes("senior"));
    assert.ok(!tokens.includes("engineer"));
  });
  it("returns an empty list when nothing distinctive remains", () => {
    const tokens = TEST_ONLY.tokenizeTitle("Senior Engineer");
    assert.equal(tokens.length, 0);
  });
});

describe("recent window", () => {
  it("uses a 14-day default window", () => {
    assert.equal(TEST_ONLY.RECENT_WINDOW_DAYS, 14);
  });
});
