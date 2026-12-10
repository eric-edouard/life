// A field's dictation on the phone: the owner's words, heard while he waits at the field, ahead of
// every other request. The speech service hears it where one is set (its interactive place), Scribe
// only the turns it routes as Thai; with no speech service set, all of it goes to Scribe. The voice server
// keeps no audio and no words, only operational events (its length, route, billable seconds, turns
// left unheard, Scribe's outcome); Scribe keeps what it is sent under its ordinary policy (zero
// retention is enterprise-only). Its words are whole or not given: a lost or partial answer is said
// again (the phone shows "Not written. Please say it again."), never asked of Scribe twice. An
// answer the phone stopped waiting for (a stalled Mac) is kept in memory ten minutes by the
// recording's hash: his Try again sends the same bytes and gets it, never a second hearing.
import { createHash, randomUUID } from "node:crypto";
import { createRoute, z } from "@hono/zod-openapi";
import { clock } from "@life/server/src/core/clock";
import { oggOpusSeconds } from "../cut/audio";
import { record } from "../events";
import type { Services } from "../services";
import { hearFirst, hearRouted, textFrom } from "../transcribe/hear-routed";
import { blockKeyterms } from "../transcribe/vocabulary";
import { ApiError, json, router, sizeLimit } from "./common";

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_SECONDS = 600;
// The owner waits at the field: a Scribe slot frees when any send ends, and dictation goes first.
const SLOT_WAIT_MS = 60_000;
const NOT_KEPT = { "Cache-Control": "no-store" };
// How long a hearing answers the same recording again: past the phone's own wait, in memory only.
const ANSWER_KEPT_MS = 10 * 60_000;
const STATUS = {
  identity_busy: 503,
  invalid_audio: 400,
  transcription_failed: 502,
} as const;

type Said =
  | { text: string }
  | {
      error: "identity_busy" | "invalid_audio" | "transcription_failed";
      message: string;
    };

export function dictationRoutes({
  config,
  db,
  worker,
}: Pick<Services, "config" | "db" | "worker">) {
  const hearings = new Map<string, Promise<Said>>();
  // One hearing per recording: run to its end even when the phone hung up, so a repeat of the same
  // bytes joins it or gets its answer; one that billed nothing (busy) or threw is forgotten at once.
  function hearOnce(bytes: Uint8Array, seconds: number, since: number) {
    const key = createHash("sha256").update(bytes).digest("hex");
    const kept = hearings.get(key);
    if (kept) {
      return kept;
    }
    const hearing = hear(bytes, {
      seconds,
      signal: new AbortController().signal,
      since,
    });
    hearings.set(key, hearing);
    const forget = () => hearings.delete(key);
    hearing.then(
      (said) =>
        "error" in said && said.error === "identity_busy"
          ? forget()
          : setTimeout(forget, ANSWER_KEPT_MS).unref(),
      forget
    );
    return hearing;
  }

  async function hear(
    bytes: Uint8Array,
    {
      seconds,
      signal,
      since,
    }: { seconds: number; signal: AbortSignal; since: number }
  ): Promise<Said> {
    const sentAt = performance.now();
    const said = await hearFirst({ config, db }, bytes, seconds, {
      at: clock(),
      priority: "interactive",
      signal,
    });
    if ("error" in said) {
      return said.error === "invalid_audio"
        ? { error: "invalid_audio", message: said.message }
        : {
            error: "identity_busy",
            message: "the speech service is busy or off",
          };
    }
    // Where the wait went: `totalMs` the request's arrival (its body read included), `speechMs` the
    // speech service's part, so a slow dictation shows its stage (the Mac's load or the phone's upload).
    const timings = {
      speechMs: Math.round(performance.now() - sentAt),
      totalMs: Math.round(performance.now() - since),
    };
    if (said.routed.length === 0) {
      record(db, "dictation.heard", { route: "local", seconds, ...timings });
      return { text: said.text };
    }
    const heard = await hearRouted(
      { config, db },
      bytes,
      said.heard,
      said.routed,
      {
        keyterms: blockKeyterms(db),
        ref: { dictation: "field" },
        send: (post) =>
          worker.paidSend(
            `dictation:${randomUUID()}`,
            { priority: "interactive", signal, waitMs: SLOT_WAIT_MS },
            () => null,
            post
          ),
        settle: (outcome) => {
          if (outcome.kind === "heard") {
            record(db, "dictation.heard", {
              billableSeconds: outcome.billableSeconds,
              route: said.route,
              seconds,
              unheard: outcome.unheard,
            });
          }
        },
      }
    );
    if (heard.kind !== "heard") {
      return { error: "identity_busy", message: heard.error };
    }
    // A failed Scribe send, or a routed turn left without its words (answered nothing for it, or its
    // audio could not be cut), is never filled in later: the owner says it again.
    return heard.error !== null || heard.unheard > 0
      ? {
          error: "transcription_failed",
          message: "some of its words are missing",
        }
      : { text: textFrom(heard.transcript) };
  }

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
