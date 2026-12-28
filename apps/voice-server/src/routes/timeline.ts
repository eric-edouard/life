// What the phone sends for grouping (rebuild contract): each source's timeline facts and
// heard-through. All idempotent; a write that can move a boundary
// regroups after it commits (grouping.ts).
import { createRoute, z } from "@hono/zod-openapi";
import { DAY } from "@life/server/src/core/clock";
import { isComputer } from "@voice/db/schema";

import { regroupAfterCommit } from "../cut/index";
import { warmVerifiedHeyLife } from "../naming/index";
import type { Services } from "../services";
import { Instant, OffsetInstant, TimelineSpan } from "../shared/index";
import {
  record,
  recorded,
  recordPress,
  reportError,
  saveTimeline,
  settlePendingPresses,
} from "../store/index";
import {
  ActivityAskId,
  json,
  router,
  sizeLimit,
  WritableSourceId,
} from "./common";

// The longest "Hey Life" a wake mark may span, from the phrase's start to the detector firing.
const WAKE_PHRASE_MAX_MS = 5000;

const Timeline = z
  .object({
    heardThrough: OffsetInstant.nullable().describe(
      "Capture time of the durable, analyzed, contiguous page prefix; only moves forward"
    ),
    sentThrough: OffsetInstant.nullable()
      .optional()
      .describe(
        "Every kept second before it is in a speech fragment the server holds: the start of the first stretch not sent, or heard-through when none waits. The server closes blocks on it"
      ),
    spans: z.array(TimelineSpan).max(2000),
  })
  .openapi("Timeline");

const PressInput = z
  .object({
    id: z.string().min(1).max(120),
    pressedAt: OffsetInstant.describe(
      "Corrected capture instant of the short button press"
    ),
  })
  .openapi("ButtonPressInput");

const PressResponse = z
  .object({
    id: z.string(),
    pressedAt: Instant,
    readyAt: Instant.nullable(),
    sourceId: z.string(),
  })
  .openapi("ButtonPress");

// A timeline save runs in one go: past this, its event says how long this server answered nobody (a dictation's preview waits).
const HELD_MS = 100;

