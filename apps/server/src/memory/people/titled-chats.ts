import { clock, DAY } from "../../core/clock";
import type { SourceName } from "../../core/source-name";
import type { SourceEvent } from "../../records/source";
import type { Descriptor } from "../../sources/shared/contract";
import type { ChatMessage } from "../../wire/chat-message";
import { chatMessagesShownOf } from "../corrections/chat-deletions";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import {
  deletedEventsOf,
  isGone,
  messageRefOf,
} from "../corrections/deletions";
import { holdsName } from "../identity/unit-names";
import { readIndex } from "../store/read-index";
import { localDate } from "../time/zone-store";
import { readUnitDays } from "../units/read-units";
import type { Tables } from "../units/sources";
import { chatKeyNormalizerOf } from "../units/sources";
import { lifeChat } from "../units/units";

/** How many chats `readChatsTitled` names at most. */
const TITLED = 5;

/** Said when the index predates `units.chat`: it is rebuilt within the minute (`readStaleness`). */
const REBUILDING =
  "Life is rebuilding its index of chat titles: read again in a minute.";

/** Batch size when walking backward past owner-deleted or post-cutoff messages in live discovery. */
const LIVE_PROBE_PAGE = 50;

/** Ten-year bounded horizon for on-demand live titled-chat discovery (`readLiveChatsForSource`). */
const LIVE_TITLED_DAYS = 3650;

type KeyOf = (source: string, key: string) => string;

interface LiveSourceReadCtx {
  deletions: Deletions;
  failed?: Set<string>;
  keyOf: KeyOf;
  read: (from: Date, to?: Date) => SourceEvent[];
}

interface LiveDiscoveryContext {
  before?: Date;
  chat?: string;
  deletions: Deletions;
  failed?: Set<string>;
  indexedTitles: ReadonlyMap<string, string>;
  isHistoricalBefore?: boolean;
  keyOf: KeyOf;
  sources?: Partial<Tables["CHATS"]>;
}

const nextProbeCursorOf = (
  batch: readonly { at: string; id: string }[],
  cursor: { at: string; id: string } | undefined
): { at: string; id: string } | undefined => {
  const oldest = batch.at(-1);
  if (
    batch.length < LIVE_PROBE_PAGE ||
    oldest === undefined ||
    (cursor !== undefined && oldest.at === cursor.at && oldest.id === cursor.id)
  ) {
    return undefined;
  }
  return { at: oldest.at, id: oldest.id };
};

const readVisiblePageMessage = (
  s: Descriptor,
  chat: string,
  deletions: Deletions,
  before?: Date
): ChatMessage | undefined => {
  let step: { at: string; id: string } | "first" | undefined =
    before === undefined ? "first" : { at: before.toISOString(), id: "" };
  while (step !== undefined) {
    const cursor = step === "first" ? undefined : step;
    const batch =
      s.messaging?.page(
        chat,
        cursor === undefined ? {} : { before: cursor },
        LIVE_PROBE_PAGE
      ) ?? [];
    const [shown] = chatMessagesShownOf(s.name, batch, deletions);
    if (shown !== undefined) {
      return shown;
    }
    step = nextProbeCursorOf(batch, cursor);
  }
  return undefined;
};

const readLiveVisibleLast = (
  s: Descriptor,
  chat: string,
  last: ChatMessage,
  o: { before?: Date; deletions: Deletions; failed?: Set<string> }
): ChatMessage | undefined => {
  const isBefore = o.before === undefined || last.at < o.before.toISOString();
  if (isBefore && chatMessagesShownOf(s.name, [last], o.deletions).length > 0) {
    return last;
  }
  try {
    return readVisiblePageMessage(s, chat, o.deletions, o.before);
  } catch {
    o.failed?.add(s.name);
    return undefined;
  }
};

