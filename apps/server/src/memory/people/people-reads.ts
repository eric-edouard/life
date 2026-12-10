import type { Observation } from "../../records/observation";
import { directoryPartiesOf, OWNER } from "../identity/read-truth";
import type { PeopleReads } from "../index/memory-reads";
import { readUnitsFor } from "../units/read-units";
import { UNKNOWN } from "../units/units";
import type { People, Shown } from "./read-people";
import { aboutNow, readUnresolvedPeople } from "./read-people";
import { chatHandles } from "./who";

// Observations as people read them today: the shown ones with who they are about now (`aboutNow`), and the indexed
// readers' view of the people fold (`PeopleReads`), which the index (below people) is given by its callers.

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
      !o.speakerFrom && o.speaker !== OWNER && !o.speaker.startsWith(UNKNOWN)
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
