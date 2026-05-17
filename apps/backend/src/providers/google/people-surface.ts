import { OAuthUpstreamError } from "./oauth-client.js";
import {
  PEOPLE_BASE,
  type SurfaceClientDeps,
  getJson,
  sendJson,
} from "./_http.js";

/**
 * People (Contacts) surface client. See providers/google/surfaces.ts
 * for the ADR-0004 / ADR-0009 preamble.
 */

export interface ContactInput {
  givenName?: string;
  familyName?: string;
  emails?: Array<{ value: string; type?: string }>;
  phoneNumbers?: Array<{ value: string; type?: string }>;
  organizations?: Array<{ name?: string; title?: string }>;
  notes?: string;
}

export interface ContactResource {
  resourceName: string;
  etag: string | null;
  displayName: string;
  emails: Array<{ value: string; type: string | null }>;
  phoneNumbers: Array<{ value: string; type: string | null }>;
  organizations: Array<{ name: string | null; title: string | null }>;
}

interface PeopleApiPerson {
  resourceName?: string;
  etag?: string;
  names?: Array<{ givenName?: string; familyName?: string; displayName?: string; metadata?: { primary?: boolean } }>;
  emailAddresses?: Array<{ value?: string; type?: string }>;
  phoneNumbers?: Array<{ value?: string; type?: string }>;
  organizations?: Array<{ name?: string; title?: string }>;
  biographies?: Array<{ value?: string }>;
}

function toContactResource(p: PeopleApiPerson): ContactResource {
  const primaryName =
    (p.names ?? []).find((n) => n.metadata?.primary) ?? (p.names ?? [])[0];
  const display =
    primaryName?.displayName ??
    [primaryName?.givenName, primaryName?.familyName].filter(Boolean).join(" ").trim() ??
    "";
  return {
    resourceName: p.resourceName ?? "",
    etag: p.etag ?? null,
    displayName: display || "(unnamed)",
    emails: (p.emailAddresses ?? []).map((e) => ({
      value: e.value ?? "",
      type: e.type ?? null,
    })),
    phoneNumbers: (p.phoneNumbers ?? []).map((n) => ({
      value: n.value ?? "",
      type: n.type ?? null,
    })),
    organizations: (p.organizations ?? []).map((o) => ({
      name: o.name ?? null,
      title: o.title ?? null,
    })),
  };
}

function toPeopleApiPerson(input: ContactInput): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (input.givenName || input.familyName) {
    out.names = [
      {
        givenName: input.givenName ?? "",
        familyName: input.familyName ?? "",
      },
    ];
  }
  if (input.emails && input.emails.length > 0) {
    out.emailAddresses = input.emails.map((e) => ({
      value: e.value,
      type: e.type,
    }));
  }
  if (input.phoneNumbers && input.phoneNumbers.length > 0) {
    out.phoneNumbers = input.phoneNumbers.map((p) => ({
      value: p.value,
      type: p.type,
    }));
  }
  if (input.organizations && input.organizations.length > 0) {
    out.organizations = input.organizations.map((o) => ({
      name: o.name,
      title: o.title,
    }));
  }
  if (input.notes) {
    out.biographies = [{ value: input.notes, contentType: "TEXT_PLAIN" }];
  }
  return out;
}

const PEOPLE_PERSON_FIELDS =
  "names,emailAddresses,phoneNumbers,organizations,biographies";

export class ContactsClient {
  private readonly fetchImpl: typeof fetch;
  constructor(deps: SurfaceClientDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  async getContact(
    accessToken: string,
    resourceName: string,
  ): Promise<ContactResource | null> {
    try {
      const body = await getJson<PeopleApiPerson>(
        `${PEOPLE_BASE}/${resourceName}?personFields=${encodeURIComponent(PEOPLE_PERSON_FIELDS)}`,
        accessToken,
        this.fetchImpl,
      );
      return toContactResource(body);
    } catch (err) {
      if (err instanceof OAuthUpstreamError && err.status === 404) return null;
      throw err;
    }
  }

  async createContact(
    accessToken: string,
    input: ContactInput,
  ): Promise<ContactResource> {
    const body = await sendJson<Record<string, unknown>, PeopleApiPerson>(
      `${PEOPLE_BASE}/people:createContact?personFields=${encodeURIComponent(PEOPLE_PERSON_FIELDS)}`,
      "POST",
      accessToken,
      toPeopleApiPerson(input),
      this.fetchImpl,
    );
    return toContactResource(body ?? {});
  }

  /**
   * People API requires `updatePersonFields` to enumerate which
   * field categories are being changed. The caller passes the keys
   * it set; we translate to the API field mask.
   */
  async modifyContact(
    accessToken: string,
    resourceName: string,
    etag: string,
    input: ContactInput,
  ): Promise<ContactResource> {
    const fields: string[] = [];
    if (input.givenName !== undefined || input.familyName !== undefined) fields.push("names");
    if (input.emails !== undefined) fields.push("emailAddresses");
    if (input.phoneNumbers !== undefined) fields.push("phoneNumbers");
    if (input.organizations !== undefined) fields.push("organizations");
    if (input.notes !== undefined) fields.push("biographies");
    const params = new URLSearchParams({
      updatePersonFields: fields.join(","),
      personFields: PEOPLE_PERSON_FIELDS,
    });
    const requestBody = { ...toPeopleApiPerson(input), etag };
    const body = await sendJson<Record<string, unknown>, PeopleApiPerson>(
      `${PEOPLE_BASE}/${resourceName}:updateContact?${params.toString()}`,
      "PATCH",
      accessToken,
      requestBody,
      this.fetchImpl,
    );
    return toContactResource(body ?? {});
  }

  async deleteContact(
    accessToken: string,
    resourceName: string,
  ): Promise<{ resourceName: string }> {
    await sendJson<undefined, void>(
      `${PEOPLE_BASE}/${resourceName}:deleteContact`,
      "DELETE",
      accessToken,
      undefined,
      this.fetchImpl,
    );
    return { resourceName };
  }
}
