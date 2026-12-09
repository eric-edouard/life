import { accessSync, constants } from "node:fs";
import { openAssignments } from "../../desk-store/desk-read";
import { MATTER_OVER_OUTCOME } from "../../memory/matters/held-matters";
import {
  isClosingMatter,
  isOpenMatter,
} from "../../memory/matters/matter-events";
import {
  readMatterByIdIndexed,
  readMergedInto,
} from "../../memory/matters/matter-index";
import { deletionsNow, MATTER_LOG } from "../../memory/memory-files";
import type { MatterNow } from "../../records/matter-event";
import type { OpenedBy } from "../../records/registered-agent";
import { closeAssignment } from "../agent-turns/recover-agent-turns";
import type { Desk } from "../store/desk-writes";

// Retired as a waker (#2443, C2): embedding wide-net (`matter.related`) wakes are removed (candidate lookup by meaning
// lives in `memory/matters/matter-candidates.ts`; open watches live in `host/matter-waits.ts`). Only the over-matter
// assignment closer remains here so the tick (`desk-tick.ts`) releases leases once their matter closes or goes missing.

/** An assignment the desk closes on its matter, and the outcome it closes with (`matterEndOutcomeOf`). */
interface MatterEnd {
  assignment: string;
  outcome: string;
}

/** The outcome of an agent ended because its matter is done: by his word, code proof, or its own steps' endings. */
export const MATTER_DONE_OUTCOME = "its matter is done";

/** The outcome of an agent ended because its matter is no longer in the log (deleted or missing). */
export const MATTER_MISSING_OUTCOME = "its matter is missing";

/**
 * Why the desk closes an assignment on its matter, as the outcome it closes with, or null: a missing matter closes
 * with `MATTER_MISSING_OUTCOME`; an open matter stays; a closing matter closes only one the desk opened
 * (`MATTER_OVER_OUTCOME`, after which it holds nothing); a closed matter closes any (`MATTER_DONE_OUTCOME`). Pure.
 */
export const matterEndOutcomeOf = (
  openedBy: OpenedBy,
  m: MatterNow | undefined
) => {
  if (!m) {
    return MATTER_MISSING_OUTCOME;
  }
  if (isOpenMatter(m)) {
    return null;
  }
  if (isClosingMatter(m)) {
    return openedBy === "desk" ? MATTER_OVER_OUTCOME : null;
  }
  return MATTER_DONE_OUTCOME;
};

/**
 * The open matter assignments to close on their matter, each with its outcome (`matterEndOutcomeOf`). Nothing closes
 * when the log is absent or unreadable. Resolves merged ids through `readMergedInto` and reads each matter from the
 * index (`readMatterByIdIndexed`).
 */
export function matterEndsOf(desk: Desk): MatterEnd[] {
  const onMatters = openAssignments(desk.db).filter(
    (a): a is typeof a & { matter_id: string } => a.matter_id !== null
  );
  if (onMatters.length === 0) {
    return [];
  }
  // An unavailable log cannot prove any assignment's matter is missing.
  try {
    accessSync(MATTER_LOG, constants.R_OK);
  } catch {
    return [];
  }
  const d = deletionsNow();
  const matterNow = readMergedInto(d);
  const ends: MatterEnd[] = [];
  for (const a of onMatters) {
    const m = readMatterByIdIndexed(matterNow(a.matter_id), d);
    const outcome = matterEndOutcomeOf(a.opened_by, m);
    if (outcome) {
      ends.push({ assignment: a.id, outcome });
    }
  }
  return ends;
}

/** Closes each open assignment whose matter is over or missing (`matterEndsOf`), releasing its lease. */
export async function endAgentsOnOverMatters(desk: Desk) {
  if (openAssignments(desk.db).length === 0) {
    return;
  }
  for (const e of matterEndsOf(desk)) {
    // biome-ignore lint/performance/noAwaitInLoops: one card withdrawn at a time
    await closeAssignment(desk, e.assignment, e.outcome);
  }
}
