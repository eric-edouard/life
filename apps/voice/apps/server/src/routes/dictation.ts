// A field's dictation on the phone: the owner's words, heard while he waits at the field, ahead of
// every other request. The speech service hears it where one is set (its interactive place), Scribe
// only the turns it routes as Thai; with no speech service set, all of it goes to Scribe. The voice server
// keeps no audio and no words, only operational events (its length, route, billable seconds, turns
// left unheard, Scribe's outcome); Scribe keeps what it is sent under its ordinary policy (zero
// retention is enterprise-only). Its words are whole or not given: a lost or partial answer is said
// again (the phone shows "Not written. Please say it again."), never asked of Scribe twice. An
// answer the phone stopped waiting for (a stalled Mac) is kept in memory ten minutes by the
// recording's hash: his Try again sends the same bytes and gets it, never a second hearing.
import { createRoute, z } from "@hono/zod-openapi";
import { oggOpusSeconds } from "../cut/audio";
import type { Services } from "../services";
import { fieldDictation, type Said } from "../transcribe/field-dictation";
import { ApiError, json, router, sizeLimit } from "./common";

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_SECONDS = 600;
const NOT_KEPT = { "Cache-Control": "no-store" };
const STATUS = {
  identity_busy: 503,
  invalid_audio: 400,
  transcription_failed: 502,
} as const;

export function dictationRoutes({
  config,
  db,
  worker,
}: Pick<Services, "config" | "db" | "worker">) {
  const hearOnce = fieldDictation({ config, db, worker });

  return router().openapi(
    createRoute({
      description:
        "A field's dictation from the phone (Ogg Opus, at most 10 minutes): its words, heard ahead of " +
        "all other work. Where a speech service is set it hears the dictation, and Scribe the turns it " +
        "routes as Thai by where the owner is now; with no speech service set (Windows, or speaker " +
        "recognition off) all of it goes to Scribe. The voice server keeps no audio and no words, only " +
        "operational events (its length, route, billable seconds, turns left unheard and Scribe's " +
        "outcome). ElevenLabs keeps what Scribe is sent (all of it, or the Thai turns, with vocabulary " +
        "hints that can name people) under its ordinary retention; zero retention is enterprise-only. " +
        "The words are whole or not given. 503 when the speech service is busy, or transcription is " +
        "off, or the words need Scribe while its credits are out or no slot frees: nothing was billed. " +
        "502 when Scribe failed or left any routed turn without words: the owner says it again. " +
        "The device token only.",
      method: "post",
      middleware: [sizeLimit(MAX_BYTES)] as const,
      path: "/dictation/transcript",
      request: {
        body: {
          content: {
            "audio/ogg": {
              schema: z.string().openapi({ format: "binary", type: "string" }),
            },
          },
          required: true,
        },
      },
      responses: {
        200: json(
          z.object({ text: z.string() }).openapi("DictationWords"),
          "Its words; empty when nothing was heard"
        ),
        400: json(ApiError, "Not Ogg Opus, or longer than 10 minutes"),
        413: json(ApiError, "Over 16 MB"),
        502: json(ApiError, "Some of its words are missing: say it again"),
        503: json(ApiError, "Not now, nothing billed: say it again"),
      },
    }),
    async (c) => {
      const since = performance.now();
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      const seconds = oggOpusSeconds(bytes);
      const said: Said =
        seconds === null || seconds > MAX_SECONDS
          ? {
              error: "invalid_audio",
              message: "audio must be Ogg Opus of at most 10 minutes",
            }
          : await hearOnce(bytes, seconds, since);
      if ("text" in said) {
        return c.json({ text: said.text }, 200, NOT_KEPT);
      }
      return c.json(said, STATUS[said.error], NOT_KEPT);
    }
  );
}
