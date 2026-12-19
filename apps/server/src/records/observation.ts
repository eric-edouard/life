import { z } from "zod";

import { SourceName } from "../core/source-name";
import {
  isoDate,
  isoDateTime,
  MadeBy,
  SubjectRef,
  slug,
  UnitId,
} from "./fields";
import { MemoryType } from "./unit";

// Memory's observations (memory/observations/, docs/SCHEMA.md) and what reads or corrects them: extractions,
// supersessions, corrections, inferred people and repos, imports, closeness.

/** How a claim was said: as true, as settled for later, about a third person, or only conditionally (a hypothesis, a quote). */
export const Modality = z.enum(["fact", "plan", "reported", "conditional"]);

export const ObservationId = z.string().regex(/^obs_[0-9a-f]{12}$/);

/** L2: one small dated claim, cited to the exact place in its source. memory/observations/<yyyy-mm>.jsonl. */
export const Observation = z
  .object({
    /** The one person or project the claim is about (from memory-extract.v3; `subjects` also lists who it mentions). */
    about: SubjectRef.optional(),
    /** An id from truth/areas.yaml, or null when none fits. */
    area: slug.nullable(),
    /** When it was said or written (the cited line's time). */
    at: isoDateTime,
    confidence: z.number().min(0).max(1),
    /** Local day of `at` in `tz`. */
    date: isoDate,
    /** obs_ + hash of unit, type, quote and claim: re-extracting the same thing gives the same id. */
    id: ObservationId,
    importance: z.int().min(1).max(3),
    madeBy: MadeBy.extend({ unitHash: z.string() }).strict(),
    modality: Modality.optional(),
    /** Verbatim from the source text the model read; code checked it is there. */
    quote: z.string().min(1).max(600),
    schemaVersion: z.literal(1),
    source: z
      .object({
        channel: SourceName,
        // The voice server: jobId:turnIndex@capturedAt; chats and mail: the message id.
        ref: z.string().min(1),
      })
      .strict(),
    /** Who said or wrote the cited line: person:<slug>, unknown:<label>, or agent:<name> (an agent's report, never a person). */
    speaker: z.string(),
    /**
     * The handle or name the cited line's author came from (a chat sender; for a voice, the voice server's id, else its name), from
     * 21 Oct 2026: readers resolve it again (`aboutNow`), so a later identity fix needs no new reading.
     */
    speakerFrom: z.string().optional(),
    /** A readable name for an unknown speaker (the 1:1 chat's title), next to the raw id in `speaker`. */
    speakerName: z.string().optional(),
    /** People and projects the claim is about. */
    subjects: z.array(SubjectRef),
    text: z.string().min(1).max(500),
    type: MemoryType.exclude(["nothing"]),
    tz: z.string(),
    unit: UnitId,
    validFrom: isoDate.nullable(),
    validTo: isoDate.nullable(),
    /** A date or deadline the claim carries. */
    when: isoDate.nullable(),
  })
  .strict();

export type Observation = z.infer<typeof Observation>;
