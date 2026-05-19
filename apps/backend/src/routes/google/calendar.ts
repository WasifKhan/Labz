import type { FastifyInstance } from "fastify";
import type {
  CalendarEventCreateExecuteResponse,
  CalendarEventCreatePrepareResponse,
  CalendarEventCreateRequest,
  CalendarEventDeleteExecuteResponse,
  CalendarEventDeletePrepareResponse,
  CalendarEventDeleteRequest,
  CalendarEventDetailResponse,
  CalendarEventModifyExecuteResponse,
  CalendarEventModifyPrepareResponse,
  CalendarEventModifyRequest,
  CalendarSnippetsResponse,
  GoogleMutationExecuteRequest,
} from "@labz/contracts";

import {
  jsonObject,
  optionalString,
  requireObject,
  requireString,
  stringField,
} from "../_body.js";
import { parseLimit } from "./_helpers.js";

export async function registerCalendarRoutes(app: FastifyInstance): Promise<void> {
  app.get<{
    Querystring: { limit?: string };
    Reply: CalendarSnippetsResponse;
  }>("/api/google/calendar/upcoming", async (req) =>
    app.services.google.calendarUpcoming(parseLimit(req.query.limit)),
  );

  app.get<{
    Params: { id: string };
    Reply: CalendarEventDetailResponse;
  }>("/api/google/calendar/event/:id", async (req) =>
    app.services.google.calendarEventDetail(req.params.id),
  );

  // ===================================================================
  // Calendar mutation surfaces (ADR-0009 §2)
  // ===================================================================

  app.post<{
    Body: CalendarEventCreateRequest;
    Reply: CalendarEventCreatePrepareResponse;
  }>("/api/google/calendar/event/create/prepare", async (req) => {
    const body = jsonObject<CalendarEventCreateRequest>(req.body);
    return app.services.google.mutations.prepareCalendarEventCreate({
      summary: stringField(body, "summary"),
      description: optionalString(body, "description"),
      location: optionalString(body, "location"),
      start: requireObject(body.start, "start"),
      end: requireObject(body.end, "end"),
      attendees: Array.isArray(body.attendees) ? body.attendees : undefined,
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: CalendarEventCreateExecuteResponse;
  }>("/api/google/calendar/event/create", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeCalendarEventCreate(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });

  app.post<{
    Body: CalendarEventModifyRequest;
    Reply: CalendarEventModifyPrepareResponse;
  }>("/api/google/calendar/event/modify/prepare", async (req) => {
    const body = jsonObject<CalendarEventModifyRequest>(req.body);
    return app.services.google.mutations.prepareCalendarEventModify({
      eventId: stringField(body, "eventId"),
      summary: optionalString(body, "summary"),
      description: optionalString(body, "description"),
      location: optionalString(body, "location"),
      start: body.start ? requireObject(body.start, "start") : undefined,
      end: body.end ? requireObject(body.end, "end") : undefined,
      attendees: Array.isArray(body.attendees) ? body.attendees : undefined,
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: CalendarEventModifyExecuteResponse;
  }>("/api/google/calendar/event/modify", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeCalendarEventModify(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });

  app.post<{
    Body: CalendarEventDeleteRequest;
    Reply: CalendarEventDeletePrepareResponse;
  }>("/api/google/calendar/event/delete/prepare", async (req) => {
    const body = jsonObject<CalendarEventDeleteRequest>(req.body);
    return app.services.google.mutations.prepareCalendarEventDelete({
      eventId: stringField(body, "eventId"),
    });
  });
  app.post<{
    Body: GoogleMutationExecuteRequest;
    Reply: CalendarEventDeleteExecuteResponse;
  }>("/api/google/calendar/event/delete", async (req) => {
    const body = jsonObject<GoogleMutationExecuteRequest>(req.body);
    return app.services.google.mutations.executeCalendarEventDelete(
      requireString(body.prepareId, "prepareId"),
      requireString(body.approvalId, "approvalId"),
    );
  });
}
