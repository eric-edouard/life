import { byInstant, clock, DAY } from "../../core/clock";
import { readFileStamp } from "../../core/file-stamp";
import { oneAtATime } from "../../core/lock";
import type { SourceName } from "../../core/source-name";
import { readStoreStamp } from "../../core/sqlite";
import {
  bubblesOf,
  isNewMessageDraft,
  secondOf,
} from "../../memory/asks/draft";
import { chatMessagesShownOf } from "../../memory/corrections/chat-deletions";
import { deletionsNow } from "../../memory/corrections/corrections";
import type { Deletions } from "../../memory/corrections/deletions";
import { messageRefOf } from "../../memory/corrections/deletions";
import type { HandlePictureIndex, Party } from "../../memory/identity/party";
import {
  readChatPictureIndex,
  readHandlePictureIndex,
} from "../../memory/identity/party";
import { HOME_ARRIVAL } from "../../memory/intake/arrival-intake";
import {
  eventIdsOf,
  OWNER_REQUESTS,
} from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { readPeople, readPeopleStamp } from "../../memory/people/read-people";
import { chatRefOf } from "../../memory/refs/refs";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { readFiles } from "../../memory/units/read-files";
import { enabledSources } from "../../memory/units/sources";
import type { ChatMarks } from "../../records/chat-mark";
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
import type { SyncState } from "./chat-changes";
import { readSyncState } from "./chat-changes";
import type { ChatDraftCard, VisibleCards } from "./chat-draft-visibility";
import {
  cardsStampOf,
  readVisibleCards,
  withoutUnsafeCardsOf,
} from "./chat-draft-visibility";
import { chatFiltersOf } from "./chat-filter-change";
import { filteringOf, readFilterReadings } from "./chat-filters";
import type { MessagingOf } from "./chat-marks";
import {
  chatOf,
  isPast,
  readChatMarks,
  readChatReadThrough,
  readOnceEach,
} from "./chat-marks";
import { hiddenSubjectsOf } from "./hidden-in-life";

// The chat fold (glossary "chat row"): every chat of every source with messaging reads, folded once per process over all
// time and kept, so pinned, muted and marked-unread chats that went quiet are always in it and a chat list page is a
// slice. A miss re-reads only the chats that moved: each source's own `changed` past the fold's cursor (read by the
// gateway itself, so the list moves while `chat-sync` is down, and only for a source whose stores moved), `chat-sync`'s
// in-place facts, and the chats whose marks or read-through changed. Its stamp moves with any of them, a card, the people
// stamp, a network reach, a deletion or a chat picture; typing never. A source turned on is folded alone; one turned off
// leaves.

/** How long a chat stays recent: older ones show read (no network read through is asked of them), unless marked in Life. */
const RECENT_MS = 30 * DAY;
/** How many of a chat's newest messages count its unread where the network keeps no count. */
export const UNREAD_READ_MAX = 100;
/** A cold fold reads every chat, whatever its age (the gateway's list read over the `(chat, at)` index, `sources.md`). */
const EPOCH = new Date(0);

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

