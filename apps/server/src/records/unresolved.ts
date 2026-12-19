import { z } from "zod";

import { isoDate, isoDateTime } from "./fields";

/** A name Life could not map to truth/: memory/unresolved.jsonl. */
export const Unresolved = z
  .object({
    at: isoDateTime,
    date: isoDate,
    nameAsWritten: z.string().min(1),
    observation: z.string().optional(),
    schemaVersion: z.literal(1),
    unit: z.string(),
    via: z.enum(["model", "speaker"]),
  })
  .strict();

export type Unresolved = z.infer<typeof Unresolved>;
