import { byInstant } from "../../core/clock";
import type { SourceName } from "../../core/source-name";
import {
  bubblesOf,
  isNewMessageDraft,
  secondOf,
} from "../../memory/asks/draft";
import { chatMessagesShownOf } from "../../memory/corrections/chat-deletions";
import type { Deletions } from "../../memory/corrections/deletions";
import { messageRefOf } from "../../memory/corrections/deletions";
import type { Party } from "../../memory/identity/party";
import { eventIdsOf } from "../../memory/owner-requests/submitted-request-events";
import type { Person } from "../../records/people-file";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import type { Descriptor } from "../../sources/shared/contract";
import {
  formatPlainText,
  syntaxOfChannel,
} from "../../sources/shared/format-message";
import type {
  ChangeCursor,
  ChatCursor,
  ChatMessage,
  ChatSummary,
  ReadThrough,
} from "../../wire/chat-message";
import { cardSendsInFlight } from "./card-sends-in-flight";
import type { ChatDraftCard } from "./chat-draft-visibility";
import { isPast } from "./chat-marks";

/** How many of a chat's newest messages count its unread where the network keeps no count. */
export const UNREAD_READ_MAX = 100;

/** A source Messaging lists: one he turned on with messaging reads. */
export type MessagingSource = Pick<
  Descriptor,
  | "appOpenUrl"
  | "chatOpenOf"
  | "group"
  | "handleOf"
  | "hasPhoneHandles"
  | "label"
  | "name"
  | "send"
> & { messaging: MessagingReads };

/** Who people are and what they show, as the chat reads need it (`readPeople`'s). */
export interface ChatPeople {
  /** Canonicalizes a person ref across merges (`same-person`); identity when omitted in stubs. */
  canon?: (ref: string) => string;
  /** Whether Life only guesses who `ref` is (not settled, not his word): a draft to them shows "~ " before their name. */
  isGuess: (ref: string) => boolean;
  partyOf: (ref: string) => Party;
  resolve: (handle: string, from?: Descriptor["name"]) => string | null;
  /** His directory's people: their languages, which a chat's `languages` reads. */
  truth: { people: readonly Pick<Person, "id" | "languages">[] };
}

/** Which bound won a chat's unread: the network's read point or count, Life's read-through, or his own newest message. */
export type UnreadFrom = "network" | "life" | "his reply";

/** One chat as the fold keeps it: its summary as read, the network's read through, its unread, where he read it up to. */
export interface ChatEntry {
  /** The later of the network's read point for him and Life's read-through. */
  mine: ChatCursor | null;
  ref: string;
  source: SourceName;
  summary: ChatSummary;
  through: ReadThrough | undefined;
  unread: number;
  unreadFrom: UnreadFrom;
}

/** A sent part's message as `read` gives it, `<source> <message id>`: its sent id read back by its source's `messageIdOf`. */
const sentKeyOf = (
  sources: readonly Pick<Descriptor, "name" | "send">[],
  source: string,
  chat: string,
  id: string
): string => {
  const path = sources.find((s) => s.name === source)?.send;
  return `${source} ${path?.messageIdOf?.(chat, id) ?? id}`;
};

/** The approved translation of one bubble he sent, with its expected wire texts so a later edit never keeps an outdated one. */
export interface SentTranslation {
  texts: readonly string[];
  translation: string;
}

const draftTranslationsOf = (
  draft: NonNullable<ChatDraftCard["draft"]>
): readonly string[] =>
  draft.translations ??
  (draft.translation !== undefined ? [draft.translation] : []);

const sentTextsOf = (
  bubble: string,
  emitted: string | null | undefined,
  source: string
): string[] => {
  const syntax = syntaxOfChannel(source);
  return [
    ...new Set([
      bubble,
      formatPlainText(bubble, syntax),
      ...(typeof emitted === "string" ? [emitted] : []),
    ]),
  ];
};

/** Maps one sent draft's ids to each bubble's approved translation; extra leading ids (attached files) share bubble 0 and only match non-empty text. */
function putSentTranslations(
  out: Map<string, SentTranslation>,
  sources: readonly Pick<Descriptor, "name" | "send">[],
  source: string,
  chat: string,
  ids: readonly string[],
  bubbles: readonly string[],
  translations: readonly string[],
  sentBodies: readonly (string | null)[] = []
) {
  if (ids.length === 0 || bubbles.length === 0 || translations.length === 0) {
    return;
  }
  const trailing = Math.max(0, bubbles.length - 1);
  const leading = Math.max(0, ids.length - trailing);
  for (const [idx, id] of ids.entries()) {
    const bubbleIdx =
      ids.length > bubbles.length
        ? idx < leading
          ? 0
          : idx - leading + 1
        : idx;
    const bubble = bubbles[bubbleIdx];
    const translation = translations[bubbleIdx]?.trim();
    if (
      bubble === undefined ||
      translation === undefined ||
      translation === ""
    ) {
      continue;
    }
    const readId = sentKeyOf(sources, source, chat, id).slice(
      source.length + 1
    );
    out.set(messageRefOf(source, readId), {
      texts: sentTextsOf(bubble, sentBodies[bubbleIdx], source),
      translation,
    });
  }
}

