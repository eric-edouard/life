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
 * Until when an open matter may sleep: the furthest `until` of its watches while its next step waits on an event, with
 * no deadline and no open step due before it. None: awake, a wait with only a trigger too (nothing would bring it
 * back). Pure.
 */
export function asleepUntilOf(m: Waiting): string | undefined {
  if (!isOpenMatter(m) || m.nextStep?.kind !== "wait_event") {
    return;
  }
  const deadline = m.deadline ? Date.parse(m.deadline) : undefined;
  return activeWaitsOfMatter(m)
    .flatMap(([, w]) => w.until ?? [])
    .filter(
      (until) =>
        (deadline === undefined || deadline >= Date.parse(until)) &&
        !m.steps.some((s) => !s.ending && s.due && s.due < localDate(until))
    )
    .toSorted((a, b) => Date.parse(a) - Date.parse(b))
    .at(-1);
}

/** Whether `until` (`asleepUntilOf`, a `MatterView`'s `asleepUntil`) is still ahead. Pure. */
export const isAsleepUntil = (until: string | undefined, now: Date) =>
  until !== undefined && Date.parse(until) > now.getTime();

/** Whether `m` is asleep (glossary "asleep matter"): the one check of what leaves the running list, the digest and the cards (which hide every `wait_event`) until its wait ends or a trigger wakes it. Pure. */
export const isAsleep = (m: Waiting, now: Date) =>
  isAsleepUntil(asleepUntilOf(m), now);
