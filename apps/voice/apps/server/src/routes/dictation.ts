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
import { randomUUID } from "node:crypto";
import { clock } from "@life/server/src/core/clock";
import { oggOpusSeconds } from "../audio";
import { record } from "../events";
import { hearFirst, hearRouted, textFrom } from "../hear-routed";
import type { Services } from "../services";
import { fieldDictation, type Said } from "../transcribe/field-dictation";
import {
  ApiError,
  invalidShortOgg,
  json,
  router,
  ShortOggBody,
  shortOggLimit,
  shortOggRefusals,
  shortOggSecondsOf,
} from "./common";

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
      middleware: [shortOggLimit] as const,
      path: "/dictation/transcript",
      request: {
        body: ShortOggBody,
      },
      responses: {
        200: json(
          z.object({ text: z.string() }).openapi("DictationWords"),
          "Its words; empty when nothing was heard"
        ),
        ...shortOggRefusals,
        502: json(ApiError, "Some of its words are missing: say it again"),
        503: json(ApiError, "Not now, nothing billed: say it again"),
      },
    }),
    async (c) => {
      const since = performance.now();
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      const seconds = shortOggSecondsOf(bytes);
      const said: Said =
        seconds === null
          ? invalidShortOgg
          : await hearOnce(bytes, seconds, since);
      if ("text" in said) {
        return c.json({ text: said.text }, 200, NOT_KEPT);
      }
      return c.json(said, STATUS[said.error], NOT_KEPT);
    }
  );
}
