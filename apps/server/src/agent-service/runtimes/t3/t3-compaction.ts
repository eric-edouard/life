import type { T3Projection } from "./t3-wire";
import { IS_RUN_END, T3Run, T3TurnItem, t3RowsOf } from "./t3-wire";

// What T3's compactions of a thread mean for Life. T3 alone decides when one happens (T3 patch 0018 for the main
// session's Claude threads); Life only reads that it did.

/** Whether T3 started `run` itself to move the idle thread onto its prepared, compacted copy: no model call, no tool. Pure. */
export const isPreparedSwap = (run: Pick<T3Run, "userMessageId">) =>
  run.userMessageId.startsWith("prepared-compact:");

/** The run of the thread's newest compaction, or of a prepared swap under way; undefined when there is none. Pure. */
export const newestCompactionOf = (
  projection: Pick<T3Projection, "runs" | "turnItems">
): string | undefined => {
  const compacted = new Set(
    t3RowsOf(T3TurnItem, projection.turnItems)
      .filter((i) => i.type === "compaction" && i.status === "completed")
      .map((i) => i.runId)
  );
  return t3RowsOf(T3Run, projection.runs)
    .toSorted((a, b) => a.ordinal - b.ordinal)
    .findLast(
      (run) =>
        compacted.has(run.id) ||
        (isPreparedSwap(run) && !IS_RUN_END.has(run.status))
    )?.id;
};
