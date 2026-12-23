import { observationStatusOf } from "../corrections/status-folds";
import {
  readObservationIdsByWords,
  readObservationsByIds,
} from "../index/memory-reads";
import type { PeopleReads } from "../index/memory-reads";
import type { Source } from "../units/quote-check";

/** Facts shown per unit for the words they share with it, beside those about its people. */
const RELATED_MAX = 8;

/**
 * The earlier facts most like what `sources` say, whoever they are about: a mail names a booking, not whose it is, and the
 * fact that says so stands under its person, whom the mail never names (23 Dec 2026, another passenger's flight read as the
 * owner's). Only found here: what a fact means for these lines is the model's to judge.
 */
export async function readRelatedFacts(
  sources: readonly Source[],
  people: PeopleReads
) {
  const own = sources.map((s) => s.unit.id);
  const ids = sources.flatMap(({ lines, unit }) =>
    readObservationIdsByWords(lines.map((l) => l.text).join("\n"), {
      max: RELATED_MAX,
      notOfUnits: own,
      toDay: unit.date,
    })
  );
  if (ids.length === 0) {
    return [];
  }
  const { observations, statusInputs } = await readObservationsByIds(
    [...new Set(ids)],
    people
  );
  return observations.filter(
    (o) => observationStatusOf(o, statusInputs).state === "active"
  );
}
