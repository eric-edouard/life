// What proves a matter write: a source read fresh in this run, raw or Life's reading of it, and the checks every write
// passes (owner's ruling, prompts audit R1 and R2): it rests on at least one raw source, and states no long number its
// sources don't hold.
import { InstructionId } from "../../records/fields";
import {
  type MatterEvent,
  type MatterNow,
  type RawRef,
  writtenLinesOfMatter,
} from "../../records/matter-event";
import { sourceRefOf } from "../deletions";
import { messageSenderOf } from "../message-by-id";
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
  /** Life's own words for the source (an episode's summary, an observation's text): dropped before storing (`withoutLifeQuotes`). */
  summary?: string;
  /** Someone's own words in the source (a message, a voice turn, a unit's lines), never Life's summary of them. */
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

/**
 * Whether a write rests on at least one raw source: a quote found in someone's own words read now, a raw record read
 * now, or a source not read now (kept as stored) whose ref names no reading of Life's (`isDerivedRefOf`). Pure.
 */
export const hasRawSupportOf = (
  sources: readonly RawRef[],
  readInRun: ReadonlyMap<string, FreshRead>
) =>
  sources.some((s) => {
    const read = readInRun.get(s.ref);
    if (!read) {
      return !isDerivedRefOf(s.ref);
    }
    return (
      read.record === "raw" ||
      (s.quote !== undefined &&
        read.text !== undefined &&
        isQuoteIn(s.quote, read.text))
    );
  });

export type Unsupported =
  | { reason: "derived_only" }
  | { numbers: string[]; reason: "number_not_in_source" };

type Written = Parameters<typeof writtenLinesOfMatter>[0];

/**
 * Why a write's evidence doesn't hold it, or undefined: no raw source (`hasRawSupportOf`), or a long number in its
 * written lines that neither its matter already stated (nor the write's year) nor its sources hold. Pure.
 */
export function unsupportedOf(
  sources: readonly RawRef[],
  readInRun: ReadonlyMap<string, FreshRead>,
  write?: { at: string; existing?: Written; next: Written }
): Unsupported | undefined {
  if (!hasRawSupportOf(sources, readInRun)) {
    return { reason: "derived_only" };
  }
  if (!write) {
    return;
  }
  const numbers = unsupportedNumbersOf(
    writtenLinesOfMatter(write.next),
    [
      ...(write.existing ? writtenLinesOfMatter(write.existing) : []),
      write.at.slice(0, 4),
    ],
    sources.flatMap((s) => [s.quote ?? "", readInRun.get(s.ref)?.text ?? ""])
  );
  return numbers.length > 0
    ? { numbers, reason: "number_not_in_source" }
    : undefined;
}

/** The records event `e` rests on (excluding his instruction ids, which are rules, not evidence). */
export const citedOfEvent = (e: MatterEvent): string[] => {
  const refs = "refs" in e ? [...e.refs] : [];
  if (e.kind === "opened") {
    refs.push(e.primary);
  }
  return refs
    .flatMap((r) =>
      InstructionId.safeParse(r.ref).success
        ? []
        : [r.ref, sourceRefOf(r.channel, r.ref)]
    )
    .filter((r): r is string => Boolean(r));
};

/** The words event `e` writes, never its cited quotes or `said`. */
export function wordsOfEvent(e: MatterEvent): string[] {
  if (e.kind === "opened") {
    return [e.goal, e.title, e.matterKey].filter((w): w is string =>
      Boolean(w)
    );
  }
  if (e.kind === "pin" && e.pin.field === "goal") {
    return [String(e.pin.value)];
  }
  if (e.kind === "step") {
    return [e.text];
  }
  if (e.kind === "revised") {
    const n = e.nextStep;
    return [
      e.title ?? "",
      e.matterKey ?? "",
      ...(n ? [n.text, n.waitsOn ?? "", n.context ?? ""] : []),
      ...(e.unknowns ?? []),
    ].filter(Boolean);
  }
  if (e.kind !== "watch" || !e.watch) {
    return [];
  }
  const { expects, triggers, who } = e.watch;
  return [expects, who ?? "", ...triggers.flatMap((t) => t.text_matches ?? [])];
}

/** `r` with its message's sender (`by`) when it has none. */
export function withSenderOf<R extends { by?: string }>(
  r: R,
  ref: string,
  senderOf = messageSenderOf
): R {
  const by = r.by ?? senderOf(ref);
  return by ? { ...r, by } : r;
}

/** Event `e` with each message it cites carrying its sender (`withSenderOf`). */
export function withSendersOf<E extends object>(
  e: E,
  senderOf = messageSenderOf
): E {
  const of = (r: RawRef) => withSenderOf(r, r.ref, senderOf);
  return {
    ...e,
    ...("primary" in e && { primary: of(e.primary as RawRef) }),
    ...("refs" in e && Array.isArray(e.refs) && { refs: e.refs.map(of) }),
  };
}

/**
 * Why a model's event `e` on `m` doesn't rest on what its run read (`evidence`, prompts audit R1 and R2), or undefined.
 * His word is its own proof; code's is its own match.
 */
export function unsupportedEventOf(
  e: MatterEvent,
  m: MatterNow | undefined,
  evidence: ReadonlyMap<string, FreshRead> | undefined
): "derived_only" | "number_not_in_source" | "unverified" | undefined {
  if (e.by !== "model") {
    return;
  }
  if (!evidence) {
    return "unverified";
  }
  const cited = citedOfEvent(e);
  if (
    cited.length > 0 &&
    !cited.some((ref) => isRawReadOf(ref, evidence.get(ref)))
  ) {
    return "derived_only";
  }
  const known = m
    ? [
        m.goal,
        m.title ?? "",
        m.watch?.expects ?? "",
        ...m.steps.map((s) => s.text ?? ""),
      ]
    : [];
  const numbers = unsupportedNumbersOf(
    wordsOfEvent(e),
    [...known, e.at.slice(0, 4)],
    [...evidence.values()].flatMap((r) => r.text ?? [])
  );
  return numbers.length > 0 ? "number_not_in_source" : undefined;
}
