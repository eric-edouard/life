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
          durationSeconds: z
            .int()
            .nonnegative()
            .optional()
            .describe(
              "Whole seconds from the passage's first turn to its last"
            ),
          jobId: z
            .uuid()
            .describe(
              "Its first recording: a marked wake's when the recordings joining it within Life's join gap are shown with it"
            ),
          startAt: Instant,
          turns: z.array(
            z.object({
              speaker: z.object({
                isMedia: z
                  .boolean()
                  .optional()
                  .describe(
                    "True when the voice is marked as TV, radio, video or an announcement; never true for a named or guessed person"
                  ),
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
              turnIndex: z
                .int()
                .describe(
                  "Unique in its passage, rising in the order spoken; a joined recording's follow the ones before it"
                ),
            })
          ),
          voices: z
            .enum(listeningStates)
            .describe(
              "How far the voices got: a passage's are listened to together; a joined passage's are as far as its least listened recording's"
            ),
        })
      )
      .describe(
        "Whole passages, newest first, their turns in the order spoken: about 40 turns, none over a day old. Hidden words are left out. A wake the phone marked and the recordings of the same source that follow it within Life's join gap (15 s) are one passage, as Life hears one ask"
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
  queue,
}: Pick<Services, "db" | "excerpts" | "queue">) {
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
          }),
        },
        200
      );
    }
  );
}
