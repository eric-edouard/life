// The owner's switches for paid processing (switches.ts), set through Life's settings gate, and
// the words he wants spelled right (vocabulary.ts).
import { createRoute, z } from "@hono/zod-openapi";
import {
  heyLifeCheckChoices,
  heyLifeTranscriberChoices,
  macEngines,
  transcriberChoices,
} from "@voice/db/schema";

import type { Services } from "../services";
import {
  Keyterm,
  setSwitches,
  setVocabulary,
  switches,
  vocabularyTerms,
} from "../store/index";
import { json, router } from "./common";

export const SwitchesView = z
  .object({
    ai: z
      .boolean()
      .describe(
        "Summaries and titles on the Mac, off by default. Off: they wait"
      ),
    engine: z
      .enum(macEngines)
      .describe(
        "Which subscription runs AI on the Mac: Claude Max or ChatGPT Codex"
      ),
    heyLife: z
      .boolean()
      .describe(
        "Hey Life on the phone, off by default. On, the phone may post a wake mark " +
          "(`POST /sources/{sourceId}/wakes`) so a spoken ask is cut and heard sooner. Off, marks are refused"
      ),
    heyLifeCheck: z
      .enum(heyLifeCheckChoices)
      .describe(
        "Whose voice counts on a live Hey Life send: `wake` (the default; goes once the voice that said " +
          '"Hey Life" is confirmed his, cutting anyone clearly not him and marking any unconfirmed words so ' +
          "messages wait for his Send) or `everything` (every word must be in a clean turn confirmed as his)"
      ),
    heyLifeTranscriber: z
      .enum(heyLifeTranscriberChoices)
      .describe(
        "How a marked job's wake clip (the greeting's start to the block's end) is transcribed: `local` " +
          "(the default; nothing leaves the computer) or `mai` (that clip alone to MAI through OpenRouter on " +
          "Azure, only with the host's grant and API key; refused or failed, its local words stay)"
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
        "The explicit language mode: `local` (speech service alone; nothing leaves the computer), " +
          "`hybrid` (speech service for six local languages, MAI through OpenRouter on Azure for " +
          "identified nonlocal turns of at least one second), or `mai` (whole recording to MAI on " +
          "explicit cloud-only choice). A missing speech service or API key never upgrades to cloud"
      ),
    transcription: z
      .boolean()
      .describe(
        "Speech transcription (local and optional MAI cloud) and voices to speaker recognition. Off: uploads wait unsent"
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
          void nudge("resumed", { switch: "transcription" });
          worker.poke();
        }
        if (after.ai && (!before.ai || after.engine !== before.engine)) {
          void rolling.drain();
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
