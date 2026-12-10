import { join } from "node:path";
import { clock } from "../../core/clock";
import { keptReader } from "../../core/file-read-cache";
import { appendJsonl, rowsOf } from "../../core/jsonl";
import { Correction, WritableCorrection } from "../../records/correction";
import type { Episode } from "../../records/episode";
import { FactCheck, isEndingDecision } from "../../records/fact-check";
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

/** His latest answers as the corrections they read as (`ANSWERS`), his note with them: an undo or a later answer lifts one. */
export const answeredFactCheckCorrections = (
  latest: Map<string, FactCheckAnswer>,
  endingChecks: ReadonlySet<string> = new Set()
): Correction[] =>
  [...latest.values()].flatMap(({ answer, at, note, ref }) => {
    const kind =
      answer &&
      (endingChecks.has(ref)
        ? ENDING_ANSWERS[answer]
        : ANSWERS[answer].correction);
    return kind
      ? [
          {
            at,
            kind,
            note: `rated ${answer}${note ? `: ${note}` : ""}`,
            observations: [ref],
            schemaVersion: 1,
          } as Correction,
        ]
      : [];
  });

/** Corrections from his answers to the fact checks (`answeredFactCheckCorrections`), read incrementally. */
export const readAnsweredCorrections = (): Correction[] => {
  const answers = readFactCheckAnswers();
  if (answers.size === 0) {
    return [];
  }
  const endings = readFactChecks().flatMap((s) =>
    isEndingDecision(s) ? [s.ref] : []
  );
  return answeredFactCheckCorrections(answers, new Set(endings));
};

/** What the owner said: memory/corrections.jsonl, then his answers to the fact checks (`readAnsweredCorrections`). */
export const readCorrections = (): Correction[] => [
  ...rowsOf(CORRECTIONS, Correction),
  ...readAnsweredCorrections(),
];

/** Every deletion as the reads apply them, worked out once per process and again only once corrections.jsonl changed. */
const deletionsIn = (path: string) => deletionsOf(rowsOf(path, Correction));

const keptDeletions = keptReader(deletionsIn);

export const deletionsNow = (path = CORRECTIONS) => keptDeletions(path);

/**
 * When the owner last said each unit was read wrong: a `reread` of it, or a `wrong` on an episode of `episodes` it stands
 * on (its day is read again, with his note, `earlierFor`). Episodes and extraction read it again if they read it before.
 */
export const rereadAt = (corrections: Correction[], episodes: Episode[]) => {
  const unitsOf = Map.groupBy(episodes, (m) => m.id);
  return new Map(
    corrections.flatMap((c) => {
      if (c.kind === "reread") {
        return c.units.map((unit) => [unit, c.at] as const);
      }
      if (c.kind !== "wrong") {
        return [];
      }
      return c.observations.flatMap((id) =>
        (unitsOf.get(id) ?? []).flatMap((m) =>
          m.units.map((unit) => [unit, c.at] as const)
        )
      );
    })
  );
};

/** Whether the owner said `unit` was read wrong after a reading of it at `at` (`rereadAt`): episodes and extraction alike. */
export const isRereadSince = (
  rereads: Map<string, string>,
  unit: string,
  at: string
) => {
  const since = rereads.get(unit);
  return !!since && Date.parse(since) > Date.parse(at);
};

/** A correction that hides observations (`wrong`, `not-important`): everywhere, or on its `page` only. */
export const hides = (c: Correction) =>
  c.kind === "wrong" || c.kind === "not-important" ? c : null;

type Hider = NonNullable<ReturnType<typeof hides>>;

// ponytail: keyed by the list itself, so a list must not change after it is read (none does).
const hidersOf = new WeakMap<Correction[], Map<string, readonly Hider[]>>();

/** The owner's corrections hiding `id`, in his order: everywhere (no page), or on a page. Indexed once per list. */
export const hiding = (corrections: Correction[], id: string) => {
  let index = hidersOf.get(corrections);
  if (!index) {
    index = new Map();
    for (const h of corrections.flatMap((c) => hides(c) ?? [])) {
      for (const o of new Set(h.observations)) {
        index.set(o, [...(index.get(o) ?? []), h]);
      }
    }
    hidersOf.set(corrections, index);
  }
  return index.get(id) ?? [];
};

/** Stamps and checks what the owner said (the CLI's `correct` and the connector's) and appends it; throws when invalid. */
export async function recordCorrection(said: unknown) {
  const correction = WritableCorrection.parse({
    ...(said as object),
    at: clock().toISOString(),
    schemaVersion: 1,
  });
  await appendJsonl(CORRECTIONS, WritableCorrection, [correction]);
  return correction;
}

/** The fact checks as he was shown them: every one, in the order written (the old ones drawn at night, an ending check with his answer). */
export const readFactChecks = () => readAppendedList(FACT_CHECKS, FactCheck);

/** The fact checks he answered, as the eval's facts: true or false as `ANSWERS` says (skip and partly left out); episodes' too. */
export function answeredFactChecks() {
  const answers = readFactCheckAnswers();
  return readFactChecks().flatMap((s) => {
    const answer = isEndingDecision(s) ? null : answers.get(s.ref)?.answer;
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
