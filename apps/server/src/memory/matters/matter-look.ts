import { DAY } from "../../core/clock";
import type { MatterNow } from "../../records/matter-event";
import { activeWaitsOfMatter } from "../../records/matter-event";
import { isClosingMatter } from "./matter-events";

// When a matter is next due for the night's look, from what it stores: the sweep's rule, and the bound its index row keeps.

/** How long a look with no date of its own rests: one still not judged, or held with no proof yet. */
const REST_DAYS = 7;

const restedAtOf = (m: Pick<MatterNow, "lastEventAt" | "lookedAt">) =>
  m.lookedAt
    ? Date.parse(m.lookedAt) + REST_DAYS * DAY
    : Date.parse(m.lastEventAt);

/** The earliest of its `nextLook`, each wait's `until` not looked at since it passed, and, for a held matter with no `nextLook`, its rest's end; none is Infinity. Pure. */
export const datedLookAtOf = (m: MatterNow): number => {
  const looked = m.lookedAt
    ? Date.parse(m.lookedAt)
    : Number.NEGATIVE_INFINITY;
  return Math.min(
    m.nextLook ? Date.parse(m.nextLook) : Number.POSITIVE_INFINITY,
    ...activeWaitsOfMatter(m)
      .flatMap(([, w]) => (w.until ? [Date.parse(w.until)] : []))
      .filter((until) => until > looked),
    isClosingMatter(m) && !m.nextLook ? restedAtOf(m) : Number.POSITIVE_INFINITY
  );
};

/** When a matter whose reason to follow was never judged may be looked at for it; Infinity once judged. Pure. */
export const judgingLookAtOf = (m: MatterNow): number =>
  m.followedFor === undefined ? restedAtOf(m) : Number.POSITIVE_INFINITY;
