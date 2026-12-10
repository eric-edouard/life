import { createRoute, z } from "@hono/zod-openapi";
import { Hex64 } from "../config";
import { oggOpusSeconds } from "../cut/audio";
import type { Services } from "../services";
import { voiceNoteHearing } from "../transcribe/voice-notes";
import { ApiError, json, router, sizeLimit, TimedWords } from "./common";

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_SECONDS = 600;
const LATER = { "Retry-After": "300" };

export function voiceNoteRoutes({
  config,
  db,
  worker,
}: Pick<Services, "config" | "db" | "worker">) {
  const hear = voiceNoteHearing({ config, db, worker });
  return router().openapi(
    createRoute({
      description:
        "A chat voice note's words (Ogg Opus, at most 10 minutes), heard like a recording's block: " +
        "the speech service, and Scribe for the turns it routes as Thai by where the owner was at " +
        "`at`; with no speech service set (Windows, or speaker recognition off) all of it goes to " +
        "Scribe. `key` is the sha256 of the note's original file: a note sent to Scribe is sent once, " +
        "and asked again its words come back (one heard before word times were kept is heard again, once). " +
        "`words`: each word's times, what the phone lights as it plays. Nothing of the audio is kept. 503 when the speech service " +
        "is busy or down or transcription is off, or the note needs Scribe while its credits are out or Scribe " +
        "takes nothing now: send it again later.",
      method: "post",
      middleware: [sizeLimit(MAX_BYTES)] as const,
      path: "/voice-notes/transcript",
      request: {
        body: {
          content: {
            "audio/ogg": {
              schema: z.string().openapi({ format: "binary", type: "string" }),
            },
          },
          required: true,
        },
        query: z.object({ at: z.iso.datetime({ offset: true }), key: Hex64 }),
      },
      responses: {
        200: json(
          z
            .object({
              durationMs: z.number().nonnegative(),
              text: z.string(),
              words: TimedWords,
            })
            .openapi("VoiceNoteWords"),
          "Its words; empty when nothing was heard"
        ),
        400: json(ApiError, "Not Ogg Opus, or longer than 10 minutes"),
        413: json(ApiError, "Over 16 MB"),
        503: json(ApiError, "Not now: send it again later"),
      },
    }),
    async (c) => {
      const { at, key } = c.req.valid("query");
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      const seconds = oggOpusSeconds(bytes);
      if (seconds === null || seconds > MAX_SECONDS) {
        return c.json(
          {
            error: "invalid_audio" as const,
            message: "audio must be Ogg Opus of at most 10 minutes",
          },
          400
        );
      }
      const said = await hear(bytes, {
        at,
        key,
        seconds,
        signal: c.req.raw.signal,
      });
      if ("text" in said) {
        return c.json(
          {
            durationMs: Math.round(seconds * 1000),
            text: said.text,
            words: said.words,
          },
          200
        );
      }
      return said.invalid
        ? c.json(
            { error: "invalid_audio" as const, message: said.message },
            400
          )
        : c.json(
            { error: "identity_busy" as const, message: said.message },
            503,
            LATER
          );
    }
  );
}
