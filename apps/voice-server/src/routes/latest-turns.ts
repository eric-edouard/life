// What was heard last, for the phone's Pendant page (reads/latest-turns.ts). The device's token only: it carries words.
import { createRoute, z } from "@hono/zod-openapi";

import {
  latestPassages,
  listeningStates,
  voiceStates,
  wordless,
  wordlessBlockers,
} from "../reads/index";
import type { Services } from "../services";
import { Instant } from "../shared/index";
import { switches } from "../store/index";
import { json, router } from "./common";

const LatestTurns = z
  .object({
    passages: z
      .array(
        z.object({
          jobId: z.uuid(),
          startAt: Instant,
          turns: z.array(
            z.object({
              speaker: z.object({
                isOwner: z.boolean(),
                match: z
                  .number()
                  .nullable()
                  .describe(
                    "Likeness to that person's voice, 0 to 1, when sound decided; never a probability"
                  ),
                name: z.string().nullable(),
                state: z
                  .enum(voiceStates)
                  .describe(
                    "named: the owner said. recognized: matched by sound. guess: sounds most like `name`, not enough to name. pending: not listened to yet. too_short: too little speech to tell. unmatched: no name for it"
                  ),
                voice: z
                  .string()
                  .describe("The same for every turn of one voice"),
              }),
              text: z.string(),
              turnIndex: z.int(),
            })
          ),
          voices: z
            .enum(listeningStates)
            .describe(
              "How far the voices got: a passage's are listened to together"
            ),
        })
      )
      .describe(
        "Whole passages, newest first, their turns in the order spoken: about 40 turns, none over a day old. Hidden words are left out"
      ),
    wordless: z
      .object({
        blockedBy: z.enum(wordlessBlockers).nullable(),
        gatheringSeconds: z.number(),
        gaveUpSeconds: z
          .number()
          .describe("Of the last day, speech whose words will never come"),
        queuedSeconds: z.number(),
        waitingSince: Instant.nullable().describe(
          "When the oldest of it arrived"
        ),
        writingSeconds: z.number(),
      })
      .describe("Speech held without words yet"),
  })
  .openapi("LatestTurns");

export function latestTurnRoutes({
  db,
  excerpts,
  mac,
  queue,
}: Pick<Services, "db" | "excerpts" | "mac" | "queue">) {
  return router().openapi(
    createRoute({
      description:
        "What was heard last and how far it got, for the phone's Pendant page, read again every few seconds while " +
        "it is on screen. A passing view of a bounded window: the feed (`GET /changes`) is the record.",
      method: "get",
      path: "/turns/latest",
      responses: { 200: json(LatestTurns, "The newest passages") },
    }),
    (c) => {
      c.header("Cache-Control", "no-store");
      return c.json(
        {
          passages: latestPassages(db, excerpts, queue.likeness),
          wordless: wordless(db, {
            isTranscribing: () => switches().transcription,
            macStuckSince: mac.stuckSince,
          }),
        },
        200
      );
    }
  );
}
