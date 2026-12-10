// A refusal: Life's own "no" to an ask, its words for the asker and its `kind` for the log (`mcp.call`'s `refused`) and
// the answer's `_meta` (`life/refusal`), so nothing reads the class back from the words.

/** What kind of no: `not_done` (an act refused), `not_asked` (a card not asked), `invalid_arguments` (input refused). */
export type RefusalKind = "invalid_arguments" | "not_asked" | "not_done";

/** A refusal, thrown: its message is the words the asker reads. */
export class Refused extends Error {
  readonly kind: RefusalKind;
  constructor(kind: RefusalKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

/** "Not done: <words>": an act refused. */
export const notDone = (words: string) =>
  new Refused("not_done", `Not done: ${words}`);

/** "Not asked: <words>": a card not asked. */
export const notAsked = (words: string) =>
  new Refused("not_asked", `Not asked: ${words}`);

/** `e`'s refusal kind, when it is one. */
export const refusalKindOf = (e: unknown) =>
  e instanceof Refused ? e.kind : undefined;
