import type { DrivePermissionDiff } from "@labz/contracts";

import { ValidationError } from "../../errors.js";
import type {
  DrivePermissionInput,
  DrivePermissionRecord,
} from "../../providers/google/index.js";

// Allowed enum values for Drive ACL fields. TypeScript enforces these at
// compile time but the route (`routes/google.ts`) parses untyped JSON, so
// a malformed request could submit `type: "admin"` or `role: "owner"` and
// rely on Google to reject. Defense-in-depth: throw a ValidationError at
// our boundary before the audit + approval chain even fires.
export const DRIVE_PERMISSION_TYPES = new Set<DrivePermissionInput["type"]>([
  "user",
  "group",
  "domain",
  "anyone",
]);
export const DRIVE_PERMISSION_ROLES = new Set<DrivePermissionInput["role"]>([
  "owner",
  "organizer",
  "fileOrganizer",
  "writer",
  "commenter",
  "reader",
]);

export function sanitizePermission(p: DrivePermissionInput): DrivePermissionInput {
  // Surface trusts inputs after this guard; the route parses untyped JSON
  // so we re-verify the enums here at the boundary.
  if (!DRIVE_PERMISSION_TYPES.has(p.type)) {
    throw new ValidationError(
      `Invalid Drive permission type "${String(p.type)}"; must be one of user|group|domain|anyone.`,
    );
  }
  if (!DRIVE_PERMISSION_ROLES.has(p.role)) {
    throw new ValidationError(
      `Invalid Drive permission role "${String(p.role)}"; must be one of owner|organizer|fileOrganizer|writer|commenter|reader.`,
    );
  }
  return {
    type: p.type,
    role: p.role,
    emailAddress: p.emailAddress?.trim(),
    domain: p.domain?.trim(),
    allowFileDiscovery: p.allowFileDiscovery,
    sendNotificationEmail: p.sendNotificationEmail,
  };
}

export function computeLinkShareTransition(
  current: DrivePermissionRecord[],
  add: DrivePermissionInput[],
  remove: string[],
): DrivePermissionDiff["linkShareTransition"] {
  const currentAnyone = current.find((p) => p.type === "anyone");
  const addingAnyone = add.find((p) => p.type === "anyone");
  const removingAnyone = currentAnyone && remove.includes(currentAnyone.id);
  if (addingAnyone && !currentAnyone) {
    return addingAnyone.allowFileDiscovery ? "enable-discoverable" : "enable-restricted";
  }
  if (removingAnyone) return "disable";
  if (!currentAnyone && !addingAnyone) return "none";
  return null;
}

export function renderPermissionPreview(fileName: string, diff: DrivePermissionDiff): string {
  const lines: string[] = [`File: ${fileName}`];
  if (diff.added.length > 0) {
    lines.push("Adding:");
    for (const a of diff.added) lines.push(`  + ${a.role} → ${a.principal}`);
  }
  if (diff.removed.length > 0) {
    lines.push("Removing:");
    for (const r of diff.removed) lines.push(`  - ${r.role} → ${r.principal}`);
  }
  if (diff.roleChanges.length > 0) {
    lines.push("Role changes:");
    for (const r of diff.roleChanges) {
      lines.push(`  ${r.principal}: ${r.fromRole} → ${r.toRole}`);
    }
  }
  if (diff.linkShareTransition && diff.linkShareTransition !== "none") {
    lines.push(`Link-share: ${diff.linkShareTransition}`);
  }
  return lines.join("\n");
}
