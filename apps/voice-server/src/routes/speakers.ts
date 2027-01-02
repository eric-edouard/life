// Speakers: a job's audio, the owner's answers, and the people they name. Voice samples are cut on
// the server (excerpts.ts).

import { createRoute, z } from "@hono/zod-openapi";
import { DAY } from "@life/server/src/core/clock";
import { speakerStatuses, suggestionKinds } from "@voice/db/schema";
import { HTTPException } from "hono/http-exception";

import {
  answerTranscriptSpeaker,
  answerVoices,
  cardsForJobs,
  readClip,
  readSpeakerVoices,
  VOICE_SCOPES,
} from "../naming/index";
import type { Services } from "../services";
import { Instant, OffsetInstant } from "../shared/index";
import { merge, personRow, RECOGNITION, renamePerson } from "../speakers/index";
import { byteRange, isInHolding, readJobObjectKey } from "../store/index";
import {
  ApiError,
  IdParam,
  json,
  notFound,
  router,
  TimedWords,
} from "./common";

// Keep the optional recording list within one local GET. An absent filter reads the entire queue.
const MAX_NAMING_JOBS = 128;
const NamingJobs = z
  .string()
  .refine(
    (value) =>
      z.array(z.uuid()).max(MAX_NAMING_JOBS).safeParse(value.split(",")).success
  )
  .optional();

const JobParam = z.object({ jobId: z.uuid() });

// Who a speaker (turnIndex null) or one turn is. A turn without its own row is its speaker's.
const SpeakerAssignment = z
  .object({
    jobId: z.uuid(),
    personId: z.uuid().nullable(),
    personName: z.string().nullable(),
    speakerLabel: z.string(),
    status: z.enum(speakerStatuses),
    turnIndex: z.int().nullable(),
  })
  .openapi("SpeakerAssignment");

export const Person = z
  .object({
    // Other names the owner uses for them ("Mamie", "Jojo"), for the AI and the assistant.
    aliases: z.array(z.string()),
    id: z.uuid(),
    // The owner himself.
    isOwner: z.boolean(),
    name: z.string(),
  })
  .openapi("Person");

const SpeakerTarget = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("person"), personId: z.uuid() }),
    z.object({
      // The new person's id, chosen by the phone: a replay finds the person made the first time.
      id: z.uuid(),
      kind: z.literal("new"),
      name: z.string().trim().min(1).max(200),
    }),
    z.object({ kind: z.literal("unknown") }),
    // A video, TV or radio: hidden from summaries and search, never a voice profile.
    z.object({ kind: z.literal("media") }),
    // Several people: who, and whether someone he does not know is among them.
    z.object({
      kind: z.literal("several"),
      people: z.array(z.uuid()).max(20),
      unknown: z.boolean(),
    }),
  ])
  .openapi("SpeakerTarget");

const Voice = z.object({
  conversationId: z.uuid(),
  jobId: z.uuid(),
  speakerLabel: z.string(),
});

// Immediately preceding visible turn in the same conversation (IDs only; clients resolve display labels).
// Omitted when none, marked media/TV, hidden in a quiet range, spoken by the same voice/person, or >45 s before the clip.
const ClipBefore = z
  .object({
    at: z.iso.datetime(),
    jobId: z.uuid(),
    personId: z.uuid().nullable(),
    text: z.string(),
    turnIndex: z.int(),
  })
  .openapi("ClipBefore");

// One clip a card plays (naming-clips.ts `clipOf`).
const Clip = z
  .object({
    at: Instant.nullable(),
    // Seconds of the job's audio store audio (`GET /transcripts/{jobId}/audio`); null for a job
    // from before the audio store, which the phone plays from `at` to `until` in its recording.
    audio: z
      .object({ end: z.number(), jobId: z.uuid(), start: z.number() })
      .nullable(),
    before: ClipBefore.nullable().optional(),
    conversationId: z.uuid(),
    // The turn, for "several people" to name it in place, and who it reads as now.
    jobId: z.uuid(),
    personId: z.uuid().nullable(),
    speakerLabel: z.string().nullable(),
    // The words said before it is cut.
    text: z.string(),
    turnIndex: z.int(),
    until: Instant.nullable(),
    words: TimedWords,
  })
  .openapi("Clip");

