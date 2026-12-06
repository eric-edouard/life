// A model's prose held to its prompt's word cap, in code (the prompts audit, 6 Dec 2026).

const WHITESPACE = /\s+/;
/** `s` cut to its sentences that fit `max` words; a first sentence over it, cut at a word with an ellipsis. */
export const clipWords = (s: string, max: number) => {
  const words = s.split(WHITESPACE).filter(Boolean);
  if (words.length <= max) {
    return s;
  }
  const head = words.slice(0, max).join(" ");
  const end = Math.max(head.lastIndexOf(". "), head.lastIndexOf(".\n"));
  return end > 0 ? head.slice(0, end + 1) : `${head}…`;
};
