import { appendJsonl } from "../../core/jsonl";
import type { Unit } from "../../records/unit";
import { Verdict } from "../../records/verdict";
import { readAppendedLatest } from "../store/appended-reads";
import { VERDICTS } from "../store/memory-paths";

/** Verdicts by unit and content: the latest line for each (unit, hash) wins. */
export type Verdicts = ReadonlyMap<string, Verdict>;

export const verdictKey = (unit: string, hash: string) => `${unit}|${hash}`;

export const readVerdicts = (): Verdicts =>
  readAppendedLatest(VERDICTS, Verdict, (v) => verdictKey(v.unit, v.hash));

export const appendVerdicts = (list: Verdict[]) =>
  appendJsonl(VERDICTS, Verdict, list);

/**
 * The one way to ask what the verdicts made of a unit: the verdict on its current content, or undefined when it has none
 * (not judged yet, judged on older content, or dropped by a code rule).
 */
export const verdictOf = (verdicts: Verdicts, u: Unit) =>
  u.drop ? undefined : verdicts.get(verdictKey(u.id, u.hash));