const QueueItem = z
  .object({
    // Its clean turns of its voice, best first (naming-queue.ts `cardClips`). Cards with one to play
    // come first.
    clips: z.array(Clip),
    conversations: z.int(),
    // Turns where the summaries heard its name.
    evidence: z.array(
      z.object({
        at: Instant.nullable(),
        conversationId: z.uuid(),
        text: z.string(),
      })
    ),
    exchanges: z.int(),
    // Its voice group (the unnamed group recognition keeps), or its one voice's `jobId/label`.
    id: z.string(),
    // Whether its sound alone names `personId`: the nearest person, at 0.65 likeness and 0.1 ahead of the next
    // (sounds-like.ts `isLikelyOf`). One signal; Life decides what to make of it.
    isLikely: z.boolean(),
    kind: z.enum(suggestionKinds),
    // Everyone, the most like its voice first; empty when it is too short to judge.
    likely: z.array(z.uuid()),
    // The name the summaries heard; null when none, or when it is already the known person's
    // name or alias.
    name: z.string().nullable(),
    // Who it sounds like, for a known person.
    personId: z.uuid().nullable(),
    seconds: z.number(),
    voices: z.array(Voice),
    words: z.int(),
  })
  .openapi("QueueItem");

const noPerson = { error: "not_found" as const, message: "no such person" };

