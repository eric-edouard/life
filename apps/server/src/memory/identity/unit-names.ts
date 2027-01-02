import { withoutMarks } from "../../core/fold-text";

const NON_ALNUM = /[^a-z0-9]+/g;

/**
 * Lower case, no accents, Latin letters and digits only: the recipe of stored text and ids (observation ids, entry ids,
 * slugs, topic tags), never to change. Names are compared with `nameKey`.
 */
export const normalize = (s: string) =>
  withoutMarks(s).toLowerCase().replace(NON_ALNUM, " ").trim();

// Latin accents and variation selectors (the emoji "❤️" is two characters): dropped; other scripts' marks tell words apart.
const DROPPED_MARKS = /[\u0300-\u036F\uFE00-\uFE0F]/g;
const NOT_NAME = /[^\p{L}\p{N}\p{M}]+/gu;

/**
 * How a person's or a project's name is compared, computed fresh on both sides: lower case, Latin accents removed,
 * letters, digits and marks of every script kept. Never an id, and stored only in the passages' search column, which is rebuilt when
 * this changes (`SEARCH_TEXT_VERSION`): ids and other stored text use `normalize`.
 */
export const nameKey = (s: string) =>
  s
    .normalize("NFD")
    .replace(DROPPED_MARKS, "")
    .toLowerCase()
    .replace(NOT_NAME, " ")
    .trim();

/** Whether `text` holds one of `names` as a whole word run (never inside a longer word; accents and case never matter); an empty name matches nothing. */
export const holdsName = (
  text: string,
  names: readonly (string | undefined)[]
) =>
  names.some((n) => {
    if (typeof n !== "string" || n === "") {
      return false;
    }
    const key = nameKey(n);
    return key !== "" && ` ${nameKey(text)} `.includes(` ${key} `);
  });
