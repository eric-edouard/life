import { join } from "node:path";

import { linesOf } from "../../core/file-lines";
import { keptReader } from "../../core/file-read-cache";
import { filesIn } from "../../core/files";
import type { Correction } from "../../records/correction";
import { Extracted } from "../../records/extracted";
import { Observation } from "../../records/observation";
import { Supersession } from "../../records/supersession";
import type {
  ObservationStatusInputs,
  Origin,
} from "../corrections/status-folds";
import { statusInputsOf } from "../corrections/status-folds";
import { readAppendedList } from "../store/appended-reads";
import { EXTRACTED, OBSERVATIONS, SUPERSESSIONS } from "../store/memory-paths";
import { readLiveUnits } from "../units/read-units";

const originsIn = keptReader((path): Origin[] =>
  linesOf(path).flatMap((line, n) => {
    if (!line) {
      return [];
    }
    const { id, madeBy, source, unit } = Observation.parse(JSON.parse(line));
    return [
      {
        id,
        madeBy: { run: madeBy.run, unitHash: madeBy.unitHash },
        n,
        source,
        unit,
      },
    ];
  })
);

/** Each observation month's origins, by its file name: a month is read again only once it changed (`keptReader`). */
export const readOrigins = async () =>
  new Map(
    (await filesIn(OBSERVATIONS)).map((m) => [
      m,
      originsIn(join(OBSERVATIONS, m)),
    ])
  );

/**
 * The extraction, unit and supersession ledgers (with what his `outdated` corrections retire after them), with the
 * corrections (and the observations, else their origins) the caller already holds.
 */
export async function readObservationStatusInputs(
  corrections: Correction[],
  read?: Promise<Observation[]>
): Promise<ObservationStatusInputs> {
  const [live, origins] = await Promise.all([
    readLiveUnits(),
    read ?? readOrigins().then((months) => [...months.values()].flat()),
  ]);
  // Append-only files, read once per process then their new lines: callers never mutate the rows.
  return statusInputsOf({
    corrections,
    extracted: readAppendedList(EXTRACTED, Extracted),
    live,
    origins,
    supersessions: readAppendedList(SUPERSESSIONS, Supersession),
  });
}
