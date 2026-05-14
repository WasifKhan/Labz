import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { describeAction } from "../src/services/permissions.js";

/**
 * ADR-0009 §2 — exhaustive risk-classification tests for every new
 * Google mutation action class.
 *
 * Misclassifying a high-risk action as medium is a critical bug
 * (root CLAUDE.md §10). These tests are the guard. The ADR §2 table
 * is the contract; every row below mirrors a row of that table.
 *
 * Hard rule: `requiresFreshApproval` MUST be true for every action
 * the ADR marks "fresh approval: yes". A backend-engineer implementation
 * that flips one of these to medium or drops the fresh-approval flag
 * will fail loudly here.
 */

type Expected = {
  actionClass: string;
  riskClass: "low" | "medium" | "high";
  reversibility:
    | "reversible"
    | "partially-reversible"
    | "irreversible";
  requiresFreshApproval: boolean;
};

// ADR-0009 §2 — one row per action class. The "modify-shared" tier
// split for calendar events is recorded as a distinct action class
// because the ADR §2 table treats it as a separately-classified row.
const ADR_0009_CATALOG: Expected[] = [
  // Gmail
  { actionClass: "google.gmail.draft.create",
    riskClass: "medium", reversibility: "reversible", requiresFreshApproval: false },
  { actionClass: "google.gmail.message.modify-labels",
    riskClass: "medium", reversibility: "reversible", requiresFreshApproval: false },
  { actionClass: "google.gmail.message.trash",
    riskClass: "medium", reversibility: "reversible", requiresFreshApproval: false },
  { actionClass: "google.gmail.message.delete",
    riskClass: "high", reversibility: "irreversible", requiresFreshApproval: true },

  // Calendar
  { actionClass: "google.calendar.event.create",
    riskClass: "medium", reversibility: "reversible", requiresFreshApproval: false },
  { actionClass: "google.calendar.event.modify",
    riskClass: "medium", reversibility: "reversible", requiresFreshApproval: false },
  { actionClass: "google.calendar.event.modify.shared",
    riskClass: "high", reversibility: "partially-reversible", requiresFreshApproval: true },
  { actionClass: "google.calendar.event.delete",
    riskClass: "high", reversibility: "irreversible", requiresFreshApproval: true },

  // Drive
  { actionClass: "google.drive.file.create",
    riskClass: "medium", reversibility: "reversible", requiresFreshApproval: false },
  { actionClass: "google.drive.file.update-content",
    riskClass: "medium", reversibility: "reversible", requiresFreshApproval: false },
  { actionClass: "google.drive.file.rename",
    riskClass: "medium", reversibility: "reversible", requiresFreshApproval: false },
  { actionClass: "google.drive.file.move",
    riskClass: "medium", reversibility: "reversible", requiresFreshApproval: false },
  { actionClass: "google.drive.file.delete",
    riskClass: "high", reversibility: "irreversible", requiresFreshApproval: true },
  { actionClass: "google.drive.permission.modify",
    riskClass: "high", reversibility: "irreversible", requiresFreshApproval: true },

  // Docs
  { actionClass: "google.docs.document.modify",
    riskClass: "medium", reversibility: "reversible", requiresFreshApproval: false },

  // Contacts
  { actionClass: "google.contacts.contact.create",
    riskClass: "low", reversibility: "reversible", requiresFreshApproval: false },
  { actionClass: "google.contacts.contact.modify",
    riskClass: "medium", reversibility: "reversible", requiresFreshApproval: false },
  { actionClass: "google.contacts.contact.delete",
    riskClass: "high", reversibility: "irreversible", requiresFreshApproval: true },
];

describe("ADR-0009 §2 — risk classification catalogue", () => {
  for (const expected of ADR_0009_CATALOG) {
    describe(expected.actionClass, () => {
      it("is registered in the permissions catalogue", () => {
        // describeAction THROWS on unknown ids — that is the test.
        // Unregistered action classes cannot execute at all, so this
        // assertion is load-bearing.
        const descriptor = describeAction(expected.actionClass);
        assert.equal(descriptor.actionClass, expected.actionClass);
      });

      it(`has riskClass = "${expected.riskClass}"`, () => {
        const descriptor = describeAction(expected.actionClass);
        assert.equal(
          descriptor.riskClass,
          expected.riskClass,
          `${expected.actionClass} must be ${expected.riskClass}-risk per ADR-0009 §2; ` +
            `misclassifying a high-risk action as medium is a CRITICAL bug.`,
        );
      });

      it(`has reversibility = "${expected.reversibility}"`, () => {
        const descriptor = describeAction(expected.actionClass);
        // The ADR uses "reversible-but-visible" prose for the shared
        // calendar tier; the contract type is "partially-reversible".
        // Accept either spelling but require non-"reversible" for the
        // shared/irreversible cases.
        if (expected.reversibility === "partially-reversible") {
          assert.notEqual(
            descriptor.reversibility,
            "reversible",
            `${expected.actionClass} must NOT be fully "reversible" — ADR-0009 §2 ` +
              "marks the shared-calendar tier as visible-to-external-parties.",
          );
          assert.notEqual(
            descriptor.reversibility,
            "irreversible",
            `${expected.actionClass} should not be marked fully irreversible.`,
          );
        } else {
          assert.equal(descriptor.reversibility, expected.reversibility);
        }
      });

      it(`requiresFreshApproval = ${expected.requiresFreshApproval}`, () => {
        const descriptor = describeAction(expected.actionClass);
        assert.equal(
          descriptor.requiresFreshApproval,
          expected.requiresFreshApproval,
          `${expected.actionClass}: ADR-0009 §2 says "fresh approval: ` +
            `${expected.requiresFreshApproval ? "yes" : "no"}". ` +
            "Standing approvals are forbidden for high-risk classes.",
        );
      });

      if (expected.riskClass === "high") {
        it("HIGH-RISK invariant: requiresFreshApproval MUST be true", () => {
          const descriptor = describeAction(expected.actionClass);
          assert.equal(
            descriptor.requiresFreshApproval,
            true,
            `${expected.actionClass} is high-risk but requiresFreshApproval is false. ` +
              "This is a critical safety regression: root CLAUDE.md §5.2 requires per-action " +
              "fresh approval for every high-risk class.",
          );
        });
      }
    });
  }

  it("ADR-0006 supersession: google.gmail.send.execute remains high + fresh", () => {
    // ADR-0009 §1 collapses gmail.send under gmail.modify, but ADR-0006
    // §2's classification of google.gmail.send.execute as high + fresh
    // is preserved. Regression-guard that line.
    const send = describeAction("google.gmail.send.execute");
    assert.equal(send.riskClass, "high");
    assert.equal(send.requiresFreshApproval, true);
  });

  it("global invariant: NO high-risk action class skips fresh approval", () => {
    // Walks every ADR-0009 class and re-asserts the global rule.
    // Independent of the per-class loop above so a stray "false" in
    // the production catalog can't slip through if the table above
    // is edited.
    for (const expected of ADR_0009_CATALOG) {
      if (expected.riskClass !== "high") continue;
      const descriptor = describeAction(expected.actionClass);
      assert.equal(
        descriptor.requiresFreshApproval,
        true,
        `${expected.actionClass} is high-risk; requiresFreshApproval MUST be true.`,
      );
    }
  });
});
