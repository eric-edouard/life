// What the phone sends for grouping (rebuild contract): each source's timeline facts and
// heard-through. All idempotent; a write that can move a boundary
// regroups after it commits (grouping.ts).
import { createRoute, z } from "@hono/zod-openapi";
import { DAY } from "@life/server/src/core/clock";
import { regroupAfterCommit } from "../cut/grouping";
import { recorded, saveTimeline, TimelineSpan } from "../cut/timeline-spans";
import type { Services } from "../services";
import { OffsetInstant } from "../shared/wire";
import { record } from "../store/events";
import { json, router, sizeLimit } from "./common";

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

export function timelineRoutes({
  db,
  rolling,
  states,
  worker,
}: Pick<Services, "db" | "rolling" | "states" | "worker">) {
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
          params: z.object({ sourceId: z.string().min(1).max(200) }),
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
        const done = saveTimeline(db, sourceId, body);
        for (const fields of done.moved) {
          record(db, "job.span_moved", fields);
        }
        // What the phone sent through may close a block (cutter.ts).
        if (done.sent) {
          worker.poke();
        }
        regroup([sourceId]);
        return c.json(
          {
            heardThrough: done.heardThrough?.toISOString() ?? null,
            spans: done.stored,
          },
          200
        );
      }
    );
}
