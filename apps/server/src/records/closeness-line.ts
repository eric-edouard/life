import { z } from "zod";

import { isoDateTime, MadeBy, PersonRef } from "./fields";

/** How close someone is to the owner, in his personal life or his work: `faded` was close, not any more. */
export const ClosenessLevel = z.enum([
  "inner",
  "regular",
  "acquaintance",
  "faded",
]);

export type ClosenessLevel = z.infer<typeof ClosenessLevel>;

/**
 * memory/closeness.jsonl: how close each person is to the owner, personal and work apart, as the fast model judged it
 * from what code counted (`closeness.ts`): `service` is a business or a bot, not a person. `counts` is the counts it
 * judged, rounded, so it is asked again only when they move. The latest line per person holds; his `closeness`
 * correction wins over it.
 */
export const Closeness = z
  .object({
    at: isoDateTime,
    counts: z.string(),
    madeBy: MadeBy,
    person: PersonRef,
    personal: ClosenessLevel,
    schemaVersion: z.literal(1),
    service: z.boolean(),
    why: z.string().min(1).max(300),
    work: ClosenessLevel,
  })
  .strict();

export type Closeness = z.infer<typeof Closeness>;
