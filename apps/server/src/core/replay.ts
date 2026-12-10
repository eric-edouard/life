import { join } from "node:path";
import { z } from "zod";
import { clock, isMeasuredCopy } from "./clock";
import { appendJsonl } from "./files";
import { LIFE_STATE_DIR } from "./paths";
import { notSent } from "./refused";

// A measured copy (`isMeasuredCopy`) never acts outward, and a replayed one keeps what its agents tried to write as
// intents, never done (docs/operations.md, "The replay").

/** A replayed copy's intents: one line per write an agent called, in its own state, read by `scripts/evals/replay.ts`. */
export const REPLAY_INTENTS = join(LIFE_STATE_DIR, "replay", "intents.jsonl");

/** One write an agent called in a replayed copy: who (its agent claim; none for his own app), which tool, its arguments, when on the replay's clock. */
export const Intent = z
  .object({
    agent: z.string().optional(),
    args: z.unknown(),
    at: z.iso.datetime(),
    tool: z.string(),
  })
  .strict();
export type Intent = z.infer<typeof Intent>;

/**
 * One wake of an agent on the replay, as the run keeps it (`wakes.jsonl` in the copy): a pointer to the session it
 * wrote, never its words. `since`: the session file's lines before this wake, for a session that lives across wakes.
 * An empty session is a wake that woke no session (Life's desk saw the arrival and started no turn).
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

/** Keeps `tool`'s call by `agent` as an intent, at the replay's instant. */
export const recordIntent = (i: Omit<Intent, "at">) =>
  appendJsonl(REPLAY_INTENTS, Intent, [{ ...i, at: clock().toISOString() }]);

/** Refuses `what`, an outward act (a send, his to-do list, his calendar, a paid run), in any measured copy. */
export function refuseOutwardInCopy(what: string) {
  if (isMeasuredCopy()) {
    throw notSent(`${what} is refused in a measured copy`);
  }
}
