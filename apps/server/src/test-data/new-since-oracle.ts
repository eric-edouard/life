import "./only-in-tests";
import { runId } from "../memory/runs/run-ids";
import type { Observation } from "../records/observation";

// The whole-list rule the night's "what is new" read used before the index: the oracle its parity case reads.

/**
 * Whether an observation is new since `at` (none: all are): no observation of `all` made by then cites its source line
 * (the exact message or transcript turn). A re-read (a prompt bump, a re-summarized chapter) cites the same lines, so
 * nothing in it is new; a chat-day that grew, or a recording transcribed again, has new lines.
 */
export function newSince(all: Observation[], at?: string) {
  const run = at !== undefined && at !== "" ? runId(new Date(at)) : "";
  const cited = new Set(
    all.flatMap((o) => (o.madeBy.run <= run ? [o.source.ref] : []))
  );
  return (o: Observation) => !cited.has(o.source.ref);
}
