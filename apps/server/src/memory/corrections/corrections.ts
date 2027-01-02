import { join } from "node:path";

import { keptOver, keptReader } from "../../core/file-read-cache";
import { readChangeStamp } from "../../core/file-stamp";
import { rowsOf } from "../../core/jsonl";
import { Correction } from "../../records/correction";
import type { Episode } from "../../records/episode";
import { FactCheck, isEndingFactCheck } from "../../records/fact-check";
import { FactCheckAnswer } from "../../records/fact-check-answer";
import { MemoryLabel } from "../../records/memory-label";
import {
  latestBy,
  readAppendedLatest,
  readAppendedList,
} from "../store/appended-reads";
import {
  CORRECTIONS,
  FACT_CHECK_ANSWERS,
  FACT_CHECKS,
  MEMORY,
} from "../store/memory-paths";
import { deletionsOf } from "./deletions";

const LABELS = join(MEMORY, "labels.jsonl");

/** The owner's answers to the fact checks: the latest for each memory line (null: taken back). */
export const readFactCheckAnswers = () =>
  readAppendedLatest(FACT_CHECK_ANSWERS, FactCheckAnswer, (r) => r.ref);

/**
 * What each answer means, decided here only: the correction it reads as (false and partly hide the memory line as wrong,
 * outdated retires it as history), and what it says to the eval (`fact`: true, false, or null to leave it out).
 */
const ANSWERS: Record<
  NonNullable<FactCheckAnswer["answer"]>,
  { correction: "wrong" | "outdated" | null; fact: boolean | null }
> = {
  false: { correction: "wrong", fact: false },
  outdated: { correction: "outdated", fact: true },
  partly: { correction: "wrong", fact: null },
  skip: { correction: null, fact: null },
  true: { correction: null, fact: true },
};

/** What his answer to an ending check reads as: right (or outdated) is his word the open step is done; wrong only removes the link (`endingsNow`); partly and skip say nothing. */
const ENDING_ANSWERS: Record<
  NonNullable<FactCheckAnswer["answer"]>,
  "outdated" | null
> = {
  false: null,
  outdated: "outdated",
  partly: null,
  skip: null,
  true: "outdated",
};

/**
 * The correction one answer reads as (`ANSWERS`; an ending check's `ENDING_ANSWERS`), his note with it; none for true,
 * skip, an undo (null), or partly/false on an ending check. The one mapping: the fold and the paged reader both use it.
 */
export const correctionOfAnswer = (
  { answer, at, note, ref }: FactCheckAnswer,
  isEnding: boolean
): Correction | undefined => {
  const kind =
    answer && (isEnding ? ENDING_ANSWERS[answer] : ANSWERS[answer].correction);
  return kind
    ? {
        at,
        kind,
        note: `rated ${answer}${typeof note === "string" && note !== "" ? `: ${note}` : ""}`,
        observations: [ref],
        schemaVersion: 1,
      }
    : undefined;
};

/** His latest answers as the corrections they read as (`correctionOfAnswer`): an undo or a later answer lifts one. */
export const answeredFactCheckCorrections = (
  latest: Map<string, FactCheckAnswer>,
  endingChecks: ReadonlySet<string> = new Set()
): Correction[] =>
  [...latest.values()].flatMap(
    (a) => correctionOfAnswer(a, endingChecks.has(a.ref)) ?? []
  );

/** Corrections from his answers to the fact checks (`answeredFactCheckCorrections`), read incrementally. */
export const readAnsweredCorrections = (): Correction[] => {
  const answers = readFactCheckAnswers();
  if (answers.size === 0) {
    return [];
  }
  const endings = readFactChecks().flatMap((s) =>
    isEndingFactCheck(s) ? [s.ref] : []
  );
  return answeredFactCheckCorrections(answers, new Set(endings));
};

const keptCorrections = keptOver(
  () => readChangeStamp([CORRECTIONS, FACT_CHECKS, FACT_CHECK_ANSWERS]),
  (): Correction[] => [
    ...rowsOf(CORRECTIONS, Correction),
    ...readAnsweredCorrections(),
  ],
  4
);

/** What the owner said: memory/corrections.jsonl, then his answers to the fact checks (`readAnsweredCorrections`), kept until any of them moves. */
export const readCorrections = (): Correction[] => [...keptCorrections()];

/** The fields of a correction that are no part of what it is about (a deletion's cuts are listed by their refs). */
export const CORRECTION_NON_REF_FIELDS: ReadonlySet<string> = new Set([
  "at",
  "cuts",
  "kind",
  "note",
  "oldHashes",
  "said",
  "schemaVersion",
  "shown",
  "withSources",
]);

const itemsOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);

/** The refs and ids a correction is about, by the values of its fields (its words aside), a deletion's cut refs with them. */
export const refsOfCorrection = (c: Correction) => [
  ...Object.entries(c)
    .filter(([k]) => !CORRECTION_NON_REF_FIELDS.has(k))
    .flatMap(([, v]) => itemsOf(v))
    .filter((v): v is string => typeof v === "string"),
  ...(c.kind === "deleted" ? c.cuts.map((cut) => cut.ref) : []),
];

/** Every deletion as the reads apply them, worked out once per process and again only once corrections.jsonl changed. */
const deletionsIn = (path: string) => deletionsOf(rowsOf(path, Correction));

const keptDeletions = keptReader(deletionsIn);

export const deletionsNow = (path = CORRECTIONS) => keptDeletions(path);

/** Whether he deleted something at or after `since`. */
export const hasDeletedSince = (since: Date) => {
  const last = readCorrections().findLast((c) => c.kind === "deleted");
  return last !== undefined && Date.parse(last.at) >= since.getTime();
};

/**
 * Refuses a write resting on words read before `since` (an instant) when he deleted something meanwhile: the words could
 * be among them, and a deletion hides only what was already stored. The next run reads again without them.
 */
export const refuseIfDeletedSince = (since: Date) => {
  if (hasDeletedSince(since)) {
    throw new Error("something was deleted during the call: read again");
  }
};

/** Refuses a write that keeps earlier wording when he corrected anything since `since`: the kept line could be what he corrected. */
export const refuseIfCorrectedSince = (since: Date) => {
  if (readCorrections().some((c) => Date.parse(c.at) >= since.getTime())) {
    throw new Error("something was corrected during the call: read again");
  }
};

/**
 * When the owner last said each unit was read wrong: a `reread` of it, or a `wrong` on an episode of `episodes` it stands
 * on (its day is read again, with his note, `earlierFor`). Episodes and extraction read it again if they read it before.
 */
export const rereadAt = (corrections: Correction[], episodes: Episode[]) => {
  const unitsOf = Map.groupBy(episodes, (m) => m.id);
  const latest = new Map<string, string>();
  const keep = (unit: string, at: string) => {
    const prev = latest.get(unit);
    if (prev === undefined || Date.parse(at) > Date.parse(prev)) {
      latest.set(unit, at);
    }
  };
  for (const c of corrections) {
    if (c.kind === "reread") {
      for (const unit of c.units) {
        keep(unit, c.at);
      }
    } else if (c.kind === "wrong") {
      for (const id of c.observations) {
        for (const m of unitsOf.get(id) ?? []) {
          for (const unit of m.units) {
            keep(unit, c.at);
          }
        }
      }
    }
  }
  return latest;
};

/** Whether the owner said `unit` was read wrong after a reading of it at `at` (`rereadAt`): episodes and extraction alike. */
export const isRereadSince = (
  rereads: Map<string, string>,
  unit: string,
  at: string
) => {
  const since = rereads.get(unit);
  return (
    typeof since === "string" &&
    since !== "" &&
    Date.parse(since) > Date.parse(at)
  );
};

/** The fact checks as he was shown them: every one, in the order written (the old ones drawn at night, an ending check with his answer). */
export const readFactChecks = () => readAppendedList(FACT_CHECKS, FactCheck);

/** The fact checks he answered, as the eval's facts: true or false as `ANSWERS` says (skip and partly left out); episodes' too. */
export function answeredFactChecks() {
  const answers = readFactCheckAnswers();
  return readFactChecks().flatMap((s) => {
    const answer = isEndingFactCheck(s) ? null : answers.get(s.ref)?.answer;
    const fact = answer ? ANSWERS[answer].fact : null;
    return answer && fact !== null
      ? [
          {
            date: s.date,
            fact: s.text,
            id: s.ref,
            // An episode has no closed state.
            outdated:
              ANSWERS[answer].correction === "outdated" && s.kind !== "episode",
            true: fact,
            units: s.units,
          },
        ]
      : [];
  });
}

/** The owner's labels: the latest one for each unit wins. */
export const readLabels = () => [
  ...latestBy(rowsOf(LABELS, MemoryLabel), (l) => l.unitId).values(),
];

export { isCitedOnlyByFrozen, latestReading } from "./status-folds";

export type { Reader } from "./visibility";
