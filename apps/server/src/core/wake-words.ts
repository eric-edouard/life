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
/** Phonetic near-miss of "Hey" immediately before exact "Life" at a wake-marked turn onset (excludes possessives/determiners like "my", "real", "good", "the"). */
export const LEADING_WAKE_MARKED_PHONETIC_NAME = new RegExp(
  String.raw`^\W*(?:a|ay|aye|day|eh|kay|may|ok|okay|pay|play|say|stay|they|way)\W+(?:${LIFE_WAKE.wake.map(phrase).join("|")})\b`,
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
/** Every wake in a text. */
const WAKES = new RegExp(WAKE.source, "gi");
/** Life's wake: the pattern, and whether a wake word is its name, not a mishearing (a misheard one wakes only on his own turn, as `low`). */
export const wakes = () => ({
  isName: (word: string) => Object.hasOwn(NAMES, asHeard(word)),
  wake: WAKE,
});

const sentences = new Intl.Segmenter("und", { granularity: "sentence" });
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** Whether he asks something past the greeting: "Hey Life" said again, with nothing else, is no request. */
const hasRequest = (words: string) =>
  LETTER_OR_DIGIT.test(words.replace(WAKES, " "));

/**
 * Every greeting followed by Life's own name ("ey Life" counts) that has words asked after it, in order.
 */
export function anchoredWakesOf(
  words: string
): { end: number; start: number }[] {
  const found: { end: number; start: number }[] = [];
  for (const match of words.matchAll(WAKES)) {
    if (match[1] === undefined || !wakes().isName(match[1])) continue;
    const end = match.index + match[0].length;
    if (hasRequest(words.slice(end))) {
      found.push({ end, start: match.index });
    }
  }
  return found;
}

/**
 * The one rule for where a request starts: at the first greeting followed by Life's own name ("ey Life" counts). Said
 * again, "Hey Life" is part of that request. Undefined with no such greeting, or with nothing asked after it.
 */
export function anchoredWakeOf(
  words: string
): { end: number; start: number } | undefined {
  return anchoredWakesOf(words)[0];
}

/**
 * Strips all text before the wake that anchors his request and withholds bare or absent greetings,
 * so pre-wake words never leak into live previews or submissions.
 */
export function wakeAnchoredTextOf(words: string): string | null {
  const wake = anchoredWakeOf(words);
  return wake ? words.slice(wake.start).trim() : null;
}

/** A verbatim excerpt for a confirmed wake. Sentence breaks are display hints only.
 * Keep context, negations and later requests intact for judgment, never for a separate dispatch. */
export function wakePartsOf(words: string) {
  const wake = anchoredWakeOf(words);
  if (!wake) return undefined;
  const capture = words.slice(wake.start);
  for (const { index, segment } of sentences.segment(capture)) {
    const end = index + segment.trimEnd().length;
    if (!hasRequest(capture.slice(wake.end - wake.start, end))) continue;
    if (wake.start === 0 && end === words.length) return undefined;
    return {
      before: words.slice(0, wake.start),
      opening: capture.slice(0, end),
      following: capture.slice(end),
    };
  }
  return undefined;
}