/** People lookups shared by every row until the next people read. */
function keptPeople(people: ChatPeople): ChatPeople {
  const parties = new Map<string, Party>();
  const resolved = new Map<string, string | null>();
  return {
    ...people,
    partyOf: (ref) => {
      let party = parties.get(ref);
      if (!party) {
        party = people.partyOf(ref);
        parties.set(ref, party);
      }
      return party;
    },
    resolve: (handle, from) => {
      const key = JSON.stringify([handle, from]);
      if (!resolved.has(key)) {
        resolved.set(key, people.resolve(handle, from));
      }
      return resolved.get(key) ?? null;
    },
  };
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

/** What the chat reads read beside the sources' messaging reads, each injectable for tests. */
export interface ChatReadDeps {
  cards: () => ReturnType<typeof agentQuestionsNow>;
  chatPictures: () => Record<string, string>;
  deletions: () => Deletions;
  /** What Life read off each file (`readFiles`): a voice note's transcript. */
  fileTexts: () => ReadonlyMap<string, { durationMs?: number; text?: string }>;
  handlePictures: () => HandlePictureIndex;
  now: () => Date;
  ownerRequestsStamp: () => string;
  people: () => Promise<ChatPeople>;
  peopleStamp: () => string;
  sources: () => MessagingSource[];
  sync: (after: number, sources: readonly string[]) => SyncState;
}

export const chatReadDepsNow: ChatReadDeps = {
  cards: () =>
    agentQuestionsNow(clock(), { includeOwnerComposedMessages: true }),
  chatPictures: readChatPictureIndex,
  ownerRequestsStamp: () =>
    JSON.stringify(readFileStamp(OWNER_REQUESTS) ?? null),
  deletions: () => deletionsNow(),
  fileTexts: readFiles,
  handlePictures: readHandlePictureIndex,
  now: clock,
  people: readPeople,
  peopleStamp: () => readPeopleStamp(),
  sources: () =>
    enabledSources().filter((d): d is Descriptor & MessagingSource =>
      Boolean(d.messaging)
    ),
  sync: (after, sources) => readSyncState(after, sources),
};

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

const withSentTranslationsInFlight = (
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
const withSendsInFlight = (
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
const sendsStartedOf = (cards: readonly ChatDraftCard[]) =>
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
type SentMarks = Pick<ChatFoldNow, "sentBy" | "sentTranslations">;

/**
 * `sent` with the messages chat `isChat` of `source` shows of a send whose ids Life doesn't have yet (Messages writes the
 * message while its send still runs): his own, dated while that send ran, no card's yet, whose words (or file) that card
 * still has to show. So a page names a message's card from the first read that has it, and his phone never draws it twice.
 */
export function withSendsShowing(
  sent: SentMarks,
  sendsStarted: ChatFoldNow["sendsStarted"],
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

/** The fold kept per process, with what it was folded at. */
interface Fold extends VisibleCards {
  /** Each source's `changed` cursor, and its stores' stamp read before it was drained there (`storesStampOf`). */
  cursors: Map<string, { at: ChangeCursor; stores: string | undefined }>;
  deletions: Deletions;
  entries: Map<string, ChatEntry>;
  life: Record<string, ChatCursor>;
  marks: Record<string, ChatMarks>;
  ownerRequestsStamp: string;
  people: ChatPeople;
  peopleStamp: string;
  /** `sendsStartedOf` every card, read with `cards`. */
  sendsStarted: ReturnType<typeof sendsStartedOf>;
  /** `sentByCardOf` every card, read with `cards`. */
  sentBy: Map<string, string>;
  /** `sentTranslationsOf` every card, read with `cards`. */
  sentTranslations: Map<string, SentTranslation>;
  sources: string;
  syncSeq: number;
}

/** A source's change stores as one stamp (`readStoreStamp` each); none when it names none, so its `changed` is always asked. */
const storesStampOf = (m: MessagingReads) =>
  m.changeStores?.map(readStoreStamp).join("\n");

/**
 * What a value holds, as a stamp (its maps and sets as their entries), worked out once per object: a value kept per file
 * (`keptReader`: deletions, the chat pictures) is the same object until its file moves, so a warm read hashes nothing.
 */
const contentStamps = new WeakMap<object, string>();
function contentStampOf(value: object) {
  let stamp = contentStamps.get(value);
  if (stamp === undefined) {
    stamp = Bun.hash(
      JSON.stringify(value, (_key, v) =>
        v instanceof Map || v instanceof Set ? [...v] : v
      )
    ).toString(36);
    contentStamps.set(value, stamp);
  }
  return stamp;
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

/** Folds `summaries` of one source into `entries`: each with the network's read through (recent or marked) and its unread. */
function foldSummaries(
  entries: Map<string, ChatEntry>,
  source: MessagingSource,
  summaries: ChatSummary[],
  at: FoldAt
) {
  const m = source.messaging;
  const wanted = summaries.filter(
    (s) =>
      at.now.getTime() - Date.parse(s.last.at) < RECENT_MS ||
      at.isMarked(chatRefOf(source.name, s.chat))
  );
  const throughs =
    wanted.length > 0
      ? m.readThrough(wanted.map((s) => s.chat))
      : new Map<string, ReadThrough>();
  for (const summary of summaries) {
    const ref = chatRefOf(source.name, summary.chat);
    const through = throughs.get(summary.chat);
    entries.set(ref, {
      ref,
      source: source.name,
      summary,
      through,
      ...unreadOf(source.name, summary.chat, m, through, at.life[ref], at.d),
    });
  }
}

/** The refs whose value differs between two maps. */
const refsDiffering = (
  a: Record<string, unknown>,
  b: Record<string, unknown>
) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
    (ref) => JSON.stringify(a[ref]) !== JSON.stringify(b[ref])
  );

/** What a fold reads at each call: the time, deletions, and the chats Life marked or read (their network read through is asked). */
interface FoldAt {
  d: Deletions;
  isMarked: (ref: string) => boolean;
  life: Record<string, ChatCursor>;
  now: Date;
}

/**
 * Each source's chats that moved since the fold: its own rows past its cursor (moved on; asked only when its stores
 * moved), chat-sync's facts, and the chats whose marks or read-through changed.
 */
function movedSince(
  fold: Fold,
  sources: MessagingSource[],
  sync: SyncState,
  marks: Record<string, ChatMarks>,
  life: Record<string, ChatCursor>
) {
  const moved = new Map(sources.map((s) => [s.name, new Set<string>()]));
  for (const s of sources) {
    const stores = storesStampOf(s.messaging);
    const cursor = fold.cursors.get(s.name);
    if (cursor && stores !== undefined && stores === cursor.stores) {
      continue;
    }
    const changed = drainChanged(s.messaging, cursor?.at ?? {});
    fold.cursors.set(s.name, { at: changed.to, stores });
    for (const c of changed.chats) {
      moved.get(s.name)?.add(c);
    }
  }
  for (const ref of [
    ...sync.moved.map((x) => x.chat),
    ...refsDiffering(fold.marks, marks),
    ...refsDiffering(fold.life, life),
  ]) {
    const { chat, source } = chatOf(ref);
    moved.get(source)?.add(chat);
  }
  return moved;
}

/**
 * The chats whose key their source's rule names otherwise now (a WhatsApp `@lid` the bridge has learnt the phone JID of):
 * each dropped and its key now added to `moved`, so one chat never stands as two rows.
 */
function rekeyDrifted(
  entries: Map<string, ChatEntry>,
  moved: Map<string, Set<string>>,
  messagingOf: MessagingOf
) {
  const rekeyOne = (ref: string, e: ChatEntry): void => {
    const key = messagingOf(e.source)?.readChatKeyOf()(e.summary.chat);
    if (key === undefined || key === e.summary.chat) {
      return;
    }
    entries.delete(ref);
    moved.get(e.source)?.add(key);
  };
  for (const [ref, e] of entries) {
    rekeyOne(ref, e);
  }
}

/** Every kept chat's unread counted again over what he deleted now (its summary and read through as kept). */
function recountUnread(
  entries: Map<string, ChatEntry>,
  messagingOf: MessagingOf,
  at: FoldAt
) {
  const refreshUnread = (ref: string, e: ChatEntry): void => {
    const m = messagingOf(e.source);
    if (!m) {
      return;
    }
    const unread = unreadOf(
      e.source,
      e.summary.chat,
      m,
      e.through,
      at.life[ref],
      at.d
    );
    if (unread.unread !== e.unread || unread.unreadFrom !== e.unreadFrom) {
      entries.set(ref, { ...e, ...unread });
    }
  };
  for (const [ref, e] of entries) {
    refreshUnread(ref, e);
  }
}

/** Re-reads the chats that moved, each source once; a chat no longer read leaves the fold. */
function refoldMoved(
  entries: Map<string, ChatEntry>,
  sources: MessagingSource[],
  moved: Map<string, Set<string>>,
  at: FoldAt
) {
  const refoldSource = (s: MessagingSource, chats: string[]): void => {
    if (chats.length === 0) {
      return;
    }
    const summaries = s.messaging.chatList(at.now, undefined, {
      chats,
      only: true,
    });
    const found = new Set(summaries.map((x) => x.chat));
    for (const chat of chats.filter((c) => !found.has(c))) {
      entries.delete(chatRefOf(s.name, chat));
    }
    foldSummaries(entries, s, summaries, at);
  };
  for (const s of sources) {
    refoldSource(s, [...(moved.get(s.name) ?? [])]);
  }
}

/** Every chat of every source, whatever its age, and each source's end: a cold fold. */
function foldWhole(sources: MessagingSource[], named: string[], at: FoldAt) {
  const entries = new Map<string, ChatEntry>();
  const cursors: Fold["cursors"] = new Map();
  for (const s of sources) {
    // Its stores' stamp first: a row written while it is folded moves it, so the next read drains past `end`.
    const stores = storesStampOf(s.messaging);
    cursors.set(s.name, { at: s.messaging.end(), stores });
    const chats = named
      .map(chatOf)
      .filter((r) => r.source === s.name)
      .map((r) => r.chat);
    foldSummaries(
      entries,
      s,
      s.messaging.chatList(EPOCH, undefined, { chats }),
      at
    );
  }
  return { cursors, entries };
}

/** The fold over `sources` now: each turned on since folded whole, alone; each turned off gone, its chats and cursor. */
function refoldTurned(
  fold: Fold,
  sources: MessagingSource[],
  named: string[],
  at: FoldAt
) {
  const on = new Set<string>(sources.map((s) => s.name));
  for (const [ref, e] of fold.entries) {
    if (!on.has(e.source)) {
      fold.entries.delete(ref);
    }
  }
  for (const name of fold.cursors.keys()) {
    if (!on.has(name)) {
      fold.cursors.delete(name);
    }
  }
  const added = foldWhole(
    sources.filter((s) => !fold.cursors.has(s.name)),
    named,
    at
  );
  for (const [ref, e] of added.entries) {
    fold.entries.set(ref, e);
  }
  for (const [name, cursor] of added.cursors) {
    fold.cursors.set(name, cursor);
  }
}

/**
 * The fold, kept per process (the gateway keeps one, read by its chat list and its chat pages) and brought up to date on each call: a cold fold reads every source whole;
 * a warm one only the chats that moved, and people and cards only when their stamps moved; a source turned on or off
 * folds or drops that source alone.
 */
export function chatFoldReader(deps: ChatReadDeps = chatReadDepsNow) {
  let fold: Fold | undefined;
  const read = async () => {
    const now = deps.now();
    const sources = deps.sources();
    const byName = new Map(sources.map((s) => [s.name, s]));
    const messagingOf = readOnceEach((name) => byName.get(name)?.messaging);
    const marksFile = readChatMarks(now, messagingOf);
    const {
      chats: marks,
      matters: hiddenMatters,
      people: notifyPeople,
      sources: notifySources,
    } = marksFile;
    const through = readChatReadThrough(messagingOf);
    const d = deps.deletions();
    const names = JSON.stringify(sources.map((s) => s.name));
    const at: FoldAt = {
      d,
      isMarked: (ref) => ref in marks || ref in through.chats,
      life: through.chats,
      now,
    };
    const named = [...Object.keys(marks), ...Object.keys(through.chats)];
    const sync = deps.sync(
      fold ? fold.syncSeq : Number.MAX_SAFE_INTEGER,
      sources.map((s) => s.name)
    );
    const peopleStamp = deps.peopleStamp();
    const requestLogStamp = deps.ownerRequestsStamp();
    const ownerRequestsStamp = JSON.stringify([
      requestLogStamp,
      readFileStamp(CORRECTIONS),
      readFileStamp(HOME_ARRIVAL),
    ]);
    const pictures = deps.chatPictures();
    const handlePictures = deps.handlePictures();
    if (fold) {
      const isTurned = fold.sources !== names;
      if (isTurned) {
        refoldTurned(fold, sources, named, at);
      }
      const moved = movedSince(fold, sources, sync, marks, through.chats);
      const isPeopleMoved = peopleStamp !== fold.peopleStamp;
      if (isPeopleMoved) {
        rekeyDrifted(fold.entries, moved, messagingOf);
        fold.people = keptPeople(await deps.people());
      }
      if (d !== fold.deletions) {
        recountUnread(fold.entries, messagingOf, at);
      }
      refoldMoved(fold.entries, sources, moved, at);
      // A re-keyed chat's cards move with it: its source's chat key rule changed with the people stamp. Which card sent
      // what is read per source. Clock transitions (delivery hold/pending expiry, contest wait) and deletions also refresh card visibility.
      if (
        ownerRequestsStamp !== fold.ownerRequestsStamp ||
        isPeopleMoved ||
        isTurned ||
        d !== fold.deletions ||
        now.getTime() >= fold.cardsUntil
      ) {
        const all = deps.cards();
        Object.assign(fold, readVisibleCards(all, now, d.refs));
        fold.sendsStarted = sendsStartedOf(all);
        fold.sentBy = sentByCardOf(all, sources);
        fold.sentTranslations = sentTranslationsOf(all, sources);
      } else if (fold.cards.size > 0) {
        // A payment draft's cited message deleted at its source writes nothing of Life's: re-check the cards kept.
        fold.cards = withoutUnsafeCardsOf(fold.cards);
      }
      Object.assign(fold, {
        ownerRequestsStamp,
        deletions: d,
        life: through.chats,
        marks,
        peopleStamp,
        sources: names,
        syncSeq: sync.seq,
      });
    } else {
      const all = deps.cards();
      fold = {
        ...foldWhole(sources, named, at),
        ...readVisibleCards(all, now, d.refs),
        ownerRequestsStamp,
        deletions: d,
        life: through.chats,
        marks,
        people: keptPeople(await deps.people()),
        peopleStamp,
        sendsStarted: sendsStartedOf(all),
        sentBy: sentByCardOf(all, sources),
        sentTranslations: sentTranslationsOf(all, sources),
        sources: names,
        syncSeq: sync.seq,
      };
    }
    const readings = readFilterReadings(messagingOf).chats;
    const filtering = filteringOf({
      deletions: d,
      entries: fold.entries.values(),
      filters: chatFiltersOf(marksFile),
      marks,
      messagingOf,
      now,
      readings,
    });
    const stampParts: unknown[] = [
      names,
      [...fold.cursors].map(([name, c]) => [name, c.at]),
      through.seq,
      filtering.filters,
      [...filtering.caught],
      [...filtering.toRead],
      marks,
      notifyPeople,
      notifySources,
      ...(hiddenMatters && Object.keys(hiddenMatters).length > 0
        ? [hiddenMatters]
        : []),
      peopleStamp,
      requestLogStamp,
      sync.seq,
      [...sync.reach],
      contentStampOf(d),
      contentStampOf(pictures),
      contentStampOf(handlePictures),
    ];
    for (const part of cardsStampOf(fold)) {
      stampParts.push(part);
    }
    // A part of a card's send taken tags its message (`withSendsInFlight`) with no stored write.
    for (const [card, sent] of cardSendsInFlight()) {
      stampParts.push([card, sent.ids]);
    }
    return {
      cards: fold.cards,
      deletions: d,
      entries: fold.entries,
      fileTexts: deps.fileTexts,
      /** His chat filters, what they keep out of his list now and why (`filteringOf`), with the readings behind it. */
      filtering: { ...filtering, readings },
      handlePictures,
      hidden: hiddenSubjectsOf(
        marksFile,
        fold.people.canon ?? ((ref: string) => ref)
      ),
      marks,
      matters: hiddenMatters ?? {},
      messagingOf,
      /** His notify and sound marks on a person and on a network (`chat-marks.json`), each absent while unset. */
      notify: { people: notifyPeople, sources: notifySources },
      people: fold.people,
      pictures,
      reach: sync.reach,
      sendsStarted: fold.sendsStarted,
      sentBy: withSendsInFlight(fold.sentBy, sources),
      sentTranslations: withSentTranslationsInFlight(
        fold.sentTranslations,
        sources
      ),
      sources,
      /** What the version is keyed on: every input the rows are folded from, typing never among them. */
      stamp: JSON.stringify(stampParts),
    };
  };
  // One read at a time: the phone's list and page asked together fold whole once, the second a warm read that sees
  // any write made meanwhile.
  const inTurn = oneAtATime();
  return () => inTurn(read);
}
export type ChatFoldNow = Awaited<
  ReturnType<ReturnType<typeof chatFoldReader>>
>;
