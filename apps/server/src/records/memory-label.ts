import { z } from "zod";

import { isoDateTime, UnitId } from "./fields";
import { MemoryType } from "./unit";

/** The owner's label on a unit: does it matter, and optionally the right type and area (an id from truth/areas.yaml). memory/labels.jsonl. */
export const MemoryLabel = z
  .object({
    area: z.string().optional(),
    at: isoDateTime.optional(),
    important: z.boolean(),
    schemaVersion: z.literal(1).optional(),
    type: MemoryType.optional(),
    unitId: UnitId,
  })
  .strict();

export type MemoryLabel = z.infer<typeof MemoryLabel>;
