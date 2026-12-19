import { z } from "zod";

import { isoDate, isoDateTime, MadeBy, SubjectRef } from "./fields";
import { ObservationId } from "./observation";

/**
 * memory/supersessions.jsonl: an observation a newer one replaces, written by code (the ledger itself is never edited):
 * by extraction, when later lines of an episode show it is no longer true, or (before memory-extract.v3) while
 * consolidating a `page`. The older one holds until `validTo`.
 */
export const Supersession = z
  .object({
    at: isoDateTime,
    by: ObservationId,
    madeBy: MadeBy,
    observation: ObservationId,
    page: SubjectRef.optional(),
    schemaVersion: z.literal(1),
    validTo: isoDate,
    why: z.string().max(300),
  })
  .strict();

export type Supersession = z.infer<typeof Supersession>;
