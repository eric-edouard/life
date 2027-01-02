import { clock, DAY } from "../../core/clock";
import { readFileStamp } from "../../core/file-stamp";
import { oneAtATime } from "../../core/lock";
import { readStoreStamp } from "../../core/sqlite";
import { deletionsNow } from "../../memory/corrections/corrections";
import type { Deletions } from "../../memory/corrections/deletions";
import type { HandlePictureIndex, Party } from "../../memory/identity/party";
import {
  readChatPictureIndex,
  readHandlePictureIndex,
} from "../../memory/identity/party";
import { HOME_ARRIVAL } from "../../memory/intake/arrival-intake";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { readPeople, readPeopleStamp } from "../../memory/people/read-people";
import { chatRefOf } from "../../memory/refs/refs";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { readFiles } from "../../memory/units/read-files";
import { enabledSources } from "../../memory/units/sources";
import type { ChatMarks } from "../../records/chat-mark";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import type { Descriptor } from "../../sources/shared/contract";
import type {
  ChangeCursor,
  ChatCursor,
  ChatSummary,
  ReadThrough,
} from "../../wire/chat-message";
import { cardSendsInFlight } from "./card-sends-in-flight";
import type { SyncState } from "./chat-changes";
import { readSyncState } from "./chat-changes";
import type { VisibleCards } from "./chat-draft-visibility";
import {
  cardsStampOf,
  readVisibleCards,
  withoutUnsafeCardsOf,
} from "./chat-draft-visibility";
import { chatFiltersOf } from "./chat-filter-change";
import { filteringOf, readFilterReadings } from "./chat-filters";
import type {
  ChatEntry,
  ChatPeople,
  MessagingSource,
  SentTranslation,
} from "./chat-fold-sends";
import {
  drainChanged,
  sendsStartedOf,
  sentByCardOf,
  sentTranslationsOf,
  unreadOf,
  withSendsInFlight,
  withSentTranslationsInFlight,
} from "./chat-fold-sends";
import type { MessagingOf } from "./chat-marks";
import {
  chatOf,
  readChatMarks,
  readChatReadThrough,
  readOnceEach,
} from "./chat-marks";
import { hiddenSubjectsOf } from "./hidden-in-life";

export {
  drainChanged,
  UNREAD_READ_MAX,
  unreadOf,
  withSendsShowing,
} from "./chat-fold-sends";
export type {
  ChatEntry,
  ChatPeople,
  MessagingSource,
  SentTranslation,
  UnreadFrom,
} from "./chat-fold-sends";

// The chat fold (glossary "chat row"): every chat of every source with messaging reads, folded once per process over all
// time and kept, so pinned, muted and marked-unread chats that went quiet are always in it and a chat list page is a
// slice. A miss re-reads only the chats that moved: each source's own `changed` past the fold's cursor (read by the
// gateway itself, so the list moves while `chat-sync` is down, and only for a source whose stores moved), `chat-sync`'s
// in-place facts, and the chats whose marks or read-through changed. Its stamp moves with any of them, a card, the people
// stamp, a network reach, a deletion or a chat picture; typing never. A source turned on is folded alone; one turned off
// leaves.

/** How long a chat stays recent: older ones show read (no network read through is asked of them), unless marked in Life. */
const RECENT_MS = 30 * DAY;
/** A cold fold reads every chat, whatever its age (the gateway's list read over the `(chat, at)` index, `sources.md`). */
const EPOCH = new Date(0);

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
      JSON.stringify(value, (_key, v: unknown) =>
        v instanceof Map || v instanceof Set ? [...v] : v
      )
    ).toString(36);
    contentStamps.set(value, stamp);
  }
  return stamp;
}

/** What a fold reads at each call: the time, deletions, and the chats Life marked or read (their network read through is asked). */
interface FoldAt {
  d: Deletions;
  isMarked: (ref: string) => boolean;
  life: Record<string, ChatCursor>;
  now: Date;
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
