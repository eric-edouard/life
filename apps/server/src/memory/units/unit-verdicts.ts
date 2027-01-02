import type { Unit } from "../../records/unit";
import { Verdict } from "../../records/verdict";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { isGone } from "../corrections/deletions";
import { readAppendedLatest } from "../store/appended-reads";
import { VERDICTS } from "../store/memory-paths";

/** Verdicts by unit and content: the latest line for each (unit, hash) wins. */
export type Verdicts = ReadonlyMap<string, Verdict>;

export const verdictKey = (unit: string, hash: string) => `${unit}|${hash}`;

/** Unfiltered verdicts cache: only for deciding whether a unit hash was already judged so deletions never re-trigger model calls. */
export const readVerdictsRaw = (): Verdicts =>
  readAppendedLatest(VERDICTS, Verdict, (v) => verdictKey(v.unit, v.hash));

export function readVerdicts(d: Deletions = deletionsNow()): Verdicts {
  const raw = readVerdictsRaw();
  if (d.refs.size === 0 && d.oldHashes.size === 0) {
    return raw;
  }
  const out = new Map<string, Verdict>();
  for (const [k, v] of raw) {
    if (!(isGone(v.unit, d) || d.oldHashes.has(v.hash))) {
      out.set(k, v);
    }
  }
  return out;
}

/**
 * The one way to ask what the verdicts made of a unit: the verdict on its current content, or undefined when it has none
 * (not judged yet, judged on older content, or dropped by a code rule). Filtering for deletions happens once in `readVerdicts`.
 */
export const verdictOf = (verdicts: Verdicts, u: Unit) =>
  typeof u.drop === "string" && u.drop !== ""
    ? undefined
    : verdicts.get(verdictKey(u.id, u.hash));
