import { join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import { Extracted } from "../../records/extracted";
import { Observation } from "../../records/observation";
import { Supersession } from "../../records/supersession";
import { Unresolved } from "../../records/unresolved";
import {
  EXTRACTED,
  OBSERVATIONS,
  SUPERSESSIONS,
  UNRESOLVED,
} from "../store/memory-paths";

/** What extraction read, in the order it is written: facts by month, the facts they retire, then the units read and their unknown names. */
export interface Reading {
  extracted?: Extracted[];
  observations?: Observation[];
  retired?: Supersession[];
  unresolved?: Unresolved[];
}

/**
 * The one writer of extraction's four files (the run holds the lock): each part one synchronous append, in this order, so
 * a unit's `extracted` line, written last, marks it read only once its facts are down.
 */
export function recordReading({
  extracted = [],
  observations = [],
  retired = [],
  unresolved = [],
}: Reading) {
  for (const [month, obs] of Map.groupBy(observations, (o) =>
    o.date.slice(0, 7)
  )) {
    appendJsonl(join(OBSERVATIONS, `${month}.jsonl`), Observation, obs);
  }
  appendJsonl(SUPERSESSIONS, Supersession, retired);
  appendJsonl(EXTRACTED, Extracted, extracted);
  appendJsonl(UNRESOLVED, Unresolved, unresolved);
}
