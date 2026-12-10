// What proves a matter write: a source read fresh in this run, raw or Life's reading of it.
import { locate } from "../quote-check";
import { isDerivedRefOf } from "../refs";

/** One source verified as read fresh in the current Observer run. */
export interface FreshRead {
  /**
   * A record verified by its id, with no quote needed: `raw` for his own records (a payment, a to-do item), `derived`
   * for Life's reading (an episode, an appointment, a source whose quote was found only in Life's summary). Unknown is
   * never raw.
   */
  record?: "derived" | "raw";
  /** Life's own words for the source (an episode's summary, an observation's text): a quote found only here still proves the source was read, but is no one's words, so it is dropped before storing. */
  summary?: string;
  /** Someone's own words in the source (a message, a voice turn, a unit's lines), never Life's summary of them: what a quote is checked against. */
  text?: string;
}

/** The mark a summary leaves where it cut a quote, which a model may copy: the words before it must still be the source's. */
const CUT_MARK = /\s*(?:…|\.\.\.)$/u;

/** Whether `quote` (a summary's cut "…" dropped) is found in `text` (`locate`). */
export const isQuoteIn = (quote: string, text: string) =>
  Boolean(locate(quote.replace(CUT_MARK, ""), [text]));

/** A quote found in a read's words or in Life's summary of them. */
export const isQuoteFound = (quote: string, read: FreshRead) =>
  [read.text, read.summary].some((t) => t !== undefined && isQuoteIn(quote, t));

/**
 * Whether record `ref` was read in this run as raw (`read`): someone's own words or his own record, never Life's
 * reading of it. A matter event's refs carry no quote: the record read now is its proof. Pure.
 */
export const isRawReadOf = (ref: string, read: FreshRead | undefined) =>
  read !== undefined &&
  !isDerivedRefOf(ref) &&
  (read.record === "raw" ||
    (read.record === undefined && read.text !== undefined));