export function timelineRoutes({
  config,
  db,
  rolling,
  states,
  worker,
  heyLife,
}: Pick<
  Services,
  "config" | "db" | "heyLife" | "rolling" | "states" | "worker"
>) {
  // What the request marked dirty (grouping.ts `markDirty`) is regrouped once it committed.
  // In the background after it: the voices read of what is still going on, and waiting reasons.
  const regroup = (sourceIds: string[]) => {
    regroupAfterCommit(db, sourceIds);
    rolling.drain();
    states.refresh();
  };

  return router()
    .openapi(
      createRoute({
        description:
          "Hint that a Pendant greeting was heard: `start` when the phrase began, `end` when the phone's detector " +
          "fired (at most 5 s later). Accelerates a cut, and starts the ask's Live Activity by push unless " +
          "`hasActivity` says the phone shows one already. Never a press or an ask. Not accepted while the " +
          "`heyLife` switch is off.",
        method: "post",
        path: "/sources/{sourceId}/wakes",
        request: {
          body: {
            content: {
              "application/json": {
                schema: z
                  .object({
                    // The phone's ask this wake opened or joined (`HeyLifeState.id`): its Live Activity's key.
                    ask: ActivityAskId.optional(),
                    end: OffsetInstant,
                    // The phone already shows that ask's Live Activity (the app in front): no push-to-start.
                    hasActivity: z.boolean().optional(),
                    start: OffsetInstant,
                  })
                  .refine(
                    ({ end, start }) => {
                      const heard = Date.parse(end) - Date.parse(start);
                      return heard >= 0 && heard <= WAKE_PHRASE_MAX_MS;
                    },
                    { message: "end must be 0 to 5 s after start" }
                  ),
              },
            },
            required: true,
          },
          params: z.object({ sourceId: WritableSourceId }),
        },
        responses: {
          200: json(
            z.object({ accepted: z.boolean() }),
            "Whether the server accepted the hint"
          ),
        },
      }),
      (c) => {
        const { sourceId } = c.req.valid("param");
        const { ask, end, hasActivity = false, start } = c.req.valid("json");
        const wake = { end: Date.parse(end), start: Date.parse(start) };
        const accepted = worker.markWake({ ...wake, ask, sourceId });
        if (accepted) {
          worker.poke();
          // Not waited for: the push-to-start goes beside the cut, never ahead of the answer.
          heyLife
            .marked(wake, hasActivity, { askId: ask, sourceId })
            .catch((error: unknown) => reportError(db, "heyLife", error));
          // Not waited for either: a slow or failed load never touches the wake.
          warmVerifiedHeyLife({ config, db }).catch((error: unknown) =>
            reportError(db, "heyLife", error)
          );
        }
        return c.json({ accepted }, 200);
      }
    )
    .openapi(
      createRoute({
        description:
          "His speech after the wake marked at `start` ended at `speechEnd`, as the phone's live loudness heard it: " +
          "the cut closes the wake's block at the fragment reaching it, without waiting for a pause the phone's " +
          "sent-through proves. `closed`: his request ended there for good (he turned to something else), so nothing " +
          "said later joins his ask. Only for a wake the server still holds (`start` as posted). Not accepted while " +
          "the `heyLife` switch is off.",
        method: "post",
        path: "/sources/{sourceId}/wakes/speech-end",
        request: {
          body: {
            content: {
              "application/json": {
                schema: z.object({
                  closed: z.boolean().optional(),
                  speechEnd: OffsetInstant,
                  start: OffsetInstant,
                }),
              },
            },
            required: true,
          },
          params: z.object({ sourceId: WritableSourceId }),
        },
        responses: {
          200: json(
            z.object({ accepted: z.boolean() }),
            "Whether the server held that wake and took its speech end"
          ),
        },
      }),
      (c) => {
        const { sourceId } = c.req.valid("param");
        const { closed, speechEnd, start } = c.req.valid("json");
        const [wakeStart, at] = [Date.parse(start), Date.parse(speechEnd)];
        const accepted = worker.markSpeechEnd(sourceId, wakeStart, at, {
          closed,
        });
        if (accepted) {
          worker.poke();
          if (closed === true) {
            heyLife
              .closed(wakeStart, at)
              .catch((error: unknown) => reportError(db, "heyLife", error));
          }
        }
        return c.json({ accepted }, 200);
      }
    )
    .openapi(
      createRoute({
        description:
          "The stretches a Pendant recorded that overlap `from`..`to` (at most 31 days; a day is the reader's own " +
          "bounds of it), oldest first, whole, pauses under a minute joined; and `since`, the start of the first " +
          "recording held: before it, no stretch says nothing.",
        method: "get",
        path: "/recorded",
        request: {
          query: z
            .object({ from: OffsetInstant, to: OffsetInstant })
            .refine((q) => Date.parse(q.to) - Date.parse(q.from) <= 31 * DAY, {
              message: "at most 31 days: page a longer read",
            }),
        },
        responses: {
          200: json(
            z
              .object({
                since: OffsetInstant.nullable(),
                stretches: z.array(
                  z.object({ endAt: OffsetInstant, startAt: OffsetInstant })
                ),
              })
              .openapi("Recorded"),
            "Recorded"
          ),
        },
      }),
      (c) => {
        const { from, to } = c.req.valid("query");
        return c.json(recorded(db, new Date(from), new Date(to)), 200);
      }
    )
    .openapi(
      createRoute({
        description:
          "The phone's timeline facts for a source, by span. A span replaces the stored one with the same " +
          "first page; heard-through only moves forward. Conversations are regrouped from the earliest " +
          "change; the handover's history (spans of negative first page) stays beside the phone's spans.",
        method: "put",
        middleware: [sizeLimit(8 * 1024 * 1024)] as const,
        path: "/sources/{sourceId}/timeline",
        request: {
          body: {
            content: { "application/json": { schema: Timeline } },
            required: true,
          },
          params: z.object({
            sourceId: z
              .string()
              .min(1)
              .max(200)
              .refine(
                (id) => !isComputer(id),
                "computer call sources are retired"
              ),
          }),
        },
        responses: {
          200: json(
            z.object({
              heardThrough: OffsetInstant.nullable(),
              spans: z.int(),
            }),
            "Stored; conversations regrouped"
          ),
        },
      }),
      (c) => {
        const { sourceId } = c.req.valid("param");
        const body = c.req.valid("json");
        const started = performance.now();
        const done = saveTimeline(db, sourceId, body);
        const saved = performance.now();
        for (const fields of done.moved) {
          record(db, "job.span_moved", fields);
        }
        // What the phone sent through may close a block (cutter.ts) or settle a pending press.
        if (done.sent || done.heardThrough) {
          settlePendingPresses(db);
          worker.poke();
        }
        regroup([sourceId]);
        const ended = performance.now();
        if (ended - started > HELD_MS) {
          record(db, "timeline.held", {
            groupMs: Math.round(ended - saved),
            saveMs: Math.round(saved - started),
            spans: body.spans.length,
          });
        }
        return c.json(
          {
            heardThrough: done.heardThrough?.toISOString() ?? null,
            spans: done.stored,
          },
          200
        );
      }
    )
    .openapi(
      createRoute({
        description:
          "Record a live short button press on a wearable: accelerates block closure through `pressedAt`, and emits the press on `/changes` once " +
          "audio through `pressedAt` has settled. Idempotent by `id`.",
        method: "post",
        path: "/sources/{sourceId}/presses",
        request: {
          body: {
            content: { "application/json": { schema: PressInput } },
            required: true,
          },
          params: z.object({ sourceId: WritableSourceId }),
        },
        responses: {
          200: json(PressResponse, "Press recorded"),
        },
      }),
      (c) => {
        const { sourceId } = c.req.valid("param");
        const { id, pressedAt } = c.req.valid("json");
        const row = recordPress(db, {
          id,
          pressedAt: new Date(pressedAt),
          sourceId,
        });
        record(db, "press.received", { id: row.id, sourceId });
        settlePendingPresses(db);
        worker.poke();
        return c.json(
          {
            id: row.id,
            pressedAt: row.pressedAt.toISOString(),
            readyAt: row.readyAt?.toISOString() ?? null,
            sourceId: row.sourceId,
          },
          200
        );
      }
    );
}
