import { sliceWellFormedOf } from "../../core/clip-words";
import { nameKey } from "../identity/unit-names";

// A result's words as one row shows them: one line, cut to its room, from where his words stand.

const SPACE = /\s+/g;
const WORD = /[\p{L}\p{M}\p{N}]+/gu;
/** Every character but the ASCII ones, whose case alone is to fold. */
const BEYOND_ASCII = /[^\0-\u007F]/gu;
const LEAD = 24;

const flatOf = (text: string) =>
  text.normalize("NFC").replace(SPACE, " ").trim();

/** `text` on one line, cut to `max`. */
export const clipFlat = (text: string, max: number) => {
  const flat = flatOf(text);
  return flat.length > max
    ? `${sliceWellFormedOf(flat, max - 1).trimEnd()}…`
    : flat;
};

/** `flat` as `nameKey` compares it, each character at the place it stood. */
const foldedInPlace = (flat: string) =>
  flat
    .replace(BEYOND_ASCII, (c) => {
      const folded = nameKey(c);
      return folded.length === c.length ? folded : c;
    })
    .toLowerCase();

/** `text` cut to `max`, from a few words before the first word of `query` when that stands past where a row ends. */
export const excerptOf = (text: string, query: string, max: number) => {
  const flat = flatOf(text);
  const words = foldedInPlace(flatOf(query)).match(WORD) ?? [];
  const folded = foldedInPlace(flat);
  // Where a word of the text starts with one of his; else inside one (a script without spaces).
  const at =
    [...folded.matchAll(WORD)].find((m) =>
      words.some((w) => m[0].startsWith(w))
    )?.index ??
    Math.min(...words.map((w) => folded.indexOf(w)).filter((i) => i !== -1));
  if (!Number.isFinite(at) || at <= LEAD * 2) {
    return clipFlat(flat, max);
  }
  const space = flat.indexOf(" ", at - LEAD);
  const from = space !== -1 && space < at ? space + 1 : at;
  return `…${clipFlat(flat.slice(from), max - 1)}`;
};
