import type {
  ContactCreateRequest,
  ContactView,
} from "@labz/contracts";

import type { ContactResource } from "../../providers/google/index.js";

import { stringOr } from "./_shared-helpers.js";

export function sanitizeContactEmails(input: ContactCreateRequest["emails"]): ContactView["emails"] {
  if (!Array.isArray(input)) return [];
  return input
    .map((e) => ({ value: stringOr(e?.value).trim(), type: e?.type }))
    .filter((e) => e.value.length > 0);
}
export function sanitizeContactPhones(input: ContactCreateRequest["phoneNumbers"]): ContactView["phoneNumbers"] {
  if (!Array.isArray(input)) return [];
  return input
    .map((p) => ({ value: stringOr(p?.value).trim(), type: p?.type }))
    .filter((p) => p.value.length > 0);
}
export function sanitizeContactOrgs(input: ContactCreateRequest["organizations"]): ContactView["organizations"] {
  if (!Array.isArray(input)) return [];
  return input
    .map((o) => ({ name: o?.name?.trim(), title: o?.title?.trim() }))
    .filter((o) => o.name || o.title);
}

export function contactToView(c: ContactResource): ContactView {
  const [givenName = "", familyName = ""] = c.displayName.split(/\s+/, 2);
  return {
    resourceName: c.resourceName,
    givenName,
    familyName,
    emails: c.emails.map((e) => ({ value: e.value, type: e.type ?? undefined })),
    phoneNumbers: c.phoneNumbers.map((p) => ({ value: p.value, type: p.type ?? undefined })),
    organizations: c.organizations.map((o) => ({
      name: o.name ?? undefined,
      title: o.title ?? undefined,
    })),
    notes: null,
  };
}

export function diffContactFields(before: ContactView, after: ContactView): string[] {
  const fields: string[] = [];
  if (before.givenName !== after.givenName || before.familyName !== after.familyName) {
    fields.push("name");
  }
  if (JSON.stringify(before.emails) !== JSON.stringify(after.emails)) fields.push("emails");
  if (JSON.stringify(before.phoneNumbers) !== JSON.stringify(after.phoneNumbers))
    fields.push("phoneNumbers");
  if (JSON.stringify(before.organizations) !== JSON.stringify(after.organizations))
    fields.push("organizations");
  if (before.notes !== after.notes) fields.push("notes");
  return fields;
}

export function renderContactPreview(
  before: ContactView | null,
  after: ContactView | null,
  banner?: string,
): string {
  const lines: string[] = [];
  if (banner) lines.push(banner);
  if (before) {
    lines.push("Before:");
    lines.push(`  Name: ${[before.givenName, before.familyName].filter(Boolean).join(" ")}`);
    if (before.emails.length > 0) lines.push(`  Emails: ${before.emails.map((e) => e.value).join(", ")}`);
    if (before.phoneNumbers.length > 0)
      lines.push(`  Phones: ${before.phoneNumbers.map((p) => p.value).join(", ")}`);
  }
  if (after) {
    lines.push("After:");
    lines.push(`  Name: ${[after.givenName, after.familyName].filter(Boolean).join(" ")}`);
    if (after.emails.length > 0) lines.push(`  Emails: ${after.emails.map((e) => e.value).join(", ")}`);
    if (after.phoneNumbers.length > 0)
      lines.push(`  Phones: ${after.phoneNumbers.map((p) => p.value).join(", ")}`);
  }
  return lines.join("\n");
}
