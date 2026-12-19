import { z } from "@hono/zod-openapi";

import { OffsetInstant } from "./wire";

export const Interval = z
  .tuple([OffsetInstant, OffsetInstant])
  .refine(([a, b]) => Date.parse(a) <= Date.parse(b), "ends before it starts");

export const TimelineSpan = z
  .object({
    audible: z.array(Interval).describe("Some analyzer but Silero heard sound"),
    breaks: z
      .array(z.object({ at: OffsetInstant, kind: z.string().min(1).max(40) }))
      .describe(
        "Why this span starts apart from the one before (`missingPages`, `untimedPage`, …), at its start"
      ),
    endAt: OffsetInstant,
    firstPage: z.int().nonnegative(),
    pauses: z
      .array(z.object({ at: OffsetInstant }))
      .describe("Recording pauses the Pendant confirmed"),
    speech: z
      .array(Interval)
      .describe("Speech as segmentation counts it (uncertain audio included)"),
    startAt: OffsetInstant,
    unanalyzed: z
      .array(Interval)
      .describe("Audio no analyzer reached yet, pieces of a second or more"),
  })
  .refine((s) => Date.parse(s.startAt) <= Date.parse(s.endAt), "empty span")
  .openapi("TimelineSpan");

export type SpanFacts = z.infer<typeof TimelineSpan>;
