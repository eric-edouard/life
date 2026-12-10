import { normalize } from "../identity/unit-names";
import { clip } from "../units/units";

/** Whether a text holds every word of `query`, case and accents ignored; a query with no word holds nothing. */
export const holdsAll = (query: string) => {
  const words = queryWords(query);
  return (text: string) => {
    const t = normalize(text);
    return words.length > 0 && words.every((w) => t.includes(w));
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
