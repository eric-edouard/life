import { DAY } from "../../core/clock";
import type { MatterNow } from "../../records/matter-event";
import {
  activeWaitsOfMatter,
  isAskedForMatter,
} from "../../records/matter-event";
import { isClosingMatter } from "./matter-events";

// When a matter is next due for the night's look, from what it stores: the sweep's rule, and the bound its index row keeps.

/** How long a look with no date of its own rests: one still not judged, or held with no proof yet. */
const REST_DAYS = 7;

const restedAtOf = (m: Pick<MatterNow, "lastEventAt" | "lookedAt">) =>
  m.lookedAt === undefined
    ? Date.parse(m.lastEventAt)
    : Date.parse(m.lookedAt) + REST_DAYS * DAY;

/** The earliest of its `nextLook`, each wait's `until` not looked at since it passed, and, for a held matter with no `nextLook`, its rest's end; none is Infinity. Pure. */
export const datedLookAtOf = (m: MatterNow): number => {
  const looked =
    m.lookedAt === undefined
      ? Number.NEGATIVE_INFINITY
      : Date.parse(m.lookedAt);
  return Math.min(
    typeof m.nextLook === "string"
      ? Date.parse(m.nextLook)
      : Number.POSITIVE_INFINITY,
    ...activeWaitsOfMatter(m)
      .flatMap(([, w]) => (w.until === undefined ? [] : [Date.parse(w.until)]))
      .filter((until) => until > looked),
    isClosingMatter(m) && typeof m.nextLook !== "string"
      ? restedAtOf(m)
      : Number.POSITIVE_INFINITY
  );
};

/** When a matter whose reason to follow was never judged, or judged `none` and kept, may be looked at for it (a snoozed `none` one, once its snooze ends); else Infinity. Pure. */
export const judgingLookAtOf = (m: MatterNow): number => {
  if (m.followedFor === undefined) {
    // What he asked for is protected as it is: one look may name one of the four, and no more are made for it.
    return isAskedForMatter(m) && m.lookedAt !== undefined
      ? Number.POSITIVE_INFINITY
      : restedAtOf(m);
  }
  return m.followedFor === "none"
    ? Math.max(restedAtOf(m), Date.parse(m.snoozedUntil ?? m.lastEventAt))
    : Number.POSITIVE_INFINITY;
};
