import { z } from "zod";

import {
  ContentHash,
  Importance,
  isoDate,
  MadeBy,
  slug,
  UnitId,
} from "./fields";
import { MemoryType, RecordingKind } from "./unit";

/**
 * memory/verdicts.jsonl: the episodes model's judgement of one unit's content (`unit` + `hash`), append-only. The latest
 * line for a (unit, hash) wins; a unit a code rule dropped (`Unit.drop`) has none that counts.
 */
export const Verdict = z
  .object({
    // An id from truth/areas.yaml, or null when none fits.
    area: slug.nullable(),
    hash: ContentHash,
    importance: Importance,
    kind: RecordingKind.optional(),
    madeBy: MadeBy,
    reason: z.string(),
    schemaVersion: z.literal(1),
    // 1-3 lowercase English tags for what the unit is about (`bun life memory topics`); none before memory-triage.v3.
    topics: z.array(z.string().min(1)).max(3).default([]),
    type: MemoryType,
    unit: UnitId,
    // A date or deadline the unit carries, whatever its type.
    when: isoDate.nullable(),
  })
  .strict();

export type Verdict = z.infer<typeof Verdict>;
