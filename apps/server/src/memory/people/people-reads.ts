import type { Observation } from "../../records/observation";
import { directoryPartiesOf, OWNER } from "../identity/read-truth";
import type { PeopleReads } from "../index/memory-reads";
import { readUnitsFor } from "../units/read-units";
import { UNKNOWN } from "../units/units";
import { namesHeardAs } from "./names-heard";
import type { People, Shown } from "./read-people";
import { aboutNow, nameable, readUnresolvedPeople } from "./read-people";
import { chatHandles } from "./who";

// Observations as people read them today: the shown ones with who they are about now (`aboutNow`), and the indexed
// readers' view of the people fold (`PeopleReads`), which the index (below people) is given by its callers. And the names
// one said aloud sounds like (`namesOnFileHeardAs`).

/** The indexed readers' view of `people` (`PeopleReads`): its corrections and `refOf`, and `projectObservationsNow` over it. */
export const peopleReadsOf = (people: People): PeopleReads<Shown> => ({
  corrections: people.corrections,
  project: (shown) => projectObservationsNow(shown, people),
  refOf: people.refOf,
});

export async function projectObservationsNow(
  shown: Observation[],
  people: People
) {
  if (shown.length === 0) {
    return [];
  }
  const need = shown.filter(
    (o) =>
      (typeof o.speakerFrom !== "string" || o.speakerFrom === "") &&
      o.speaker !== OWNER &&
      !o.speaker.startsWith(UNKNOWN)
  );
  const units = readUnitsFor(
    need.map((o) => o.unit),
    need.map((o) => o.date)
  );
  return aboutNow(
    shown,
    await readUnresolvedPeople(),
    directoryPartiesOf(people.truth),
    people.inferred,
    people.contacts,
    people,
    chatHandles(units)
  );
}

/** The people, organizations and projects `said` sounds like, their names alone, nearest first; none that `isHidden`. */
export function namesOnFileHeardAs(
  said: string,
  people: People,
  isHidden: (ref: string) => boolean
): string[] {
  const known = [
    ...nameable(people).filter((p) => !isHidden(`person:${p.id}`)),
    ...people.truth.projects.map((p) => ({ aliases: [], name: p.name })),
  ];
  return namesHeardAs(said, known).map((p) => p.name);
}
