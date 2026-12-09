import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { readPreferences } from "../../core/settings";
import type { Matter } from "../../records/matter-version";
import { type Deletions } from "../deletions";
import { matterOverridesNow } from "../instructions";
import { deletionsNow, MATTER_LOG } from "../memory-files";
import { appendMatterAsEvents, type CarriedBy } from "./matter-carry";
import {
  appendMatterNotified,
  readGateMatters,
  shouldInterrupt,
} from "./matter-delivery";
import { projectMatterLog } from "./matter-events";
import { matterOfNow } from "./matter-legacy";
import { resolveMatterPeople, withNextLook } from "./matter-state";

// The matters' one writer and reads over the matter log (`memory/matter-log.jsonl`, #2443, E2b-2): Life's writers
// work a matter out whole (`Matter`) and append it as the narrow events that bring the log's matter to it
// (`appendMatter`), never from a matter that moved since they read it; every reader folds the log (`readMattersNow`).

/**
 * Appends `next`, a matter Life (a model or code, `by`) worked out from the log's matter at revision `next.rev - 1`
 * (none for a new matter), as narrow events (`appendMatterAsEvents`): only while that is still its revision, so a
 * change written meanwhile (his Dismiss, Done, mark or Reopen during a 30-290 s model run) wins, and this stale write
 * is dropped (`matter.stale_write`) for its writer's next pass to work out again from the matter as it now stands. A
 * new matter enters only past the admission bar. Returns the matter as it now stands, or undefined when dropped or
 * not admitted.
 */
export function appendMatter(
  next: Matter,
  file = MATTER_LOG,
  by: CarriedBy = "model"
): Matter | undefined {
  const live = findMatter(next.id, file)?.rev ?? 0;
  if (live !== next.rev - 1) {
    log("matter.stale_write", { live, matter: next.id, rev: next.rev });
    return;
  }
  const { outcome } = appendMatterAsEvents(withNextLook(next), { by, file });
  if (outcome !== "written" && outcome !== "unchanged") {
    log("matter.carry", { matter: next.id, ok: false, outcome });
    return;
  }
  return findMatter(next.id, file);
}

/**
 * One run's matters in order through `appendMatter`; once one of a matter is stale, every later one of that matter is
 * dropped too (an upsert then a resolve: the resolve would otherwise sit on his control). A later one of a matter
 * whose earlier one was written counts from where that one left it. The written ones as they now stand, and the ids
 * dropped as stale (`stale`; a new matter short of the admission bar is neither).
 */
export function appendMatters(
  revs: readonly Matter[],
  file = MATTER_LOG
): { stale: ReadonlySet<string>; written: Matter[] } {
  const stale = new Set<string>();
  const shift = new Map<string, number>();
  const written = revs.flatMap((next) => {
    if (stale.has(next.id)) {
      return [];
    }
    const rev = next.rev + (shift.get(next.id) ?? 0);
    if ((findMatter(next.id, file)?.rev ?? 0) !== rev - 1) {
      stale.add(next.id);
    }
    const done = !stale.has(next.id) && appendMatter({ ...next, rev }, file);
    if (!done) {
      return [];
    }
    shift.set(next.id, done.rev - next.rev);
    return [done];
  });
  return { stale, written };
}

/**
 * The matters as their readers and Life's writers read them (#2443): the matter log at `file`, folded with `d` applied
 * (`projectMatterLog`), each in the shape they read (`matterOfNow`), a merged one gone. People folded by `refOf`.
 */
// ponytail: folds the whole log per call (its lines parsed once per process), closed matters included, as `read_matters`
// lists them; keep closed matters' last state in the matter index if a read ever costs.
export function readMattersNow(
  d: Deletions = deletionsNow(),
  refOf?: (ref: string) => string,
  file = MATTER_LOG
): Matter[] {
  return projectMatterLog(d, undefined, file)
    .matters.filter((m) => !m.mergedInto)
    .map((m) => {
      const read = matterOfNow(m);
      return refOf ? resolveMatterPeople(read, refOf) : read;
    });
}

/**
 * Marks offerable matters shown (`markOffered`: `notified`) when Desk is off, so inbox-only users do not re-trigger
 * `shouldInterrupt` indefinitely. A mark on a matter moved since `matters` was read is dropped (`appendMatter`).
 */
export function markOfferedForInbox(
  now: Date = clock(),
  file = MATTER_LOG,
  matters = readGateMatters(deletionsNow(), undefined, file)
): number {
  const at = now.toISOString();
  const { minInterruptImpact } = readPreferences();
  const overrides = matterOverridesNow(now);
  return matters.filter(
    (m) =>
      shouldInterrupt(m, now, minInterruptImpact, overrides) &&
      appendMatterNotified(m, at, file)
  ).length;
}

/** Looks up one matter of the log by `id`, open or closed (undefined if absent, deleted or merged). */
export function findMatter(id: string, file = MATTER_LOG): Matter | undefined {
  return readMattersNow(deletionsNow(), undefined, file).find(
    (m) => m.id === id
  );
}
