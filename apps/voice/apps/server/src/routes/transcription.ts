// Transcription: a job's transcript (readers read it), the ElevenLabs webhook. Audio comes
// in as speech fragments (routes/speech.ts).
import { createRoute, z } from "@hono/zod-openapi";
import type { Services } from "../services";
import { Instant } from "../shared/wire";
import { verifySignature } from "../transcribe/elevenlabs";
import {
  captureWordsOfJob,
  readStoredTranscript,
} from "../transcribe/transcript";
import { IdParam, json, notFound, router, TimedWords } from "./common";

export const MAX_PREPARED_SECONDS = 60 * 60; // the client sends ≤ ~30 min; leave headroom
const Transcript = z
  .object({
    jobId: z.uuid(),
    languageCode: z.string(),
    languageProbability: z.number(),
    parserVersion: z.int(),
    turns: z.array(
      z.object({
        captureTiming: z
          .object({ at: Instant, text: z.string(), words: TimedWords })
          .nullable()
          .optional()
          .describe(
            "With captureTiming=true: full visible words in capture time, or null when the turn wasn't placed. Empty text is hidden."
          ),
        end: z.number(),
        speakerId: z.string().nullable(),
        start: z.number(),
        text: z.string(),
      })
    ),
    words: z.array(
      z.object({
        end: z.number(),
        logprob: z.number().nullable(),
        spacing: z.string(),
        speakerId: z.string().nullable(),
        start: z.number(),
        text: z.string(),
      })
    ),
  })
  .openapi("Transcript");

export function transcriptionRoutes({
  config,
  db,
  worker,
}: Pick<Services, "config" | "db" | "worker">) {
  return router()
    .openapi(
      createRoute({
        description:
          "A job's parsed transcript; a turn's index in `turns` is its `turnIndex`.",
        method: "get",
        path: "/transcription-jobs/{id}/transcript",
        request: {
          params: IdParam,
          query: z.object({ captureTiming: z.literal("true").optional() }),
        },
        responses: {
          200: json(Transcript, "Parsed transcript"),
          404: notFound,
        },
      }),
      (c) => {
        const row = readStoredTranscript(db, c.req.valid("param").id);
        if (!row) {
          return c.json(
            { error: "not_found" as const, message: "no transcript yet" },
            404
          );
        }
        const parsed = {
          jobId: row.jobId,
          parserVersion: row.parserVersion,
          ...row.parsed,
        };
        if (!c.req.valid("query").captureTiming) {
          return c.json(parsed, 200);
        }
        const timing = captureWordsOfJob(db, row.jobId);
        return c.json(
          {
            ...parsed,
            turns: parsed.turns.map((turn, index) => ({
              ...turn,
              captureTiming: timing?.get(index) ?? null,
            })),
          },
          200
        );
      }
    )
    .openapi(
      createRoute({
        description:
          "ElevenLabs transcription webhook. Verified with ElevenLabs-Signature over the raw body.",
        method: "post",
        path: "/webhooks/elevenlabs",
        responses: {
          200: json(z.object({ result: z.string() }), "Accepted or ignored"),
          401: json(z.object({ result: z.string() }), "Bad signature"),
        },
        security: [],
      }),
      async (c) => {
        const raw = await c.req.text();
        const signature = c.req.header("ElevenLabs-Signature");
        const secret = config.ELEVENLABS_WEBHOOK_SECRET;
        if (!(secret && verifySignature(signature, raw, secret))) {
          return c.json({ result: "bad_signature" }, 401);
        }
        const { result } = worker.webhook(raw);
        return c.json({ result }, 200);
      }
    );
}
