import { z } from "zod";

/**
 * One wake of an agent on the replay, as the run keeps it (`wakes.jsonl` in the copy): a pointer to the session it
 * wrote, never its words. `since`: the session file's lines before this wake, for a session that lives across wakes.
 * An empty session is a wake that woke no session (Life's agent service saw the arrival and started no turn).
 */
export const WakePointer = z
  .object({
    agent: z.string(),
    arrivals: z.array(z.string()),
    at: z.iso.datetime(),
    dollars: z.number(),
    path: z.string(),
    session: z.string(),
    since: z.number().int().optional(),
  })
  .strict();
export type WakePointer = z.infer<typeof WakePointer>;