const readSourceTitleOutcome = (
  source: SourceName,
  chat: string,
  span: { fromAt: string; toAt: string },
  o: LiveSourceReadCtx
): { found: boolean; title: string | undefined } => {
  const target = o.keyOf(source, chat);
  try {
    const matched = deletedEventsOf(
      source,
      o.read(new Date(span.fromAt), new Date(Date.parse(span.toAt) + 1)),
      o.deletions
    ).filter((e) => e.source === source && o.keyOf(source, e.chat) === target);
    return {
      found: matched.length > 0,
      title: matched.findLast(
        (e) => typeof e.chatName === "string" && e.chatName !== ""
      )?.chatName,
    };
  } catch {
    o.failed?.add(source);
    return { found: true, title: "" };
  }
};

const readSourceTitleIn = (
  source: SourceName,
  chat: string,
  span: { fromAt: string; toAt: string },
  o: LiveSourceReadCtx
): string | undefined => readSourceTitleOutcome(source, chat, span, o).title;

const readBatchSourceTitle = (
  s: Descriptor,
  chat: string,
  batch: ChatMessage[],
  o: LiveSourceReadCtx
): string | undefined => {
  const shown = chatMessagesShownOf(s.name, batch, o.deletions);
  const [newest] = shown;
  const oldest = shown.at(-1);
  return newest === undefined || oldest === undefined
    ? undefined
    : readSourceTitleIn(
        s.name,
        chat,
        { fromAt: oldest.at, toAt: newest.at },
        o
      );
};

const readWalkedSourceTitle = (
  s: Descriptor,
  chat: string,
  startAt: { at: string; id: string },
  o: LiveSourceReadCtx
): string | undefined => {
  let cursor: { at: string; id: string } | undefined = startAt;
  while (cursor !== undefined) {
    const batch =
      s.messaging?.page(chat, { before: cursor }, LIVE_PROBE_PAGE) ?? [];
    const found = readBatchSourceTitle(s, chat, batch, o);
    if (found !== undefined) {
      return found;
    }
    cursor = nextProbeCursorOf(batch, cursor);
  }
  return undefined;
};

const readSourceLiveTitle = (
  s: Descriptor,
  chat: string,
  visible: ChatMessage,
  o: LiveSourceReadCtx
): string | undefined => {
  try {
    return (
      readSourceTitleIn(
        s.name,
        chat,
        { fromAt: visible.at, toAt: visible.at },
        o
      ) ?? readWalkedSourceTitle(s, chat, { at: visible.at, id: visible.id }, o)
    );
  } catch {
    o.failed?.add(s.name);
    return "";
  }
};

const readProvenTitleBefore = (
  s: Descriptor,
  chat: string,
  before: Date,
  o: { deletions: Deletions; failed?: Set<string> }
): string => {
  const isHidden = (id: string): boolean =>
    isGone(messageRefOf(s.name, id), o.deletions) || isGone(id, o.deletions);
  try {
    return s.messaging?.titleBefore?.(chat, before, isHidden) ?? "";
  } catch {
    o.failed?.add(s.name);
    return "";
  }
};

const readScopedChatReader = (
  s: Descriptor,
  chat: string,
  o: LiveDiscoveryContext
): ((from: Date, to?: Date) => SourceEvent[]) | undefined => {
  const sourceRead = o.sources?.[s.name];
  const readChat = sourceRead?.readChat;
  return readChat === undefined
    ? sourceRead
    : (from: Date, to?: Date): SourceEvent[] => readChat(chat, from, to);
};

const readLiveOnlyFallbackTitle = (
  s: Descriptor,
  c: { chat: string; name: string | null },
  visible: ChatMessage,
  o: LiveDiscoveryContext
): string => {
  const read = readScopedChatReader(s, c.chat, o);
  const indexed =
    o.indexedTitles.get(`${s.name}\0${o.keyOf(s.name, c.chat)}`) ?? "";
  if (read === undefined) {
    return indexed;
  }
  const outcome = readSourceTitleOutcome(
    s.name,
    c.chat,
    { fromAt: visible.at, toAt: visible.at },
    { deletions: o.deletions, failed: o.failed, keyOf: o.keyOf, read }
  );
  return outcome.found ? (outcome.title ?? "") : indexed;
};

