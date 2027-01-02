import { clock } from "../../core/clock";
import type { StoredDraft } from "../../memory/asks/draft";

// A card's send in flight (glossary): the messages of a draft his answer has already sent, by card id, kept in this
// process's memory only until the card's send line is written. A chat page tags each message with its card
// (`sentByCard`) as soon as the network took it (or, where its id comes only then, it is confirmed), so his phone hands
// each draft bubble over the moment its message can show, never drawing it twice; the send line tags them all once it
// lands. Each part noted moves its card for `chat.changed`, so his open page reads it again.
// Display only: nothing here is stored or changes what is sent.

/** One card's send in flight: its draft's chat, the ids of the parts confirmed so far, in order, and when the last was. */
interface SendInFlight {
  at: string;
  bubbles?: readonly string[];
  channel: string;
  chat: string;
  ids: string[];
  text?: string;
  translation?: string;
  translations?: readonly string[];
}

const inFlight = new Map<string, SendInFlight>();
/** The answer whose send each card's entry is (its id, `answerWithResult`'s own): only that answer's end clears it. */
const answerOf = new Map<string, symbol | undefined>();

/** Notes that card `card`'s draft part with `ids` was taken by its network (handed or confirmed); an id noted twice counts once. */
export const noteCardPartSent = (
  card: string,
  draft: Pick<
    StoredDraft,
    "bubbles" | "channel" | "chat" | "text" | "translation" | "translations"
  >,
  ids: readonly string[],
  by?: symbol
): void => {
  if (
    draft.channel === undefined ||
    draft.channel === "" ||
    draft.chat === undefined ||
    draft.chat === "" ||
    ids.length === 0
  ) {
    return;
  }
  // Another answer's parts are not this one's: a newer answer starts its own list.
  const was = answerOf.get(card) === by ? inFlight.get(card) : undefined;
  answerOf.set(card, by);
  inFlight.set(card, {
    at: clock().toISOString(),
    ...(draft.bubbles ? { bubbles: draft.bubbles } : {}),
    channel: draft.channel,
    chat: draft.chat,
    ids: [...new Set([...(was?.ids ?? []), ...ids])],
    ...(draft.text !== undefined ? { text: draft.text } : {}),
    ...(draft.translation !== undefined
      ? { translation: draft.translation }
      : {}),
    ...(draft.translations ? { translations: draft.translations } : {}),
  });
};

/** Ends card `card`'s send in flight by the answer call `by`: its send line, written by now, names its parts from here on. Another call's send in flight on the card stays. */
export const endCardSendInFlight = (card: string, by?: symbol): void => {
  if (answerOf.get(card) === by) {
    inFlight.delete(card);
    answerOf.delete(card);
  }
};

/** Every card's send in flight now, by card id. */
export const cardSendsInFlight = (): ReadonlyMap<
  string,
  Readonly<SendInFlight>
> => inFlight;