/**
 * Approved translations of messages he sent via draft or translated composer cards, keyed by message ref (`msg:<source>|<id>`).
 * Keeps his bubble's translation intact the moment a sent message lands, with no extra model call.
 */
export function sentTranslationsOf(
  cards: readonly ChatDraftCard[],
  sources: readonly Pick<Descriptor, "name" | "send">[]
): Map<string, SentTranslation> {
  const out = new Map<string, SentTranslation>();
  for (const c of cards) {
    const source = c.draft?.channel;
    if (!(c.send && c.draft && source !== undefined && source !== "")) {
      continue;
    }
    const rawBodies =
      "sentBodies" in c.send && Array.isArray(c.send.sentBodies)
        ? c.send.sentBodies
        : [];
    putSentTranslations(
      out,
      sources,
      source,
      c.draft.chat ?? "",
      eventIdsOf(c.send),
      bubblesOf(c.draft),
      draftTranslationsOf(c.draft),
      rawBodies
    );
  }
  return out;
}

export const withSentTranslationsInFlight = (
  kept: ReadonlyMap<string, SentTranslation>,
  sources: readonly Pick<Descriptor, "name" | "send">[]
): ReadonlyMap<string, SentTranslation> => {
  const inFlight = cardSendsInFlight();
  if (inFlight.size === 0) {
    return kept;
  }
  const all = new Map(kept);
  for (const sent of inFlight.values()) {
    const bubbles =
      sent.bubbles ?? (sent.text !== undefined ? [sent.text] : []);
    const translations =
      sent.translations ??
      (sent.translation !== undefined ? [sent.translation] : []);
    putSentTranslations(
      all,
      sources,
      sent.channel,
      sent.chat,
      sent.ids,
      bubbles,
      translations
    );
  }
  return all;
};

/**
 * Which card sent each of his messages, by `<source> <message id>` as `read` gives it: every part of every card's send
 * line (`eventIdsOf`, a part's sent id read back as its message's id by its source's `messageIdOf`). A page's `sentByCard`.
 */
export function sentByCardOf(
  cards: readonly ChatDraftCard[],
  sources: readonly Pick<Descriptor, "name" | "send">[]
) {
  return new Map(
    cards.flatMap((c) => {
      const source = c.draft?.channel;
      const chat = c.draft?.chat ?? "";
      return c.send && source !== undefined && source !== ""
        ? eventIdsOf(c.send).map(
            (id) => [sentKeyOf(sources, source, chat, id), c.id] as const
          )
        : [];
    })
  );
}

/**
 * `sentBy` with each card's send in flight (`cardSendsInFlight`): the parts the network took so far name their card before
 * its send line lands, so his phone hands each draft bubble over as its own message arrives. Memory only, never stored.
 */
export const withSendsInFlight = (
  sentBy: ReadonlyMap<string, string>,
  sources: readonly Pick<Descriptor, "name" | "send">[]
): ReadonlyMap<string, string> => {
  const inFlight = cardSendsInFlight();
  if (inFlight.size === 0) {
    return sentBy;
  }
  const all = new Map(sentBy);
  for (const [card, sent] of inFlight) {
    for (const id of sent.ids) {
      all.set(sentKeyOf(sources, sent.channel, sent.chat, id), card);
    }
  }
  return all;
};

/** Each card whose send began (`send-started`) and is not known to have gone: still running, or ended with no word of what went. */
export const sendsStartedOf = (cards: readonly ChatDraftCard[]) =>
  cards.flatMap(({ draft, id, send, sendStarted }) =>
    draft && sendStarted && send?.kind !== "sent" && isNewMessageDraft(draft)
      ? [
          {
            card: id,
            draft,
            // To the second: a network can date its messages in whole ones.
            from: secondOf(sendStarted.at),
            until: send ? Date.parse(send.at) : Number.POSITIVE_INFINITY,
          },
        ]
      : []
  );

/** A chat page's `sentBy` and `sentTranslations`. */
interface SentMarks {
  sentBy: ReadonlyMap<string, string>;
  sentTranslations: ReadonlyMap<string, SentTranslation>;
}

/**
 * `sent` with the messages chat `isChat` of `source` shows of a send whose ids Life doesn't have yet (Messages writes the
 * message while its send still runs): his own, dated while that send ran, no card's yet, whose words (or file) that card
 * still has to show. So a page names a message's card from the first read that has it, and his phone never draws it twice.
 */