const readFallbackLiveTitle = (
  s: Descriptor,
  c: { chat: string; name: string | null },
  visible: ChatMessage,
  o: LiveDiscoveryContext
): string => {
  const read = readScopedChatReader(s, c.chat, o);
  const fromSource =
    read === undefined
      ? undefined
      : readSourceLiveTitle(s, c.chat, visible, {
          deletions: o.deletions,
          failed: o.failed,
          keyOf: o.keyOf,
          read,
        });
  return (
    fromSource ??
    o.indexedTitles.get(`${s.name}\0${o.keyOf(s.name, c.chat)}`) ??
    (read === undefined ? (c.name ?? "") : "")
  );
};

const readLiveTitleAt = (
  s: Descriptor,
  c: { chat: string; last: ChatMessage; name: string | null },
  visible: ChatMessage,
  o: LiveDiscoveryContext
): string => {
  const isHistoricalCutoff =
    o.isHistoricalBefore ??
    (o.before !== undefined && o.before.getTime() < clock().getTime());
  if (s.messaging?.hasLiveOnlyChatName === true) {
    if (isHistoricalCutoff || visible.id !== c.last.id) {
      return "";
    }
    return c.name === null || c.name === ""
      ? readLiveOnlyFallbackTitle(s, c, visible, o)
      : c.name;
  }
  if (
    visible.id === c.last.id &&
    visible.kind !== "sticker" &&
    !isHistoricalCutoff &&
    o.deletions.refs.size === 0
  ) {
    return c.name ?? "";
  }
  if (s.messaging?.titleBefore !== undefined) {
    return readProvenTitleBefore(
      s,
      c.chat,
      o.before ?? new Date(Date.parse(visible.at) + 1),
      o
    );
  }
  return readFallbackLiveTitle(s, c, visible, o);
};

const readLiveChatCandidate = (
  s: Descriptor,
  c: { chat: string; last: ChatMessage; name: string | null },
  o: LiveDiscoveryContext
): TitledChat[] => {
  const key = o.keyOf(s.name, c.chat);
  if (
    c.chat === lifeChat() ||
    (o.chat !== undefined && key !== o.keyOf(s.name, o.chat))
  ) {
    return [];
  }
  const visible = readLiveVisibleLast(s, c.chat, c.last, o);
  return visible === undefined
    ? []
    : [
        {
          key,
          lastDate: localDate(visible.at),
          source: s.name,
          title: readLiveTitleAt(s, c, visible, o),
        },
      ];
};

const readLiveChatsForSource = (
  s: Descriptor,
  o: LiveDiscoveryContext
): TitledChat[] => {
  if (s.messaging === undefined) {
    return [];
  }
  const since = new Date(
    (o.before ?? clock()).getTime() - LIVE_TITLED_DAYS * DAY
  );
  let list: ReturnType<NonNullable<Descriptor["messaging"]>["chatList"]>;
  try {
    list = s.messaging.chatList(since);
  } catch {
    o.failed?.add(s.name);
    return [];
  }
  return list.flatMap((c) => readLiveChatCandidate(s, c, o));
};

const mergeTitledChats = (
  indexed: readonly TitledChat[],
  live: readonly TitledChat[],
  title: string
): TitledChat[] => {
  const seen = new Set<string>();
  const ordered = [...live, ...indexed].sort(
    (a, b) => b.lastDate.localeCompare(a.lastDate) || a.key.localeCompare(b.key)
  );
  return ordered
    .filter((t) => {
      const id = `${t.source}\0${t.key}`;
      if (seen.has(id)) {
        return false;
      }
      seen.add(id);
      return true;
    })
    .filter((t) => holdsName(t.title, [title]))
    .slice(0, TITLED);
};

type IndexedTitledRow = Readonly<{
  chat: string;
  lastDate: string;
  lastTitle: string;
  priorDate: string;
  priorTitle: string;
  source: SourceName;
}>;

interface IndexedTitledCtx {
  before?: Date;
  beforeDay: string;
  chat?: string;
  indexedTitles: Map<string, string>;
  keyOf: KeyOf;
}

type RawTitledCandidate = TitledChat & { rawKey: string };

