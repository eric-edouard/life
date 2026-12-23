import type { MatterNow } from "../../records/matter-event";
import { activeWaitsOfMatter } from "../../records/matter-event";
import { localDate } from "../time/zone-store";
import { isOpenMatter } from "./matter-events";

type Waiting = Pick<
  MatterNow,
  | "deadline"
  | "lifecycle"
  | "mergedInto"
  | "nextStep"
  | "steps"
  | "waits"
  | "watch"
>;

/**
 * Until when an open matter sleeps: the earliest `until` still ahead of its waits (the first one brings it back), while
 * its next step waits on an event and no deadline or open step is due before it. None: awake, a wait with only a
 * trigger too (nothing would bring it back). Pure.
 */
export function asleepUntilOf(m: Waiting, now: Date): string | undefined {
  if (!isOpenMatter(m) || m.nextStep?.kind !== "wait_event") {
    return undefined;
  }
  const until = activeWaitsOfMatter(m)
    .flatMap(([, w]) => w.until ?? [])
    .filter((u) => Date.parse(u) > now.getTime())
    .toSorted((a, b) => Date.parse(a) - Date.parse(b))
    .at(0);
  if (until === undefined) {
    return undefined;
  }
  const day = localDate(until);
  const isDueBefore =
    Date.parse(m.deadline ?? until) < Date.parse(until) ||
    m.steps.some((s) => s.ending === undefined && (s.due ?? day) < day);
  return isDueBefore ? undefined : until;
}

/** Whether `until` (a `MatterView`'s `asleepUntil`) is still ahead. Pure. */
export const isAsleepUntil = (until: string | undefined, now: Date) =>
  until !== undefined && Date.parse(until) > now.getTime();

/** Whether `m` is asleep (glossary "asleep matter"): the one check of what leaves the running list, the digest and the cards (which hide every `wait_event`) until its wait ends or a trigger wakes it. Pure. */
export const isAsleep = (m: Waiting, now: Date) =>
  asleepUntilOf(m, now) !== undefined;
