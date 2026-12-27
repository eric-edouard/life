import { nameKey, normalize } from "../identity/unit-names";
import { clip } from "../units/units";

/** Whether a text holds every word of `query`, case and accents ignored; a query with no word holds nothing. */
export const holdsAll = (query: string) => {
  const words = queryWords(query);
  return (text: string) => {
    const t = normalize(text);
    return words.length > 0 && words.every((w) => t.includes(w));
  };
};

const UNSPACED = /[\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/;

/** Whether `word` is of a script written without spaces between words: it starts anywhere. */
export const isUnspaced = (word: string) => UNSPACED.test(word);

/**
 * Whether every word of `query` starts a word of a text, case and accents ignored: what he types finds "lease" by "lea",
 * and never "please" by "lease". A query with no word finds nothing.
 */
export const startsWords = (query: string) => {
  const words = nameKey(query).split(" ").filter(Boolean);
  return (text: string) => {
    const t = ` ${nameKey(text)}`;
    return (
      words.length > 0 &&
      words.every((w) => t.includes(isUnspaced(w) ? w : ` ${w}`))
    );
  };
};

const queryWords = (query: string) =>
  normalize(query).split(" ").filter(Boolean);

/** `text` cut to `max`; a longer one keeps only its lines holding a word of `query` (all of them when none does). */
export function focus(text: string, query: string, max: number) {
  if (text.length <= max) {
    return text;
  }
  const words = queryWords(query);
  const held = text
    .split("\n")
    .filter((l) => words.some((w) => normalize(l).includes(w)));
  return clip(held.join("\n") || text, max);
}
