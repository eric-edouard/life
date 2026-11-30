import { z } from "zod";
import { EpisodeId, isoDate, isoDateTime, MadeBy, SubjectRef } from "./fields";
import { MatterId } from "./matter";
import { ObservationId } from "./observation";

// Memory's links (memory/links.jsonl, docs/SCHEMA.md): two records tied, found by the links step.

/** What the later record says happened to the earlier step, in its own words. */
export const Link = z
  .object({
    earlier: ObservationId,
    followups: z.array(z.string().min(1)).min(1).optional(),
    later: z.union([ObservationId, EpisodeId]),
    /** Words of the later step's quote that show it, found there by code. */
    quote: z.string().min(1).max(300),
    relation: z.enum(["ends", "moved", "ended_with_followups"]),
    when: isoDate.optional(),
  })
  .strict();
export type Link = z.infer<typeof Link>;

/**
 * One judged batch, a line of the file: for `subject` (a matter's id; a person in the first lines), the open observations shown (`open`) and the
 * later steps offered against them (`offered`), and the links kept. A pair in it is not judged again by the same prompt, link or not; a new prompt asks every still-open step again.
 */
export const LinkBatch = z
  .object({
    at: isoDateTime,
    links: z.array(Link),
    madeBy: MadeBy,
    offered: z.array(z.union([ObservationId, EpisodeId])),
    open: z.array(ObservationId),
    schemaVersion: z.literal(1),
    subject: z.union([MatterId, ObservationId, SubjectRef]),
  })
  .strict();
export type LinkBatch = z.infer<typeof LinkBatch>;