export function speakerRoutes({
  audio,
  db,
  queue,
  speakerUpkeep,
}: Pick<Services, "audio" | "db" | "queue" | "speakerUpkeep">) {
  return router()
    .openapi(
      createRoute({
        description:
          "The naming queue, split cards and likeness rankings, with group centroids and currently named turn samples (owner evidence solid, recognition matches hollow), capped at 400 per person and model by deterministic stride across recording time (sample creation time for older rows), projected into three PCA dimensions per embedding model, fit on centroids only. Read-only; a read-only worker rebuilds after changes. Serves the last built map while refreshing, or 202 initially. Likeness is not a calibrated probability.",
        method: "get",
        path: "/speakers/map",
        responses: {
          200: json(
            z
              .object({
                building: z.boolean().optional(),
                candidateThreshold: z.number(),
                cards: z.array(
                  z
                    .intersection(
                      QueueItem,
                      z.object({ scope: z.enum(VOICE_SCOPES) })
                    )
                    .openapi("VoiceMapCard")
                ),
                models: z.array(
                  z.object({
                    model: z.string(),
                    points: z.array(
                      z.object({
                        basis: z.enum(["owner", "recognized"]).nullable(),
                        id: z.string(),
                        kind: z.enum(["centroid", "sample", "unnamed"]),
                        personId: z.uuid().nullable(),
                        position: z.tuple([z.number(), z.number(), z.number()]),
                        ranking: z.array(
                          z.object({
                            margin: z.number(),
                            personId: z.uuid(),
                            score: z.number(),
                          })
                        ),
                        words: z.int(),
                      })
                    ),
                  })
                ),
                people: z.array(Person),
              })
              .openapi("VoiceMap"),
            "Voices and people"
          ),
          202: json(
            z.object({ building: z.literal(true) }),
            "First map is building; retry shortly"
          ),
        },
      }),
      (c) => {
        const map = queue.map();
        return map
          ? c.json(map, 200)
          : c.json({ building: true as const }, 202);
      }
    )
    .openapi(
      createRoute({
        description:
          "Read-only. Every speaker label of the jobs with a turn starting in `from`..`to` (at most 24 hours): " +
          "`basis` says whether the owner answered it (`owner`), the voice server named it by sound (`recognized`) or " +
          'nobody did (null); `status` and `personId` are as stored (`not_relevant` is his answer "not relevant"; ' +
          "null status: no row); `mixed` when the label holds several voices; `likeness` the top two people at " +
          `least ${RECOGNITION.likenessThreshold} like its voice, judged without the exemplars of the span's own conversations. Empty without a voice vector.`,
        method: "get",
        path: "/speakers/voices",
        request: {
          query: z.object({ from: OffsetInstant, to: OffsetInstant }).refine(
            (q) => {
              const span = Date.parse(q.to) - Date.parse(q.from);
              return span >= 0 && span <= DAY;
            },
            { message: "from at most 24 hours before to, never after" }
          ),
        },
        responses: {
          200: json(
            z
              .array(
                z.object({
                  basis: z.enum(["owner", "recognized"]).nullable(),
                  jobId: z.uuid(),
                  likeness: z.array(
                    z.object({ personId: z.uuid(), score: z.number() })
                  ),
                  mixed: z.boolean(),
                  personId: z.uuid().nullable(),
                  speakerLabel: z.string(),
                  status: z.enum(speakerStatuses).nullable(),
                })
              )
              .openapi("SpeakerVoices"),
            "Speaker labels in the span"
          ),
        },
      }),
      (c) => {
        const { from, to } = c.req.valid("query");
        return c.json(readSpeakerVoices(db, new Date(from), new Date(to)), 200);
      }
    )
    .openapi(
      createRoute({
        description:
          "The clip of one turn of a recording, cut as a naming card's clips are (`audio`, `words`), " +
          "so a client can play a sentence it quotes. 404 when no live conversation holds that turn.",
        method: "get",
        path: "/turns/clip",
        request: {
          query: z.object({
            jobId: z.uuid(),
            turnIndex: z.coerce.number().int().min(0),
          }),
        },
        responses: {
          200: json(Clip, "The turn's clip"),
          404: notFound,
        },
      }),
      (c) => {
        const found = readClip(db)(c.req.valid("query"));
        return found
          ? c.json(found.clip, 200)
          : c.json(
              { error: "not_found" as const, message: "no such turn" },
              404
            );
      }
    )
    .openapi(
      createRoute({
        description:
          "The Ogg Opus audio of a job, as kept in the audio store: the file a queue clip's `audio` " +
          "points into (seconds from its start). Honors one `Range: bytes=` header. 404 for a job " +
          "from before the audio store.",
        method: "get",
        path: "/transcripts/{jobId}/audio",
        request: { params: JobParam },
        responses: {
          200: {
            content: {
              "audio/ogg": {
                schema: z.any().openapi({ format: "binary", type: "string" }),
              },
            },
            description: "The audio, or the range asked for (206)",
          },
          403: {
            description:
              "Map token: this audio is outside the current cached map",
          },
          404: notFound,
          502: json(ApiError, "The audio store is unreachable"),
        },
      }),
      async (c) => {
        const { jobId } = c.req.valid("param");
        if (c.get("isMapToken")) {
          const onMap =
            queue
              .map()
              ?.cards.some((card) =>
                card.clips.some((clip) => clip.audio?.jobId === jobId)
              ) ?? false;
          if (!onMap) {
            throw new HTTPException(403, {
              message: "This audio is outside the current voice map.",
            });
          }
        }
        const objectKey = readJobObjectKey(db, jobId);
        // Audio waiting to go (`keeping/words-only.ts`) is never played: a phone would keep its own copy.
        let bytes: Uint8Array | null;
        if (
          typeof objectKey === "string" &&
          objectKey.length > 0 &&
          !isInHolding(objectKey)
        ) {
          try {
            bytes = await audio.get(objectKey);
          } catch {
            return c.json(
              {
                error: "audio_store_unavailable" as const,
                message: "the audio store is unreachable",
              },
              502
            );
          }
        } else {
          bytes = null;
        }
        if (!bytes) {
          return c.json(
            { error: "not_found" as const, message: "no audio for this job" },
            404
          );
        }
        const headers = {
          "Accept-Ranges": "bytes",
          "Content-Type": "audio/ogg",
        };
        const range = byteRange(c.req.header("Range"), bytes.length);
        return range
          ? c.body(bytes.slice(range.start, range.end + 1), 206, {
              ...headers,
              "Content-Range": `bytes ${range.start}-${range.end}/${bytes.length}`,
            })
          : c.body(bytes.slice(), 200, headers);
      }
    )
    .openapi(
      createRoute({
        description:
          "The owner names (kind new), assigns (kind person), un-assigns (kind unknown) or says " +
          "several people speak in (kind several) a speaker, or one turn when turnIndex is set. Evidence from that scope in this " +
          "transcript moves with it. Survives every later recognition run. A new person takes the " +
          "id the phone chose, so a replay makes nobody twice.",
        method: "put",
        path: "/transcripts/{jobId}/speakers/{speakerLabel}",
        request: {
          body: {
            content: {
              "application/json": {
                schema: z.object({
                  target: SpeakerTarget,
                  turnIndex: z.int().min(0).optional(),
                }),
              },
            },
            required: true,
          },
          params: JobParam.extend({ speakerLabel: z.string().min(1).max(64) }),
        },
        responses: {
          200: json(z.array(SpeakerAssignment), "Assignments after the change"),
          403: {
            description:
              "Map token: this turn is outside the current cached map",
          },
          404: notFound,
        },
      }),
      (c) => {
        const { jobId, speakerLabel } = c.req.valid("param");
        const { target, turnIndex } = c.req.valid("json");
        const result = answerTranscriptSpeaker(
          db,
          {
            jobId,
            map: () => queue.map(),
            mapRequired: c.get("isMapToken"),
            speakerLabel,
            target,
            turnIndex,
          },
          () => speakerUpkeep.soon()
        );
        if (result === "outside_map") {
          throw new HTTPException(403, {
            message: "This turn is outside the current voice map.",
          });
        }
        return Array.isArray(result)
          ? c.json(result, 200)
          : c.json(result, 404);
      }
    )
    .openapi(
      createRoute({
        description:
          "Rename a person or set the other names they go by (the whole list). Evidence " +
          "and assignments are untouched.",
        method: "patch",
        path: "/people/{id}",
        request: {
          body: {
            content: {
              "application/json": {
                schema: z.object({
                  aliases: z
                    .array(z.string().trim().min(1).max(80))
                    .max(20)
                    .optional(),
                  name: z.string().trim().min(1).max(200).optional(),
                }),
              },
            },
            required: true,
          },
          params: IdParam,
        },
        responses: { 200: json(Person, "The renamed person"), 404: notFound },
      }),
      (c) => {
        const { id } = c.req.valid("param");
        const { aliases, name } = c.req.valid("json");
        const person = renamePerson(db, id, { aliases, name });
        return person ? c.json(personRow(person), 200) : c.json(noPerson, 404);
      }
    )
    .openapi(
      createRoute({
        description:
          "Merge personId into {id}: its evidence and assignments move over, then it is deleted; " +
          "its names become aliases. " +
          "A replay, once personId is gone, answers {id} as it is.",
        method: "post",
        path: "/people/{id}/merge",
        request: {
          body: {
            content: {
              "application/json": { schema: z.object({ personId: z.uuid() }) },
            },
            required: true,
          },
          params: IdParam,
        },
        responses: { 200: json(Person, "The merged person"), 404: notFound },
      }),
      (c) => {
        const person = merge(
          db,
          c.req.valid("param").id,
          c.req.valid("json").personId
        );
        speakerUpkeep.soon();
        return person
          ? c.json(person, 200)
          : c.json(
              { error: "not_found" as const, message: "no such two people" },
              404
            );
      }
    )
    .openapi(
      createRoute({
        description:
          "The voices to name: unnamed voices with at least 10 turns traded and a minute of talk " +
          "with the owner, or at least 300 words even when overheard, across the whole archive. " +
          "One item per voice across conversations and days, playable first then most words, " +
          "each with clean clips of its " +
          "voice and the name the summaries heard or who it sounds like. With jobs (up to 128 comma-separated recording IDs), only complete groups containing those recordings, in queue order.",
        method: "get",
        path: "/naming-queue",
        request: { query: z.object({ jobs: NamingJobs }) },
        responses: { 200: json(z.array(QueueItem), "Voices to name") },
      }),
      async (c) => {
        const jobs = c.req.valid("query").jobs?.split(",");
        const list =
          c.req.header("x-naming-stale") === "1" && queue.itemsStale
            ? await queue.itemsStale()
            : await queue.items();
        return c.json(cardsForJobs(list, jobs));
      }
    )
    .openapi(
      createRoute({
        description:
          "The owner's answer for a queue item's voices: a new person (name), a person " +
          "(personId), nobody they know (stranger), a video or TV playing (media), someone not worth naming " +
          "(not_relevant: these voices are not asked again, and are no stranger), or several people " +
          "(several: who; each turn is decided among them), then the rest of their turns as they read " +
          "(rest). Each voice becomes the owner's correction of " +
          "that speaker, so voice evidence moves with it; answered voices leave the queue.",
        method: "post",
        path: "/naming-queue/answer",
        request: {
          body: {
            content: {
              "application/json": {
                schema: z
                  .object({
                    answer: z.discriminatedUnion("kind", [
                      z.object({
                        kind: z.literal("confirm"),
                        name: z.string().trim().min(1).max(200),
                      }),
                      z.object({
                        kind: z.literal("assign"),
                        personId: z.uuid(),
                      }),
                      z.object({ kind: z.literal("stranger") }),
                      // A video, TV or radio playing.
                      z.object({ kind: z.literal("media") }),
                      // Someone he may know but won't name: never asked again, never a stranger.
                      z.object({ kind: z.literal("not_relevant") }),
                      // Several people: who, named passage by passage, someone unknown too.
                      z.object({
                        kind: z.literal("several"),
                        people: z.array(z.uuid()).max(50).default([]),
                        unknown: z.boolean().default(false),
                      }),
                      // Same person? card: merge `fromPersonId` into `intoPersonId`, or dismiss the pair once.
                      z.object({
                        fromPersonId: z.uuid(),
                        intoPersonId: z.uuid(),
                        kind: z.literal("same_person"),
                      }),
                      z.object({
                        fromPersonId: z.uuid(),
                        intoPersonId: z.uuid(),
                        kind: z.literal("different_people"),
                      }),
                    ]),
                    // Every voice of the item, however many: GET /naming-queue caps none. Empty for same_person cards.
                    voices: z
                      .array(Voice.pick({ jobId: true, speakerLabel: true }))
                      .default([]),
                  })
                  .refine(
                    (body) =>
                      body.answer.kind === "same_person" ||
                      body.answer.kind === "different_people" ||
                      body.voices.length >= 1,
                    {
                      message:
                        "voices must contain at least one item for voice cards",
                      path: ["voices"],
                    }
                  ),
              },
            },
            required: true,
          },
        },
        responses: {
          200: json(
            z.object({ personId: z.uuid().nullable() }),
            "The person the voices went to"
          ),
          403: {
            description:
              "Map token: one or more voices are outside the current cached map",
          },
          404: notFound,
        },
      }),
      (c) => {
        const { answer, voices: answered } = c.req.valid("json");
        if (c.get("isMapToken")) {
          const map = queue.map();
          const onMap =
            map !== null &&
            (answer.kind === "same_person" || answer.kind === "different_people"
              ? map.cards.some(
                  (card) =>
                    card.kind === "same_person" &&
                    card.id ===
                      `same-person:${answer.intoPersonId}:${answer.fromPersonId}`
                )
              : answered.every((voice) =>
                  map.cards.some((card) =>
                    card.voices.some(
                      (v) =>
                        v.jobId === voice.jobId &&
                        v.speakerLabel === voice.speakerLabel
                    )
                  )
                ));
          if (!onMap) {
            throw new HTTPException(403, {
              message: "These voices are outside the current voice map.",
            });
          }
        }
        const result = answerVoices(db, answered, answer);
        if (result) {
          queue.invalidateStale?.();
        }
        speakerUpkeep.soon();
        return result
          ? c.json(result, 200)
          : c.json(
              { error: "not_found" as const, message: "no such speaker" },
              404
            );
      }
    );
}
