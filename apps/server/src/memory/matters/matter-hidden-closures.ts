import { type MatterEvent, sourcesOfMatter } from "../../records/matter-event";
import { type Deletions, isGone, NO_DELETIONS } from "../deletions";
import {
  emptyMatterFold,
  foldMatterEvents,
  type InstantOf,
  isEventDeleted,
  type MatterFold,
} from "./matter-events";

/** Ids only from an owner close or bad mark hidden whole by a deletion; never its words. */
export interface HiddenClosure {
  channels: string[];
  closedAt: number;
  id: string;
  people: string[];
}

/** A merged matter still exists; only absence from the deletion-filtered fold is hidden whole. */
export function hiddenClosuresOf(
  events: readonly MatterEvent[],
  d: Deletions,
  instants: InstantOf,
  filtered?: MatterFold
): HiddenClosure[] {
  if (d.refs.size === 0 && d.cuts.size === 0) {
    return [];
  }
  const kept =
    filtered ??
    foldMatterEvents(
      emptyMatterFold(),
      events.filter((e) => !isEventDeleted(e, d)),
      instants,
      d
    );
  const all = foldMatterEvents(
    emptyMatterFold(),
    events,
    instants,
    NO_DELETIONS
  );
  return [...all.byId.values()]
    .filter(
      (m) =>
        !(kept.byId.has(m.id) || isGone(m.id, d)) &&
        (m.closed?.proof === "owner" || m.feedback === "not_useful")
    )
    .map((m) => ({
      channels: [
        ...new Set(
          sourcesOfMatter(m).flatMap((s) => (s.channel ? [s.channel] : []))
        ),
      ],
      closedAt: Date.parse(m.closed?.at ?? m.lastEventAt),
      id: m.id,
      people: m.people,
    }));
}
