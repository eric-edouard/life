import type { Database } from "bun:sqlite";
import { readChangeStamp } from "../../core/files";
import { anchorsOf, openAssignments } from "../../desk-store/desk-read";
import { MATTER_OVER_OUTCOME } from "../../memory/matters/held-matters";
import { projectMatterLog } from "../../memory/matters/matter-events";
import {
  endedStepsOf,
  isRunning,
  matterFinderOf,
} from "../../memory/matters/matter-steps";
import {
  MATTER_BOOK_READS,
  readMatterBookAndRecords,
} from "../../memory/matters/matters";
import { deletionsNow, MATTER_LOG } from "../../memory/memory-files";
import type { People } from "../../memory/who";
import { dayNow } from "../../memory/zones";
import type { OpenedBy } from "../../records/registered-agent";
import { closeAssignment } from "../agent-turns/recover-agent-turns";
import type { Desk } from "../store/desk-writes";
import type { ReadPeople } from "./event-queue";

// Retired as a waker (#2443, C2): embedding wide-net (`matter.related`) wakes are removed (candidate lookup by meaning
// lives in `memory/matters/matter-candidates.ts`; open watches live in `host/matter-waits.ts`). Only the over-matter
// assignment closer remains here so the tick (`desk-tick.ts`) releases leases once their matter closes (in log or legacy store).

/** An assignment the desk closes on its matter, and the outcome it closes with (`endOutcomeOf`). */
interface MatterEnd {
  assignment: string;
  outcome: string;
}

const kept = new WeakMap<Database, { ends: MatterEnd[]; key: string }>();

/** The outcome of an agent ended because its matter is done: by his word, code proof, or its own steps' endings. */
export const MATTER_DONE_OUTCOME = "its matter is done";

/**
 * Why the desk closes an assignment on its matter, as the outcome it closes with, or null: a matter that is done closes
 * any; one no longer running (probably done, dormant, closed) closes only one the desk opened (`MATTER_OVER_OUTCOME`,
 * after which it holds nothing): a link's "probably" is a model's reading until his word, and one he opened stays until
 * he stops it, or his word or code proof makes the matter done. Pure.
 */
export const endOutcomeOf = (
  openedBy: OpenedBy,
  v: Parameters<typeof isRunning>[0]
) => {
  if (v.status === "done") {
    return MATTER_DONE_OUTCOME;
  }
  return openedBy === "desk" && !isRunning(v) ? MATTER_OVER_OUTCOME : null;
};

/** Outcome for a matter read from `matter-log.jsonl` (`MatterNow`), or null while still open. Pure. */
const logEndOutcomeOf = (
  openedBy: OpenedBy,
  lifecycle: "closed" | "closing" | "open"
) => {
  if (lifecycle === "closed") {
    return MATTER_DONE_OUTCOME;
  }
  return openedBy === "desk" && lifecycle === "closing"
    ? MATTER_OVER_OUTCOME
    : null;
};

/**
 * The open matter assignments to close on their matter, each with its outcome (`endOutcomeOf` / `logEndOutcomeOf`):
 * checks `matter-log.jsonl` first by `matter_id`, then the legacy matter book and ended steps. Cached on the change
 * stamp of its inputs so unchanged polls never re-read the book.
 */
export async function matterEndsOf(desk: Desk, people: People) {
  const { db } = desk;
  const onMatters = openAssignments(db).flatMap((a) => {
    const steps = anchorsOf(db, a.id);
    return steps.length > 0 ? [{ a, steps }] : [];
  });
  if (onMatters.length === 0) {
    return [];
  }
  const key = JSON.stringify([
    readChangeStamp([...MATTER_BOOK_READS, MATTER_LOG]),
    dayNow(),
    onMatters.map(({ a, steps }) => [a.id, a.matter_id, a.opened_by, steps]),
  ]);
  const was = kept.get(db);
  if (was?.key === key) {
    return was.ends;
  }
  const today = dayNow();
  const logById = new Map(
    projectMatterLog(deletionsNow()).matters.map((m) => [m.id, m])
  );
  const { book, records } = await readMatterBookAndRecords(people, today);
  const find = matterFinderOf(book);
  const ends: MatterEnd[] = [];
  for (const { a, steps } of onMatters) {
    const logged = a.matter_id ? logById.get(a.matter_id) : undefined;
    if (logged) {
      const outcome = logEndOutcomeOf(a.opened_by, logged.lifecycle);
      if (outcome) {
        ends.push({ assignment: a.id, outcome });
      }
      continue;
    }
    const v = find(steps, a.matter_id ?? undefined);
    const ended = v ?? endedStepsOf(steps, records, today);
    const outcome = ended && endOutcomeOf(a.opened_by, ended);
    if (outcome) {
      ends.push({ assignment: a.id, outcome });
    }
  }
  kept.set(db, { ends, key });
  return ends;
}

/** Closes each open assignment whose matter is over for it (`matterEndsOf`, `endOutcomeOf`), releasing its lease. */
export async function endAgentsOnOverMatters(
  desk: Desk,
  readPeopleNow: ReadPeople
) {
  if (openAssignments(desk.db).length === 0) {
    return;
  }
  const ends = await matterEndsOf(desk, await readPeopleNow());
  for (const e of ends) {
    // biome-ignore lint/performance/noAwaitInLoops: one card withdrawn at a time
    await closeAssignment(desk, e.assignment, e.outcome);
  }
}
