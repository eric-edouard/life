import type { Database } from "bun:sqlite";

import { nameKey } from "../identity/unit-names";
import { withMemoryStoreRead } from "../index/memory-store";
import { isUnspaced } from "./text-match";

// What he most likely meant by words his memory never holds: "leese" is "lease". Only a word nothing starts with is ever
// respelled, by the closest one his memory does hold, so a real word never brings its neighbours.

/** A shorter word has too many neighbours to guess among. */
const SHORTEST = 4;
/** From this length a word may be two letters off. */
const LONG = 8;
/** A word in fewer observations and units than this may be a misspelling itself. */
const HELD_IN = 3;
const LAST = "\u{10FFFF}";
const LETTERS = /^\p{L}+$/u;

interface HeldWord {
  term: string;
  /** How many observations and units hold it. */
  texts: number;
}

/**
 * How many letters off `word` is (one dropped, added, changed, or two swapped) from the start of `term` it is closest to,
 * and how long that start is: the whole of `term` when it is as close as any.
 */
function closestStart(word: string, term: string) {
  let before: number[] = [];
  let last = Array.from({ length: term.length + 1 }, (_, j) => j);
  for (let i = 1; i <= word.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= term.length; j += 1) {
      const isSame = word[i - 1] === term[j - 1];
      let off = Math.min(
        (last[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        (last[j - 1] ?? 0) + (isSame ? 0 : 1)
      );
      if (
        i > 1 &&
        j > 1 &&
        word[i - 1] === term[j - 2] &&
        word[i - 2] === term[j - 1]
      ) {
        off = Math.min(off, (before[j - 2] ?? 0) + 1);
      }
      row.push(off);
    }
    [before, last] = [last, row];
  }
  const off = Math.min(...last);
  return { length: last.lastIndexOf(off), off };
}

/**
 * `word` as `held`, the words with its first letter, spells it: the closest, a whole word before the start of a longer
 * one, then the most used. Undefined when none is close.
 */
export function respelled(word: string, held: readonly HeldWord[]) {
  const reach = word.length < LONG ? 1 : 2;
  const starts = new Map<string, { off: number; texts: number }>();
  for (const { term, texts } of held) {
    if (term.length >= word.length - reach) {
      const { length, off } = closestStart(
        word,
        term.slice(0, word.length + reach + 1)
      );
      if (off <= reach) {
        const start = term.slice(0, length);
        const cost = off + (start === term ? 0 : 0.5);
        const known = starts.get(start);
        starts.set(start, {
          off: Math.min(cost, known?.off ?? cost),
          texts: texts + (known?.texts ?? 0),
        });
      }
    }
  }
  return [...starts]
    .filter(([, { texts }]) => texts >= HELD_IN)
    .toSorted(([, a], [, b]) => a.off - b.off || b.texts - a.texts)[0]?.[0];
}

const wordsHeldIn = (db: Database) => {
  db.run(`create virtual table temp.held_in_observations using fts5vocab(main, search, row);
    create virtual table temp.held_in_units using fts5vocab(main, unit_search, row)`);
  const read = db.query<HeldWord, [string, string, string, string]>(
    `select term, sum(doc) as texts from (
       select term, doc from temp.held_in_observations where term >= ? and term < ?
       union all select term, doc from temp.held_in_units where term >= ? and term < ?) group by term`
  );
  return (start: string) =>
    read.all(start, `${start}${LAST}`, start, `${start}${LAST}`);
};

/** `query` with each word his memory doesn't hold spelled as it does; undefined when there is nothing to respell. */
export function readRespelling(
  query: string,
  path?: string
): string | undefined {
  const words = nameKey(query).split(" ").filter(Boolean);
  const isUnsure = (w: string) =>
    w.length >= SHORTEST && LETTERS.test(w) && !isUnspaced(w);
  if (!words.some(isUnsure)) {
    return undefined;
  }
  return withMemoryStoreRead(
    (db) => {
      const held = wordsHeldIn(db);
      const spelled = words.map((w) => {
        if (
          !isUnsure(w) ||
          held(w).reduce((sum, { texts }) => sum + texts, 0) >= HELD_IN
        ) {
          return w;
        }
        return respelled(w, held(w.slice(0, 1))) ?? w;
      });
      return spelled.some((w, i) => w !== words[i])
        ? spelled.join(" ")
        : undefined;
    },
    { busyMs: 0, path }
  );
}
