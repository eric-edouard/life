import type { Observation } from "../../records/observation";
import { directoryPartiesOf, OWNER } from "../identity/read-truth";
import {
  aboutNow,
  type People,
  readUnresolvedPeople,
} from "../people/read-people";
import { chatHandles } from "../people/who";
import { readUnitsFor } from "../units/read-units";
import { UNKNOWN } from "../units/units";
import {
  readObservationStatusInputs,
  readObservations,
  shownOf,
} from "./observation-status";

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