const tiedDaysOf = (candidates: readonly RawTitledCandidate[]): string[] => {
  const seen = new Set<string>();
  const tied = new Set<string>();
  for (const c of candidates) {
    const slot = `${c.source}\0${c.key}\0${c.lastDate}`;
    if (seen.has(slot)) {
      tied.add(c.lastDate);
    }
    seen.add(slot);
  }
  return [...tied];
};

const readSameDayEnds = (
  candidates: readonly RawTitledCandidate[],
  cutoffIso?: string
): Map<string, string> => {
  const days = tiedDaysOf(candidates);
  const ends = new Map<string, string>();
  const units =
    days.length === 0
      ? []
      : readUnitDays(days).filter(
          (u) => cutoffIso === undefined || u.start < cutoffIso
        );
  for (const u of units) {
    const id = `${u.source}\0${u.key}\0${u.date}`;
    const prev = ends.get(id);
    if (prev === undefined || u.end > prev) {
      ends.set(id, u.end);
    }
  }
  return ends;
};

const dedupeIndexedByKey = (
  candidates: readonly RawTitledCandidate[],
  title: string,
  indexedTitles: Map<string, string>,
  cutoffIso?: string
): TitledChat[] => {
  const ends = readSameDayEnds(candidates, cutoffIso);
  const rankOf = (c: RawTitledCandidate): string =>
    ends.get(`${c.source}\0${c.rawKey}\0${c.lastDate}`) ?? c.lastDate;
  const byKey = new Map<string, TitledChat>();
  const oldestFirst = candidates
    .toSorted((a, b) => rankOf(b).localeCompare(rankOf(a)))
    .toReversed();
  for (const { rawKey: _raw, ...t } of oldestFirst) {
    const id = `${t.source}\0${t.key}`;
    byKey.set(id, t);
    indexedTitles.set(id, t.title);
  }
  return [...byKey.values()]
    .toReversed()
    .filter((t) => holdsName(t.title, [title]));
};

const readCutoffIndexed = (
  rows: readonly IndexedTitledRow[],
  title: string,
  o: IndexedTitledCtx
): TitledChat[] => {
  const cutoffIso = o.before?.toISOString();
  const cutoffKeys =
    cutoffIso !== undefined && rows.some((u) => u.lastDate === o.beforeDay)
      ? new Set(
          readUnitDays([o.beforeDay])
            .filter((unit) => unit.start < cutoffIso)
            .map((unit) => `${unit.source}\0${unit.key}`)
        )
      : new Set<string>();
  const eligible = rows.flatMap((u): RawTitledCandidate[] => {
    const isBefore =
      cutoffIso === undefined ||
      u.lastDate !== o.beforeDay ||
      cutoffKeys.has(`${u.source}\0${u.chat}`);
    const lastDate = isBefore ? u.lastDate : u.priorDate;
    return lastDate === ""
      ? []
      : [
          {
            key: o.keyOf(u.source, u.chat),
            lastDate,
            rawKey: u.chat,
            source: u.source,
            title: isBefore ? u.lastTitle : u.priorTitle,
          },
        ];
  });
  return dedupeIndexedByKey(eligible, title, o.indexedTitles, cutoffIso);
};

const INDEXED_TITLED_SQL = `with ranked as (
  select source, chat, date, id, coalesce(title, '') as title,
    row_number() over (partition by source, chat order by date desc, id desc) as rn
  from units where chat is not null and source in (select value from json_each(?1)) and (?2 = '' or date <= ?2)
), prior as (
  select source, chat, date, coalesce(title, '') as title,
    row_number() over (partition by source, chat order by date desc, id desc) as rn
  from units where chat is not null and source in (select value from json_each(?1)) and ?2 != '' and date < ?2
)
select r.source, r.chat, r.date as lastDate, r.title as lastTitle,
  coalesce(p.date, '') as priorDate, coalesce(p.title, '') as priorTitle
from ranked r left join prior p on p.source = r.source and p.chat = r.chat and p.rn = 1
where r.rn = 1 order by r.date desc, r.id desc`;

