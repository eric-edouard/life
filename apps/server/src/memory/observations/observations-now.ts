import { join } from "node:path";

import { filesIn } from "../../core/files";
import { Observation } from "../../records/observation";
import { shownOf } from "../corrections/status-folds";
import { projectObservationsNow } from "../people/people-reads";
import type { People } from "../people/read-people";
import { readAppendedList } from "../store/appended-reads";
import { OBSERVATIONS } from "../store/memory-paths";
import { readObservationStatusInputs } from "./observation-status";

/** Every observation, oldest month first (append-only files, read once per process, then their new lines: never mutate a row). */
const readObservations = async () =>
  (await filesIn(OBSERVATIONS)).flatMap((n) =>
    readAppendedList(join(OBSERVATIONS, n), Observation)
  );

/** Every observation as it stands now: a whole-history read, left for `matters.ts` alone until B-MATTERS reads by id (#3005). */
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
