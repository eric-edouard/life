import { z } from "zod";

import { isoDateTime } from "./fields";

/** Which units an extractor version has read: memory/extracted.jsonl, one line per unit and run. */
export const Extracted = z
  .object({
    at: isoDateTime,
    /** This reading kept the readings before it and read only the lines after theirs (`lines` of the last standing one). */
    continues: z.literal(true).optional(),
    /**
     * How many of a unit's lines this reading covered; only a chat or mail day continues from it
     * (`continuedFrom`). Rows written before it lack it, and such a unit is read whole.
     */
    lines: z.int().min(1).optional(),
    observations: z.int().min(0),
    /** Written 21 Oct 2026 only (the unit's people then); ignored since: who someone is is resolved when read. */
    people: z.array(z.string()).optional(),
    prompt: z.string(),
    run: z.string(),
    schemaVersion: z.literal(1),
    unit: z.string(),
    unitHash: z.string(),
    /** Not read: a unit read before that its latest verdict no longer keeps; its facts are replaced by none. */
    unkept: z.literal(true).optional(),
  })
  .strict();

export type Extracted = z.infer<typeof Extracted>;
