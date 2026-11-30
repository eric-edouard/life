import { LATER_SHOWN } from "../records/matter";
import type { Observation } from "../records/observation";
import {
  type MatterStepNow,
  type MatterView,
  matterPeopleOf,
} from "./matter-read";
import { ACTIONABLE } from "./matter-records";

import { OWNER } from "./read-truth";

type LaterObservation = Pick<
  Observation,
  "at" | "date" | "id" | "modality" | "speaker" | "subjects" | "type"
>;

/** A settled plan can evidence a move. A repeat or a conditional cannot end anything. */
export const isLaterCandidate = (
  modality: string | null | undefined,
  open: boolean,
  includeMoves: boolean
) => (modality === "plan" ? includeMoves : !open && modality !== "conditional");

/**
 * A matter's later records beyond its own steps: its people's observations (speaker or a subject, as `refOf` reads
 * them now) from its oldest open step's day on, however late (a wait is answered when it is), that are not `isHeld`,
 * filtered by modality and step kind. The one selection of "what happened since": the links step
 * (`isHeld`: `isOutOfReach`), the directions and the new matter check (`isHeld`: its own steps). No cap: each links pair
 * is asked once per prompt, so a night asks only what is new.
 */
export function laterRecordsOf<T extends LaterObservation>(
  open: readonly Pick<MatterStepNow, "day">[],
  people: ReadonlySet<string>,
  observations: readonly T[],
  isHeld: (id: string) => boolean,
  refOf: (ref: string) => string,
  includeMoves = false
) {
  const [from] = open.map((s) => s.day).toSorted();
  if (!from) {
    return [];
  }
  return observations.filter(
    (o) =>
      o.date >= from &&
      !isHeld(o.id) &&
      isLaterCandidate(o.modality, ACTIONABLE.includes(o.type), includeMoves) &&
      [o.speaker, ...o.subjects].some((r) => people.has(refOf(r)))
  );
}

/** Later records shown to a direction, including the evidence of pending follow-ups. The same ids key its cache. */
export function laterShownOf(
  v: Pick<
    MatterView,
    "openSteps" | "followupEvidence" | "owedTo" | "steps" | "waitingOn" | "with"
  >,
  observations: readonly (LaterObservation & { text: string })[],
  refOf: (ref: string) => string
) {
  const followups = v.followupEvidence ?? [];
  const own = new Set([...v.steps, ...followups].map((s) => s.ref));
  const people = new Set([
    ...matterPeopleOf(v),
    ...followups.flatMap((s) => s.with ?? []),
  ]);
  if (followups.length) {
    people.add(OWNER);
  }
  const later = laterRecordsOf(
    [...v.openSteps, ...followups],
    people,
    observations,
    (id) => own.has(id),
    refOf
  )
    .filter(
      (o) =>
        v.openSteps.length ||
        followups.some((s) => Date.parse(o.at) > Date.parse(s.at))
    )
    .toSorted((a, b) => a.at.localeCompare(b.at));
  // Reserve one slot for arriving evidence even when many meetings reported follow-ups.
  const anchors = followups
    .toSorted((a, b) => a.at.localeCompare(b.at))
    .slice(1 - LATER_SHOWN);
  return [
    ...anchors.map((s) => ({
      at: s.at,
      date: s.day,
      id: s.ref,
      speaker: undefined,
      text: s.quote,
      type: s.kind,
    })),
    ...later.slice(anchors.length - LATER_SHOWN),
  ];
}
