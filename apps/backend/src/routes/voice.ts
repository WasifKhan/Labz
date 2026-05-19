import type { FastifyInstance } from "fastify";
import type { VoiceCheckRequest, VoiceSpeakRequest } from "@labz/contracts";

import { jsonObject, requireObject } from "./_body.js";

/**
 * Voice routes (ADR-0020).
 *
 * `POST /api/voice/speak` synthesizes a short utterance via the
 * configured neural-TTS provider and returns binary audio. The
 * frontend Voice Agent's `ServerTtsAdapter` is the only consumer.
 *
 * Response shape:
 *   - 200 + `audio/<format>` body + `X-Audit-Id` / `X-Voice-*` headers.
 *   - 503 / 502 / 4xx with the standard ErrorEnvelope JSON when the
 *     provider is unconfigured, the upstream fails, or input is bad.
 */
export async function registerVoiceRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Body: VoiceCheckRequest }>(
    "/api/voice/verify",
    async (req, reply) => {
      const body = jsonObject<VoiceCheckRequest>(req.body);
      const result = await app.services.voice.verify({
        features: requireObject(body.features, "features"),
        profileId: typeof body.profileId === "string" ? body.profileId : undefined,
        wakeSessionId:
          typeof body.wakeSessionId === "string" ? body.wakeSessionId : undefined,
      });

      req.log.info(
        {
          auditId: result.auditId,
          passed: result.passed,
          score: result.score,
          threshold: result.threshold,
          reason: result.reason,
          profileId: body.profileId ?? null,
        },
        "voice.verify",
      );

      reply.send(result);
    },
  );

  app.post<{ Body: VoiceSpeakRequest }>(
    "/api/voice/speak",
    async (req, reply) => {
      const body = jsonObject<VoiceSpeakRequest>(req.body);
      const result = await app.services.voice.speak({
        text: typeof body.text === "string" ? body.text : "",
        instructions:
          typeof body.instructions === "string" ? body.instructions : undefined,
        voice: typeof body.voice === "string" ? body.voice : undefined,
        model: typeof body.model === "string" ? body.model : undefined,
        format: body.format,
        profileId: typeof body.profileId === "string" ? body.profileId : undefined,
      });

      req.log.info(
        {
          auditId: result.auditId,
          model: result.model,
          voice: result.voice,
          format: result.format,
          textChars: body.text?.length ?? 0,
          audioBytes: result.audio.byteLength,
          latencyMs: result.latencyMs,
        },
        "voice.speak",
      );

      reply
        .code(200)
        .header("Content-Type", contentTypeFor(result.format))
        .header("Cache-Control", "no-store")
        .header("X-Audit-Id", result.auditId)
        .header("X-Voice-Model", result.model)
        .header("X-Voice-Voice", result.voice)
        .header("X-Voice-Format", result.format)
        .header("X-Latency-Ms", String(result.latencyMs))
        .header(
          "Access-Control-Expose-Headers",
          "X-Audit-Id, X-Voice-Model, X-Voice-Voice, X-Voice-Format, X-Latency-Ms",
        )
        .send(result.audio);
    },
  );
}

function contentTypeFor(format: string): string {
  switch (format) {
    case "wav":
      return "audio/wav";
    case "opus":
      return "audio/ogg; codecs=opus";
    case "aac":
      return "audio/aac";
    case "flac":
      return "audio/flac";
    case "pcm":
      return "audio/L16";
    case "mp3":
    default:
      return "audio/mpeg";
  }
}
