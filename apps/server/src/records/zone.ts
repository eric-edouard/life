import { z } from "zod";

import { isoDateTime } from "./fields";

/**
 * memory/zones.jsonl: the owner's IANA time zone from `from` on. `source` marks a run the history collection derived,
 * from his sent mail's Date headers or his photos' offsets; absent, it is a record of where he was.
 */
export const Zone = z
  .object({
    from: isoDateTime,
    schemaVersion: z.literal(1),
    source: z.enum(["mail", "photos"]).optional(),
    tz: z.string(),
  })
  .strict();

export type Zone = z.infer<typeof Zone>;
