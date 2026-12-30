import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { Observation } from "../../records/observation";
import { directoryPartiesOf, OWNER } from "../identity/read-truth";
import type { PeopleReads } from "../index/memory-reads";
import {
  hiddenSubjectsOf,
  isPersonHidden,
  readChatMarksFileNow,
} from "../reads/hidden-visibility";
import { readUnitsFor } from "../units/read-units";
import { UNKNOWN } from "../units/units";
import { namesHeardAs } from "./names-heard";
import type { People, Shown } from "./read-people";
import {
  aboutNow,
  nameable,
  readPeople,
  readUnresolvedPeople,
} from "./read-people";
import { chatHandles } from "./who";

// Observations as people read them today: the shown ones with who they are about now (`aboutNow`), and the indexed
// readers' view of the people fold (`PeopleReads`), which the index (below people) is given by its callers. And the names
// one said aloud sounds like (`lookUpNameForVoice`).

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

/**
 * The people, organizations and projects `said` sounds like, their names alone, for a voice that heard it: in code, from
 * what is already in memory, so it answers before the voice draws breath. None he hid, and none when that can't be read.
 */
export async function lookUpNameForVoice(said: string): Promise<string[]> {
  const people = await readPeople();
  let marks;
  try {
    marks = readChatMarksFileNow({ mustRead: true });
  } catch (error) {
    log("live-voice.hidden-unreadable", errorOf(error));
    return [];
  }
  const hidden = hiddenSubjectsOf(marks, people.canon);
  const known = [
    ...nameable(people)
      .map((p) => ({ aliases: p.aliases, name: p.name, ref: `person:${p.id}` }))
      .filter((p) => !isPersonHidden(hidden, people.canon, p.ref)),
    ...people.truth.projects.map((p) => ({ aliases: [], name: p.name })),
  ];
  return [...new Set(namesHeardAs(said, known).map((p) => p.name))];
}
