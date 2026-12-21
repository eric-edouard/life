const SPACES = /\s+/u;
const NON_WORD = /\W+/g;
/** One wake word as the voice server may write it: its words, with any spaces or punctuation between them. */
const phrase = (w: string) =>
  w
    .trim()
    .split(SPACES)
    .map(RegExp.escape)
    .join(String.raw`\W+`);
/**
 * "hey" as the voice server writes it, then the spaces and punctuation after it: "Hej" on 21 Oct (audit 4), "Hay" on 19 Dec
 * (live audit), never the end of a longer word.
 */
const GREETING_WORD = String.raw`\b(?:hey|hej|hei|hé|hay|ey)`;
const GREETING = String.raw`${GREETING_WORD}\W+`;
/** Trailing greeting at the end of a turn (when a wake clip or diarization splits "Hey" and "Life" across turns). */
export const TRAILING_GREETING = new RegExp(
  String.raw`${GREETING_WORD}\W*$`,
  "i"
);
/** Life's wake ("hey Life"); "live" is how the voice server wrote it on 21 Oct (audit 4): a mishearing, low confidence. */
const LIFE_WAKE = { misheard: ["live"], wake: ["life"] };
/** Leading Life name at the start of the next turn after a trailing greeting. */
export const LEADING_NAME = new RegExp(
  String.raw`^\W*(?:${LIFE_WAKE.wake.map(phrase).join("|")})\b`,
  "i"
);
/** A wake word as heard, compared: lower case, one space between words. */
const asHeard = (w: string) => w.toLowerCase().replace(NON_WORD, " ").trim();
const NAMES: Readonly<Record<string, true>> = Object.fromEntries(
  LIFE_WAKE.wake.map((w) => [asHeard(w), true] as const)
);
/** A greeting then Life's name or a mishearing of it, whatever the case. */
const WAKE = new RegExp(
  String.raw`${GREETING}(${[...LIFE_WAKE.wake, ...LIFE_WAKE.misheard].map(phrase).join("|")})\b`,
  "i"
);
/** Life's wake: the pattern, and whether a wake word is its name, not a mishearing (a misheard one wakes only on his own turn, as `low`). */
export const wakes = () => ({
  isName: (word: string) => Object.hasOwn(NAMES, asHeard(word)),
  wake: WAKE,
});

const sentences = new Intl.Segmenter("und", { granularity: "sentence" });
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/**
 * Strips all text before the first explicit Life wake greeting (`isName`) and withholds bare,
 * clipped, or absent greetings so pre-wake words never leak into live previews or submissions.
 */
export function wakeAnchoredTextOf(words: string): string | null {
  for (const match of words.matchAll(new RegExp(WAKE.source, "gi"))) {
    const name = match[1];
    if (name === undefined || !wakes().isName(name)) continue;
    if (!LETTER_OR_DIGIT.test(words.slice(match.index + match[0].length))) {
      return null;
    }
    return words.slice(match.index).trim();
  }
  return null;
}

/** A verbatim excerpt for a confirmed wake. Sentence breaks are display hints only.
 * Keep context, negations and later requests intact for judgment, never for a separate dispatch. */
export function wakePartsOf(words: string) {
  const match = WAKE.exec(words);
  if (match?.[1] === undefined || !wakes().isName(match[1])) return undefined;
  const start = match.index;
  const capture = words.slice(start);
  for (const { index, segment } of sentences.segment(capture)) {
    const end = index + segment.trimEnd().length;
    if (!/[\p{L}\p{N}]/u.test(capture.slice(match[0].length, end))) continue;
    if (start === 0 && end === words.length) return undefined;
    return {
      before: words.slice(0, start),
      opening: capture.slice(0, end),
      following: capture.slice(end),
    };
  }
  return undefined;
}
