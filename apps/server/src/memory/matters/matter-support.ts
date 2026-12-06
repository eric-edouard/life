// What proves a matter write: a source read fresh in this run, raw or Life's reading of it, and the checks every write
// passes (owner's ruling, prompts audit R1 and R2): it rests on at least one raw source, and states no long number its
// sources don't hold.
import type { MatterSource, MatterUpsert } from "../../records/matter-version";
import { writtenLinesOf } from "../../records/matter-version";
import { locate, unsupportedNumbersOf } from "../quote-check";
import { isDerivedRefOf } from "../refs";

/** One source verified as read fresh in the current Observer run. */
export interface FreshRead {
  /**
   * A record verified by its id, with no quote needed: `raw` for his own records (a payment, a to-do item), `derived`
   * for Life's reading (an episode, an appointment, a source whose quote was found only in Life's summary). Unknown is
   * never raw.
   */
  record?: "derived" | "raw";
  /** Life's own words for the source (an episode's summary, an observation's text): a quote found only here still proves the source was read, but is no one's words, so it is dropped before storing (`withoutLifeQuotes`). */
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
 * Whether a write rests on at least one raw source: a quote found in someone's own words read now, a raw record read
 * now, or a source not read now (kept as stored) whose ref names no reading of Life's (`isDerivedRefOf`). Life's
 * readings may add context, never be a write's only proof. Pure.
 */
export const hasRawSupportOf = (
  sources: readonly MatterSource[],
  readInRun: ReadonlyMap<string, FreshRead>
) =>
  sources.some((s) => {
    const read = readInRun.get(s.sourceRef);
    if (!read) {
      return !isDerivedRefOf(s.sourceRef);
    }
    return (
      read.record === "raw" ||
      (s.quote !== undefined &&
        read.text !== undefined &&
        isQuoteIn(s.quote, read.text))
    );
  });

/**
 * Whether record `ref` was read in this run as raw (`read`): someone's own words or his own record, never Life's
 * reading of it. A matter event's refs carry no quote: the record read now is its proof. Pure.
 */
export const isRawReadOf = (ref: string, read: FreshRead | undefined) =>
  read !== undefined &&
  !isDerivedRefOf(ref) &&
  (read.record === "raw" ||
    (read.record === undefined && read.text !== undefined));

export type Unsupported =
  | { reason: "derived_only" }
  | { numbers: string[]; reason: "number_not_in_source" };

type Written = Parameters<typeof writtenLinesOf>[0];

/**
 * Why a write's evidence doesn't hold it, or undefined: no raw source (`hasRawSupportOf`), or, for an upsert, a long
 * number in its written lines that neither its matter already stated (nor the write's own year) nor its sources'
 * words (their quotes, their text read now) hold. Pure.
 */
export function unsupportedOf(
  sources: readonly MatterSource[],
  readInRun: ReadonlyMap<string, FreshRead>,
  write?: { at: string; existing?: Written; upsert: MatterUpsert }
): Unsupported | undefined {
  if (!hasRawSupportOf(sources, readInRun)) {
    return { reason: "derived_only" };
  }
  if (!write) {
    return;
  }
  const numbers = unsupportedNumbersOf(
    writtenLinesOf(write.upsert),
    [
      ...(write.existing ? writtenLinesOf(write.existing) : []),
      write.at.slice(0, 4),
    ],
    sources.flatMap((s) => [
      s.quote ?? "",
      readInRun.get(s.sourceRef)?.text ?? "",
    ])
  );
  return numbers.length > 0
    ? { numbers, reason: "number_not_in_source" }
    : undefined;
}
