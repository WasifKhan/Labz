import type { ActionDescriptor } from "./_types.js";

export const SOCIAL_CATALOG: Record<string, ActionDescriptor> = {
  // Social surfaces (read + draft + publish).
  "social.status.read": {
    actionClass: "social.status.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read per-platform connection state and capabilities.",
    requiresFreshApproval: false,
  },
  "social.summary.read": {
    actionClass: "social.summary.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Build the multi-platform social summary for the home page.",
    requiresFreshApproval: false,
  },
  "social.account.read": {
    actionClass: "social.account.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "Read per-platform account profile info (handle, counts).",
    requiresFreshApproval: false,
  },
  "social.feed.read": {
    actionClass: "social.feed.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "List recent posts from connected social platforms.",
    requiresFreshApproval: false,
  },
  "social.messages.read": {
    actionClass: "social.messages.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "List recent DMs / mentions where official APIs allow.",
    requiresFreshApproval: false,
  },
  "social.draft.create": {
    actionClass: "social.draft.create",
    riskClass: "low",
    reversibility: "reversible",
    description:
      "Create a local social-media draft. No platform mutation — drafts " +
      "are local until an explicit publish action runs.",
    requiresFreshApproval: false,
  },
  "social.draft.read": {
    actionClass: "social.draft.read",
    riskClass: "low",
    reversibility: "reversible",
    description: "List local social-media drafts.",
    requiresFreshApproval: false,
  },
  "social.publish": {
    // Classified low-risk by the same UI-click-as-consent carve-out
    // as `phone.message.send`. Real-platform publishing is also
    // architecturally blocked by the platform-specific provider
    // placeholders (every `publish()` returns `state: "blocked"`
    // for unauthorised platforms) until a per-platform ADR lands.
    actionClass: "social.publish",
    riskClass: "low",
    reversibility: "partially-reversible",
    description:
      "Publish a previously-saved draft to its platform. Always tied to an " +
      "explicit UI publish click; the audit entry records draft id, " +
      "platform, and outcome.",
    requiresFreshApproval: false,
  },
};
