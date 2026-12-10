// The owner's switches for paid processing (switches.ts), set through Life's settings gate, and
// the words he wants spelled right (vocabulary.ts).
import { createRoute, z } from "@hono/zod-openapi";
import {
  dictationHearings,
  macEngines,
  transcriberChoices,
} from "@voice/db/schema";
import type { Services } from "../services";
import { setSwitches, switches } from "../switches";
import {
  Keyterm,
  setVocabulary,
  vocabularyTerms,
} from "../transcribe/vocabulary";
import { json, router } from "./common";

export const SwitchesView = z
  .object({
    ai: z
      .boolean()
      .describe(
        "Summaries and titles on the Mac, off by default. Off: they wait"
      ),
    dictationHeard: z
      .enum(dictationHearings)
      .describe(
        "Where a field's dictation on the phone is heard: `mac` (the default), on the Mac after each " +
          "pause; `instant`, the phone streams it to ElevenLabs' realtime Scribe as he speaks, with a " +
          "single-use token the Mac mints only then"
      ),
    engine: z
      .enum(macEngines)
      .describe(
        "Which subscription runs AI on the Mac: Claude Max or ChatGPT Codex"
      ),
    openAppAfterMinutes: z
      .number()
      .int()
      .min(0)
      .max(1440)
      .describe(
        "Minutes the Pendant's audio may wait on the phone, while it records, before a notification " +
          "asks the owner to open the app. 0: never"
      ),
    transcriber: z
      .enum(transcriberChoices)
      .describe(
        "The language mode: ElevenLabs Scribe whole, the speech service with Scribe for the Thai " +
          "turns, or the speech service alone (`local`: nothing goes to Scribe; docs/processing.md). " +
          "With no speech service set up (IDENTITY_URL: Windows, or speaker recognition off) every " +
          "hearing goes to Scribe whatever this says, and only `transcription` stops it"
      ),
    transcription: z
      .boolean()
      .describe(
        "Audio to ElevenLabs and voices to speaker recognition. Off: uploads wait unsent"
      ),
  })
  .openapi("Switches");

const Vocabulary = z
  .object({
    terms: z
      .array(Keyterm)
      .max(100)
      .describe(
        "The owner's words, sent as keyterms before people's names and aliases"
      ),
  })
  .openapi("Vocabulary");

export function switchRoutes({
  db,
  nudge,
  rolling,
  worker,
}: Pick<Services, "db" | "nudge" | "rolling" | "worker">) {
  return router()
    .openapi(
      createRoute({
        method: "get",
        path: "/switches",
        responses: { 200: json(SwitchesView, "The switches now") },
      }),
      (c) => c.json(switches(), 200)
    )
    .openapi(
      createRoute({
        description:
          "Turns transcription or AI on or off, picks who transcribes and where dictation is heard, or sets when the app asks to be opened. Turned back on, what waited goes on: the phone " +
          "is nudged to send its waiting audio, summaries due run on the Mac.",
        method: "put",
        path: "/switches",
        request: {
          body: {
            content: {
              "application/json": { schema: SwitchesView.partial() },
            },
            required: true,
          },
        },
        responses: { 200: json(SwitchesView, "The switches now") },
      }),
      (c) => {
        const { before, after } = setSwitches(db, c.req.valid("json"));
        if (after.transcriber !== before.transcriber) {
          worker.poke();
        }
        if (after.transcription && !before.transcription) {
          nudge("resumed", { switch: "transcription" });
          worker.poke();
        }
        if (after.ai && (!before.ai || after.engine !== before.engine)) {
          rolling.drain();
        }
        return c.json(after, 200);
      }
    )
    .openapi(
      createRoute({
        method: "get",
        path: "/vocabulary",
        responses: { 200: json(Vocabulary, "The owner's words now") },
      }),
      (c) => c.json({ terms: vocabularyTerms(db) }, 200)
    )
    .openapi(
      createRoute({
        description:
          "Replaces the owner's words with this list (idempotent); the feed carries them " +
          "(`vocabulary`). Blocks uploaded from then on are transcribed with them; nothing is " +
          "transcribed again.",
        method: "put",
        path: "/vocabulary",
        request: {
          body: {
            content: { "application/json": { schema: Vocabulary } },
            required: true,
          },
        },
        responses: { 200: json(Vocabulary, "The owner's words now") },
      }),
      (c) =>
        c.json({ terms: setVocabulary(db, c.req.valid("json").terms) }, 200)
    );
}
