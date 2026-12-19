import { z } from "zod";

import { EpisodeId, isoDateTime } from "./fields";
import { ObservationId } from "./observation";

/** memory/fact-check-answers.jsonl: his answers to the fact checks, the latest per memory line counting; null is an undo (docs/SCHEMA.md). */
export const FactCheckAnswer = z
  .object({
    answer: z.enum(["true", "false", "partly", "outdated", "skip"]).nullable(),
    at: isoDateTime,
    /** His why, in his words (from 29 Oct 2026). */
    note: z.string().min(1).optional(),
    ref: z.union([ObservationId, EpisodeId]),
    schemaVersion: z.literal(1),
  })
  .strict();

export type FactCheckAnswer = z.infer<typeof FactCheckAnswer>;
