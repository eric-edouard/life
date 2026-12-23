import type { ChatMessage } from "../../wire/chat-message";

// Whether he reads a message without help, told on this computer with no model call (`eld`, a word-shape table in plain
// JavaScript, so it answers the same on macOS and Windows). It only spares a call: what it can't tell the model judges.

/** `foreign` and `reads` are sure; `unsure` is a short or mixed text ("ok", "gracias"). */
export type Readability = "foreign" | "reads" | "unsure";

/** The languages the detector files under another's code. */
const DETECTED_AS: Record<string, string> = {
  fil: "tl",
  id: "ms",
  nb: "no",
  nn: "no",
};
/** How close one of his languages may score to the best one and still be it: Catalan and French tie on "salut ça va ?". */
const SAME_WITHIN = 0.05;
/** How far behind every language of his must be for the text to be surely none of them. */
const FOREIGN_FROM = 0.12;

/** What holds no language: links, addresses, tags, digits, punctuation and emoji. */
const NO_WORDS = /https?:\/\/\S+|\S+@\S+|[@#]\S+|[^\p{L}\p{M}'’\s]/gu;
const LETTER = /\p{L}/u;
const LATIN = /\p{Script=Latin}/u;
const SPACES = /\s+/;

/** The detector, read once per process at its first use (about 40 MB): only where he has set his languages. */
export async function loadReadability() {
  const { eld } = await import("eld/small");
  return (text: string, languages: readonly string[]): Readability => {
    const words = text.replaceAll(NO_WORDS, " ").trim();
    if (!LETTER.test(words)) {
      return "reads";
    }
    const found = eld.detect(words);
    const scores = found.getScores();
    const his = Math.max(
      0,
      ...languages.map((l) => scores[DETECTED_AS[l] ?? l] ?? 0)
    );
    const behind = (scores[found.language] ?? 0) - his;
    // Letters none of his languages is written in need no length to be sure.
    if (his === 0 && behind > 0 && !LATIN.test(words)) {
      return "foreign";
    }
    if (!found.isReliable()) {
      return "unsure";
    }
    if (behind <= SAME_WITHIN) {
      return "reads";
    }
    return behind >= FOREIGN_FROM && words.split(SPACES).length > 1
      ? "foreign"
      : "unsure";
  };
}
export type ReadabilityOf = Awaited<ReturnType<typeof loadReadability>>;

/** Whether a text nothing is sure of may be foreign, by what its chat's other `messages` are written in: one foreign, or none he reads. Pure. */
export function isForeignChat(
  messages: readonly Pick<ChatMessage, "text">[],
  languages: readonly string[],
  readabilityOf: ReadabilityOf
) {
  // A message with no letters is read by anyone and tells nothing.
  const told = messages
    .filter((m) => LETTER.test(m.text))
    .map((m) => readabilityOf(m.text, languages));
  return told.includes("foreign") || !told.includes("reads");
}
