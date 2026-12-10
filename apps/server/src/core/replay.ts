import { join } from "node:path";
import { clock, isMeasuredCopy } from "./clock";
import { appendJsonl } from "./jsonl";
import { LIFE_STATE_DIR } from "./paths";
import { notSent } from "./refused";
import { Intent } from "./replay-intent";

// A measured copy (`isMeasuredCopy`) never acts outward, and a replayed one keeps what its agents tried to write as
// intents, never done (docs/operations.md, "The replay").

/** A replayed copy's intents: one line per write an agent called, in its own state, read by `scripts/evals/replay.ts`. */
export const REPLAY_INTENTS = join(LIFE_STATE_DIR, "replay", "intents.jsonl");

/** Keeps `tool`'s call by `agent` as an intent, at the replay's instant. */
export const recordIntent = (i: Omit<Intent, "at">) =>
  appendJsonl(REPLAY_INTENTS, Intent, [{ ...i, at: clock().toISOString() }]);

/** Refuses `what`, an outward act (a send, his to-do list, his calendar, a paid run), in any measured copy. */
export function refuseOutwardInCopy(what: string) {
  if (isMeasuredCopy()) {
    throw notSent(`${what} is refused in a measured copy`);
  }
}
