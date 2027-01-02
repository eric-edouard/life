// A refusal: Life's own "no" to an ask, its words for the asker and its `kind` for the log (`mcp.call`'s `refused`) and
// the answer's `_meta` (`life/refusal`), so nothing reads the class back from the words.

/** Each kind's prefix as the words carry it, both casings where both are written; the only place a prefix is read. */
const PREFIXES = [
  ["Invalid arguments", "invalid_arguments"],
  ["Not asked", "not_asked"],
  ["Not done", "not_done"],
  ["not done", "not_done"],
  ["not sent", "not_sent"],
  ["may have gone", "may_have_gone"],
  ["not deleted", "not_deleted"],
  ["Not deleted", "not_deleted"],
  ["may have happened", "may_have_happened"],
  ["may not be deleted", "may_not_be_deleted"],
] as const;

/** A card's answer refused for where the card stands, its words "Not done: …": the kind a client switches on, never the words. */
type CardKind = "answered_already" | "card_moved" | "no_longer_open";
/** A saved line's deletion refused because it is already gone. */
type SavedLineKind = "already_removed";

/**
 * What kind of no: `not_done` (an act refused), `not_asked` (a card not asked), `invalid_arguments` (input refused),
 * `not_sent` (nothing went), `may_have_gone` (handed over, unconfirmed), `not_deleted`, `may_have_happened`,
 * `may_not_be_deleted` (a send path's unsend or chat act, refused or unsure); a card's answer refused because the card
 * changed since he saw it (`card_moved`), is no longer open (`no_longer_open`) or was answered already
 * (`answered_already`); a line he told Life that he already removed (`already_removed`).
 */
export type RefusalKind =
  | (typeof PREFIXES)[number][1]
  | CardKind
  | SavedLineKind;
type Prefix = (typeof PREFIXES)[number][0];

/** A constructor's extras: `cause`, the error it rewraps. */
interface Extra {
  canRetry?: false;
  cause?: unknown;
  reason?: string;
}

/** A refusal, thrown: its message is the words the asker reads. */
export class Refused extends Error {
  readonly kind: RefusalKind;
  /** The words after the prefix, so a rewrap re-classes by kind, never by editing the message. */
  readonly words?: string;
  /** Why, when a reader needs more than the kind (a redaction the homeserver refused). */
  readonly reason?: string;
  /** False: his next tap would meet the same refusal (the file, the chat or the channel is not there). */
  readonly canRetry?: false;
  constructor(
    kind: RefusalKind,
    message: string,
    extra: Extra & { words?: string } = {}
  ) {
    super(message, { cause: extra.cause });
    this.kind = kind;
    this.words = extra.words;
    this.reason = extra.reason;
    this.canRetry = extra.canRetry;
  }
}

const PREFIX_KIND: Record<Prefix, RefusalKind> = {
  "Invalid arguments": "invalid_arguments",
  "Not asked": "not_asked",
  "Not deleted": "not_deleted",
  "Not done": "not_done",
  "may have gone": "may_have_gone",
  "may have happened": "may_have_happened",
  "may not be deleted": "may_not_be_deleted",
  "not deleted": "not_deleted",
  "not done": "not_done",
  "not sent": "not_sent",
};

const refusedAs =
  (prefix: Prefix) =>
  (words: string, extra: Extra = {}) =>
    new Refused(PREFIX_KIND[prefix], `${prefix}: ${words}`, {
      ...extra,
      words,
    });

/** "Not done: <words>": an act refused. */
export const notDone = refusedAs("Not done");
/** "not done: <words>": a send path's act refused (its lower-case answer). */
export const notDoneLower = refusedAs("not done");
/** "Not asked: <words>": a card not asked. */
export const notAsked = refusedAs("Not asked");
/** "not sent: <words>": nothing went. */
export const notSent = refusedAs("not sent");
/** "may have gone: <words>": handed over, never confirmed. */
export const mayHaveGone = refusedAs("may have gone");
/** "not deleted: <words>": a send path's unsend refused. */
export const notDeleted = refusedAs("not deleted");
/** "Not deleted: <words>": his chat act's answer, refused. */
export const notDeletedShown = refusedAs("Not deleted");
/** "may have happened: <words>": a chat act handed over, unconfirmed. */
export const mayHaveHappened = refusedAs("may have happened");
/** "may not be deleted: <words>": an unsend handed over, unconfirmed. */
export const mayNotBeDeleted = refusedAs("may not be deleted");

const notDoneAs = (kind: CardKind | SavedLineKind) => (words: string) =>
  new Refused(kind, `Not done: ${words}`, { words });
/** "Not done: <words>", `card_moved`: the card changed since he saw it. */
export const cardMoved = notDoneAs("card_moved");
/** "Not done: <words>", `no_longer_open`: the card is answered, withdrawn, lapsed or replaced. */
export const noLongerOpen = notDoneAs("no_longer_open");
/** "Not done: <words>", `answered_already`: another answer landed first. */
export const answeredAlready = notDoneAs("answered_already");
/** "Not done: <words>", `already_removed`: he already removed this saved line from memory. */
export const alreadyRemoved = notDoneAs("already_removed");

/** `e`'s refusal kind, when it is one. */
export const refusalKindOf = (e: unknown) =>
  e instanceof Refused ? e.kind : undefined;

/** `e`'s words without their prefix when it is a refusal of one of `kinds`, else its whole message (a rewrap's words). */
export const refusalWordsOf = (e: Error, ...kinds: RefusalKind[]) =>
  e instanceof Refused && kinds.includes(e.kind) ? (e.words ?? "") : e.message;

/**
 * The kind stored or answered words carry (a ledger's outcome line, a tool answer's text), when they are a refusal:
 * only where words are all there is; anything thrown is read by `refusalKindOf`.
 */
export const refusalOfWords = (text: string): RefusalKind | undefined =>
  PREFIXES.find(([prefix]) => text.startsWith(`${prefix}: `))?.[1];

/** Stored refusal words without their kind's prefix ("not sent: the bridge is down" → "the bridge is down"): for a reader that has the kind already. */
export const refusalDetailOf = (text: string) => {
  const prefix = PREFIXES.find(([p]) => text.startsWith(`${p}:`))?.[0];
  return prefix ? text.slice(prefix.length + 1).trim() : text;
};

/** A refusal's class, from its text (a tool's answer): never its words. */
export const refusalClassOf = (text: string) => {
  const kind = refusalOfWords(text);
  if (kind === "invalid_arguments" || kind === "not_done") {
    return kind;
  }
  const head = text.split(":")[0] ?? "";
  return Object.hasOwn(REFUSALS, head) ? head : "error";
};
const REFUSALS: Readonly<Record<string, true>> = {
  forbidden: true,
  invalid: true,
  invalid_arguments: true,
  not_done: true,
  rejected: true,
};