const readIndexedTitled = (
  title: string,
  sources: readonly string[],
  o: IndexedTitledCtx
): TitledChat[] => {
  try {
    const rows =
      readIndex((db) =>
        db
          .query<IndexedTitledRow, [string, string]>(INDEXED_TITLED_SQL)
          .all(JSON.stringify(sources), o.beforeDay)
          .filter(
            (u) =>
              u.chat !== lifeChat() &&
              (o.chat === undefined ||
                o.keyOf(u.source, u.chat) === o.keyOf(u.source, o.chat))
          )
      ) ?? [];
    return readCutoffIndexed(rows, title, o);
  } catch (error) {
    if (String(error).includes("no such column: chat")) {
      throw new Error(REBUILDING, { cause: error });
    }
    throw error;
  }
};

const readVerifiedIndexed = (
  indexed: readonly TitledChat[],
  liveSources: readonly Descriptor[],
  o: Pick<LiveDiscoveryContext, "before" | "deletions" | "failed"> & {
    isHistoricalCutoff: boolean;
  }
): TitledChat[] => {
  if (!o.isHistoricalCutoff || o.before === undefined) {
    return [...indexed];
  }
  const byName = new Map(liveSources.map((s) => [s.name, s]));
  const bound = o.before;
  return indexed.flatMap((t): TitledChat[] => {
    const desc = byName.get(t.source);
    if (desc?.messaging?.titleBefore === undefined) {
      return [t];
    }
    const proven = readProvenTitleBefore(desc, t.key, bound, o);
    return proven === "" ? [] : [{ ...t, title: proven }];
  });
};

const indexedSourcesOf = (
  sources: readonly string[],
  liveSources: readonly Descriptor[],
  isHistoricalCutoff: boolean
): readonly string[] =>
  isHistoricalCutoff
    ? sources.filter((name) =>
        liveSources.every(
          (s) => s.name !== name || s.messaging?.hasLiveOnlyChatName !== true
        )
      )
    : sources;

/** A chat matched by title in the unit index (`readChatsTitled`). */
export interface TitledChat {
  key: string;
  lastDate: string;
  source: SourceName;
  title: string;
}

/**
 * The newest `TITLED` chats of `sources` (those readable now), less Life's own and, when given, all but `chat`, whose
 * newest title holds `title` as a whole word run (`holdsName`), each with its source, key, newest title and last date:
 * the fallback of `read_chat_history` with a `who` no unit of anyone holds. Merges indexed units with live messaging
 * chat lists (`liveSources`) so unindexed historical bridge threads are discovered too. An index from before
 * `units.chat` throws `REBUILDING`.
 */
export const readChatsTitled = (
  title: string,
  sources: readonly string[],
  chat?: string,
  o?: {
    before?: Date;
    failed?: Set<string>;
    isHistoricalBefore?: boolean;
    liveSources?: readonly Descriptor[];
    sources?: Partial<Tables["CHATS"]>;
  }
): TitledChat[] => {
  const beforeDay =
    o?.before === undefined ? "" : localDate(o.before.toISOString());
  const isHistoricalCutoff =
    o?.isHistoricalBefore ??
    (o?.before !== undefined && o.before.getTime() < clock().getTime());
  const liveSources = o?.liveSources ?? [];
  const keyOf = chatKeyNormalizerOf(liveSources);
  const indexedTitles = new Map<string, string>();
  const deletions = deletionsNow();
  const indexed = readVerifiedIndexed(
    readIndexedTitled(
      title,
      indexedSourcesOf(sources, liveSources, isHistoricalCutoff),
      { before: o?.before, beforeDay, chat, indexedTitles, keyOf }
    ),
    liveSources,
    { before: o?.before, deletions, failed: o?.failed, isHistoricalCutoff }
  );
  const allowed = new Set(sources);
  const live = liveSources
    .filter((s) => allowed.has(s.name))
    .flatMap((s) =>
      readLiveChatsForSource(s, {
        before: o?.before,
        chat,
        deletions,
        failed: o?.failed,
        indexedTitles,
        isHistoricalBefore: o?.isHistoricalBefore,
        keyOf,
        sources: o?.sources,
      })
    );
  return mergeTitledChats(indexed, live, title);
};
