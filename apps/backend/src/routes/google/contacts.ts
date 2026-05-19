import type { FastifyInstance } from "fastify";
import type {
  ContactCreateExecuteResponse,
  ContactCreatePrepareResponse,
  ContactCreateRequest,
  ContactDeleteExecuteResponse,
  ContactDeletePrepareResponse,
  ContactDeleteRequest,
  ContactModifyExecuteResponse,
  ContactModifyPrepareResponse,
  ContactModifyRequest,
  GoogleMutationExecuteRequest,
} from "@labz/contracts";

import {
  jsonObject,
  optionalString,
  requireString,
  stringField,
} from "../_body.js";

export async function registerContactsRoutes(app: FastifyInstance): Promise<void> {
  // ===================================================================
  // Contacts mutation surfaces (ADR-0009 §2)
  // ===================================================================

  app.post<{
    Body: ContactCreateRequest;
    Reply: ContactCreatePrepareResponse;
  }>("/api/google/contacts/contact/create/prepare", async (req) => {
    const body = jsonObject<ContactCreateRequest>(req.body);
    return app.services.google.mutations.prepareContactCreate({
      givenName: optionalString(body, "givenName"),
      familyName: optionalString(body, "familyName"),
      emails: Array.isArray(body.emails) ? body.emails : undefined,
      phoneNumbers: Array.isArray(body.phoneNumbers) ? body.phoneNumbers : undefined,
      organizations: Array.isArray(body.organizations) ? body.organizations : undefined,
      notes: optionalString(body, "notes"),
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: ContactCreateExecuteResponse;
  }>("/api/google/contacts/contact/create", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeContactCreate(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });

  app.post<{
    Body: ContactModifyRequest;
    Reply: ContactModifyPrepareResponse;
  }>("/api/google/contacts/contact/modify/prepare", async (req) => {
    const body = jsonObject<ContactModifyRequest>(req.body);
    return app.services.google.mutations.prepareContactModify({
      resourceName: stringField(body, "resourceName"),
      givenName: optionalString(body, "givenName"),
      familyName: optionalString(body, "familyName"),
      emails: Array.isArray(body.emails) ? body.emails : undefined,
      phoneNumbers: Array.isArray(body.phoneNumbers) ? body.phoneNumbers : undefined,
      organizations: Array.isArray(body.organizations) ? body.organizations : undefined,
      notes: optionalString(body, "notes"),
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: ContactModifyExecuteResponse;
  }>("/api/google/contacts/contact/modify", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeContactModify(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });

  app.post<{
    Body: ContactDeleteRequest;
    Reply: ContactDeletePrepareResponse;
  }>("/api/google/contacts/contact/delete/prepare", async (req) => {
    const body = jsonObject<ContactDeleteRequest>(req.body);
    return app.services.google.mutations.prepareContactDelete({
      resourceName: stringField(body, "resourceName"),
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: ContactDeleteExecuteResponse;
  }>("/api/google/contacts/contact/delete", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeContactDelete(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });
}
