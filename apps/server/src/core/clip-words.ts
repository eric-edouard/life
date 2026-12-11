// A model's prose held to its prompt's word cap, in code (the prompts audit, 6 Dec 2026).

const WHITESPACE = /\s+/;
const WORD = /[\p{L}\p{N}]/u;
const HIGH_SURROGATE_MIN = 0xd8_00;
const HIGH_SURROGATE_MAX = 0xdb_ff;

/** `s.slice(0, end)` without splitting a UTF-16 surrogate pair, with any lone surrogate replaced so JSON stays valid UTF-8. */
export const sliceWellFormedOf = (s: string, end: number): string => {
  let cut = end;
  if (cut > 0 && cut < s.length) {
    const last = s.charCodeAt(cut - 1);
    if (last >= HIGH_SURROGATE_MIN && last <= HIGH_SURROGATE_MAX) {
      cut -= 1;
    }
  }
  return s.slice(0, cut).toWellFormed();
};

/** `word` as a pattern that matches it only whole: never inside a longer word ("Sam" in "Samples"). */
export const wholeWordOf = (word: string, flags = "u") =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${RegExp.escape(word)}(?![\\p{L}\\p{N}])`,
    flags
  );

/** Words a reader sees in `s`, the one count every word cap uses: bare punctuation does not count. */
export const wordCountOf = (s: string) =>
  s.split(WHITESPACE).filter((w) => WORD.test(w)).length;

/** `s` cut to its sentences that fit `max` words; a first sentence over it, cut at a word with an ellipsis. */
export const clipWords = (s: string, max: number) => {
  if (wordCountOf(s) <= max) {
    return s;
  }
  const head = s.split(WHITESPACE).filter(Boolean).slice(0, max).join(" ");
  const end = Math.max(head.lastIndexOf(". "), head.lastIndexOf(".\n"));
  return end > 0 ? head.slice(0, end + 1) : `${head}…`;
};