export function withSendsShowing(
  sent: SentMarks,
  sendsStarted: ReturnType<typeof sendsStartedOf>,
  source: string,
  isChat: (chat: string) => boolean,
  messages: readonly ChatMessage[]
): SentMarks {
  const sending = sendsStarted.filter(
    ({ draft }) => draft.channel === source && isChat(draft.chat ?? "")
  );
  if (sending.length === 0) {
    return sent;
  }
  const mine = messages
    .filter((m) => m.fromMe && !m.deleted)
    .toSorted((a, b) => byInstant(a.at, b.at));
  const sentBy = new Map(sent.sentBy);
  const sentTranslations = new Map(sent.sentTranslations);
  for (const { card, draft, from, until } of sending) {
    const translations = draftTranslationsOf(draft);
    const left = bubblesOf(draft).map((bubble, i) => ({
      texts: sentTextsOf(bubble, null, source),
      translation: translations[i]?.trim() ?? "",
    }));
    let files = draft.files?.length ?? 0;
    for (const m of mine) {
      const key = `${source} ${m.id}`;
      const by = sentBy.get(key);
      const at = Date.parse(m.at);
      if (by === undefined ? at < from || at > until : by !== card) {
        continue;
      }
      const words = m.text.trim();
      if (words === "") {
        if (m.files.length > 0 && files > 0) {
          files -= m.files.length;
          sentBy.set(key, card);
        }
        continue;
      }
      const same = left.findIndex(({ texts }) =>
        texts.some((t) => t.trim() === words)
      );
      if (same === -1 && by === undefined) {
        continue;
      }
      // One of its own whose words the network changed is still one part fewer to show.
      const [part] = left.splice(Math.max(same, 0), 1);
      files -= m.files.length;
      sentBy.set(key, card);
      if (same !== -1 && part && part.translation !== "") {
        sentTranslations.set(messageRefOf(source, m.id), part);
      }
    }
  }
  return { sentBy, sentTranslations };
}

/** The chats a source's rows past `from` moved, read to its end, and where it ends now. */
export function drainChanged(m: MessagingReads, from: ChangeCursor) {
  const chats = new Set<string>();
  let at = from;
  while (true) {
    const next = m.changed(at);
    for (const c of next.chats) {
      chats.add(c);
    }
    if (JSON.stringify(next.to) === JSON.stringify(at)) {
      return { chats, to: at };
    }
    at = next.to;
  }
}

/**
 * Whether `a` is past `b` in one chat: two rows of one millisecond by their places in the source's own order (`rows`,
 * newest first: a bridged `…/10` is past `…/9`), else by `isPast`.
 */
function isPastIn(rows: () => ChatMessage[], a: ChatCursor, b: ChatCursor) {
  if (Date.parse(a.at) !== Date.parse(b.at) || a.id === b.id) {
    return isPast(a, b);
  }
  const ia = rows().findIndex((r) => r.id === a.id);
  const ib = rows().findIndex((r) => r.id === b.id);
  return ia !== -1 && ib !== -1 ? ia < ib : isPast(a, b);
}

/** How many of `shown` (newest first) came from someone else after `bound`, or after his own newest with `isReplyABound`. */
function incomingAfter(
  shown: ChatMessage[],
  bound: ChatCursor | null,
  isReplyABound: boolean,
  rows: () => ChatMessage[]
) {
  let count = 0;
  for (const r of shown) {
    if (bound && !isPastIn(rows, r, bound)) {
      return { count, isAtBound: true };
    }
    if (isReplyABound && r.fromMe) {
      break;
    }
    count += r.fromMe ? 0 : 1;
  }
  return { count, isAtBound: false };
}

/**
 * A chat's unread (§3.5): the incoming messages after the later of the network's read through and Life's, capped by the
 * network's count when it keeps one; where it keeps none, his own newest message bounds it (a reply means he read what
 * came before). Reads the chat's newest messages only when Life read further or the network keeps no count.
 */
export function unreadOf(
  source: string,
  chat: string,
  m: MessagingReads,
  through: ReadThrough | undefined,
  life: ChatCursor | undefined,
  d: Deletions
): Pick<ChatEntry, "mine" | "unread" | "unreadFrom"> {
  let read: ChatMessage[] | undefined;
  const rows = () => {
    read ??= m.page(chat, {}, UNREAD_READ_MAX);
    return read;
  };
  const net = through?.mine ?? null;
  const isLifeFurther = Boolean(life && (!net || isPastIn(rows, life, net)));
  const mine = isLifeFurther ? (life ?? null) : net;
  if (!through) {
    return { mine, unread: 0, unreadFrom: "network" };
  }
  const hasNetwork = through.unread !== null || through.mine !== null;
  if (hasNetwork && !isLifeFurther && through.unread !== null) {
    return { mine, unread: through.unread, unreadFrom: "network" };
  }
  const { count, isAtBound } = incomingAfter(
    chatMessagesShownOf(source, rows(), d),
    mine,
    !hasNetwork,
    rows
  );
  if (through.unread !== null && through.unread < count) {
    return { mine, unread: through.unread, unreadFrom: "network" };
  }
  const atBound: UnreadFrom = isLifeFurther ? "life" : "network";
  const unreadFrom: UnreadFrom = hasNetwork ? "network" : "his reply";
  return { mine, unread: count, unreadFrom: isAtBound ? atBound : unreadFrom };
}
