import type { Observation } from "../records/observation";
import {
  readObservationStatusInputs,
  readObservations,
  shownOf,
} from "./observation-status";
import { readUnresolvedPeople } from "./read-people";
import { directoryPartiesOf, OWNER } from "./read-truth";
import { readUnitsFor } from "./read-units";
import { UNKNOWN } from "./units";
import { aboutNow, chatHandles, type People } from "./who";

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

export async function observationsNow(people: People) {
  const read = readObservations();
  const [all, statusInputs] = await Promise.all([
    read,
    readObservationStatusInputs(people.corrections, read),
  ]);
  const shown = shownOf(all, statusInputs);
  const observations = await projectObservationsNow(shown, people);
  return { all, observations, statusInputs };
}
