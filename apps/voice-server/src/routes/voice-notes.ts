import { createRoute, z } from "@hono/zod-openapi";

import type { Services } from "../services";
import { Hex64, OffsetInstant } from "../shared/index";
import { voiceNoteHearing } from "../transcribe/index";
import {
  ApiError,
  invalidShortOgg,
  json,
  router,
  ShortOggBody,
  shortOggLimit,
  shortOggRefusals,
  shortOggSecondsOf,
  TimedWords,
} from "./common";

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
        "the local speech service, and MAI through OpenRouter on Azure for identified nonlocal turns " +
        "of at least one second in `hybrid` mode; whole recording to MAI only when explicitly set to " +
        "`mai`. `key` is the sha256 of the note's original file: a note sent to MAI is sent once, " +
        "and asked again its stored words come back (older untimed rows keep their text and prior " +
        "billing without rebilling). `words`: each word's times, what the phone lights as it plays. " +
        "Nothing of the audio is kept. 503 when the speech service is busy or unavailable, " +
        "transcription is off, or MAI takes nothing now: send it again later.",
      method: "post",
      middleware: [shortOggLimit] as const,
      path: "/voice-notes/transcript",
      request: {
        body: ShortOggBody,
        query: z.object({ at: OffsetInstant, key: Hex64 }),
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
        ...shortOggRefusals,
        503: json(ApiError, "Not now: send it again later"),
      },
    }),
    async (c) => {
      const { at, key } = c.req.valid("query");
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      const seconds = shortOggSecondsOf(bytes);
      if (seconds === null) {
        return c.json(invalidShortOgg, 400);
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
