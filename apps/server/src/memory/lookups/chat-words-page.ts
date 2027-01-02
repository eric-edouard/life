import { DAY } from "../../core/clock";
import { newestDays } from "../../core/lists";
import { redact } from "../../core/redact";
import type { SourceEvent } from "../../records/source";
import type { Descriptor } from "../../sources/shared/contract";
import { readChatsStyleLines } from "../communication-styles/record-style-wants";
import { canonicalChatResolver } from "../communication-styles/style-samples";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { isGone, messageRefOf } from "../corrections/deletions";
import { chatTakesLinesOf } from "../owner-requests/draft-ask";
import { sentDraftsNow } from "../owner-requests/submitted-requests";
import type { People } from "../people/read-people";
import { meant, nameRefusalOf, readPeople } from "../people/read-people";
import type { TitledChat } from "../people/titled-chats";
import { chatLinesOf, namedSenderOf } from "../search/chat-hits";
import { localDate } from "../time/zone-store";
import type { Tables } from "../units/sources";
import {
  chatKeyNormalizerOf,
  enabledSources,
  isDirect,
  tables,
} from "../units/sources";
import { asData } from "../units/unit-lines";
import { clip, UNKNOWN } from "../units/units";
import {
  PAGE,
  readChatHistory,
  readWhoChats,
  scopedChatTargetOf,
} from "./chat-events";
import { MAIL_LIST, mailListPage } from "./mail-list";
import type { Candidate } from "./open-items";
import { owed } from "./open-items";

const readSafeTitleBefore = (
  desc: Descriptor,
  e: SourceEvent,
  before: Date,
  deletions: Deletions
): string | undefined => {
  const isHidden = (msgId: string): boolean =>
    isGone(messageRefOf(e.source, msgId), deletions) ||
    isGone(msgId, deletions);
  try {
    return desc.messaging?.titleBefore?.(e.chat, before, isHidden);
  } catch {
    return undefined;
  }
};

const readEventHistoricalTitle = (
  e: SourceEvent,
  desc: Descriptor,
  o: {
    before: Date;
    cache: Map<string, string | undefined>;
    deletions: Deletions;
    keyOf: (source: string, key: string) => string;
    titledMap: ReadonlyMap<string, string>;
  }
): string | undefined => {
  const canonical = o.keyOf(e.source, e.chat);
  const id = `${e.source}\0${canonical}`;
  if (o.cache.has(id)) {
    return o.cache.get(id);
  }
  const resolved =
    o.titledMap.get(id) ??
    readSafeTitleBefore(desc, { ...e, chat: canonical }, o.before, o.deletions);
  o.cache.set(id, resolved);
  return resolved;
};

const readHistoricalPageEvents = (
  page: readonly SourceEvent[],
  titled: readonly TitledChat[],
  liveSources: readonly Descriptor[],
  before: Date | undefined
): SourceEvent[] => {
  if (before === undefined) {
    return [...page];
  }
  const byName = new Map(liveSources.map((s) => [s.name, s]));
  const keyOf = chatKeyNormalizerOf(liveSources);
  const titledMap = new Map(
    titled.map((t) => [`${t.source}\0${keyOf(t.source, t.key)}`, t.title])
  );
  const cache = new Map<string, string | undefined>();
  const deletions = deletionsNow();
  return page.map((e) => {
    const desc = byName.get(e.source);
    if (desc?.messaging?.hasLiveOnlyChatName === true) {
      return { ...e, chatName: undefined };
    }
    if (desc?.messaging?.titleBefore === undefined) {
      return e;
    }
    return {
      ...e,
      chatName: readEventHistoricalTitle(e, desc, {
        before,
        cache,
        deletions,
        keyOf,
        titledMap,
      }),
    };
  });
};

const boundsSuffixOf = (bounds?: { from?: string; to?: string }): string =>
  [
    bounds?.from !== undefined && bounds.from !== ""
      ? `\`from\` ${bounds.from}`
      : "",
    bounds?.to !== undefined && bounds.to !== "" ? `\`to\` ${bounds.to}` : "",
  ]
    .filter((part) => part !== "")
    .join(" and ");

const nextPageLinesOf = (
  next: string | undefined,
  titled: readonly TitledChat[],
  bounds?: { from?: string; to?: string }
): string[] => {
  if (next === undefined) {
    return [];
  }
  if (titled.length === 0) {
    return [`(earlier not shown: the same call with \`before\` ${next})`];
  }
  const byChat = titled.map((t) => `\`chat\` ${t.source}:${t.key}`).join(", ");
  const range = boundsSuffixOf(bounds);
  const withRange = range === "" ? "" : ` and ${range}`;
  if (titled.length === 1) {
    return [
      `(earlier not shown: read ${byChat} with \`before\` ${next}${withRange})`,
    ];
  }
  return [
    `(earlier not shown: the same call with \`before\` ${next} (or read ${byChat} with \`before\` ${next}${withRange}))`,
  ];
};

/** Matched-chat header lines for titled `read_chat_history --who` fallbacks, showing each chat's key, last indexed date, and sendability. */
export const readTitledChatLines = (
  titled: readonly TitledChat[],
  sendSources: readonly Descriptor[] = enabledSources()
): string[] =>
  titled.map((t) => {
    const takes = chatTakesLinesOf(
      t.key,
      sendSources.filter((s) => s.name === t.source)
    );
    const title = redact(t.title).replaceAll(/\s+/gu, " ").trim();
    const suffix = takes.length > 0 ? ` ${takes.join(" ")}` : "";
    return `(matched chat: ${t.source} ${t.key} "${title}", last ${t.lastDate}${suffix})`;
  });

/**
 * `bun life memory chats --who <name|handle> | --chat <id> [--from d] [--to d] [--before instant]`: the latest 200
 * messages inside the range, deleted ones included (marked deleted), today included. `--chat`: that chat, from
 * WhatsApp's and the bridges' archives and iMessage, 7 days without `from`. `--who`: a person (as `read_people_and_organizations` reads a name,
 * `meant`) or a handle no one is known by: their one-to-one chats and what they wrote in groups, found through their
 * units in the index (`readPersonUnits`), all history without `from`; a `--who` no one is known by that titles chats (`readChatsTitled`) reads those chats across all indexed history and lists each matched chat with its sendability. `before` (exclusive) pages back: each answer
 * names the next one.
 */
const chatPageSpanLinesOf = (o: {
  end: Date;
  from?: string;
  isFullHistory: boolean;
  shown: number;
  start: Date;
}): string[] => {
  const fromLabel = o.isFullHistory
    ? (o.from ?? "From the first")
    : localDate(o.start.toISOString());
  const head = `${fromLabel} to ${localDate(o.end.toISOString())} (the latest ${o.shown} messages)`;
  if (o.from !== undefined || o.isFullHistory) {
    return [head];
  }
  return [
    head,
    `(no \`from\`: ${Math.round((o.end.getTime() - o.start.getTime()) / DAY)} days; give \`from\` to read further back)`,
  ];
};

const readPageSlice = (
  res: ReturnType<typeof readWhoChats>,
  liveSources: readonly Descriptor[],
  before: string | undefined,
  limit = PAGE
): { next: string | undefined; page: SourceEvent[] } => {
  const { next, taken } = newestDays(
    res.events.toReversed(),
    (e) => e.at,
    limit,
    before
  );
  const historicalBefore =
    res.isHistoricalBefore && before !== undefined
      ? new Date(before)
      : undefined;
  return {
    next,
    page: readHistoricalPageEvents(
      taken.toReversed(),
      res.titled,
      liveSources,
      historicalBefore
    ),
  };
};

/** What a message cut to fit a page ends with. */
const CUT_MESSAGE = " [cut: too long for this page; `fetch` its id]";

/**
 * A page of messages: the latest 200 (`PAGE`), or the newest that fit `budget` characters whole, so a reader short of room
 * loses the oldest, never the newest, and pages back from the true edge. The newest instant alone over it is cut to fit.
 */
export async function readChatsPage(
  o: {
    before?: string;
    chat?: string;
    from?: string;
    to?: string;
    who?: string;
  },
  givenSources?: Partial<Tables["CHATS"]>,
  liveSources: readonly Descriptor[] = enabledSources(),
  budget = Number.POSITIVE_INFINITY
) {
  if (
    !(
      (typeof o.who === "string" && o.who !== "") ||
      (typeof o.chat === "string" && o.chat !== "")
    )
  ) {
    return null;
  }
  const people = await readPeople();
  // A caller that names its sources means a chat of theirs, whatever its key.
  if (o.chat === MAIL_LIST && givenSources === undefined) {
    return mailListPage(o, tables().SEARCHED_MAIL, people, budget);
  }
  const sources = givenSources ?? tables().CHATS;
  const target = scopedChatTargetOf(o.chat, sources);
  const query = { ...o, chat: target.chat };
  const before =
    typeof o.before === "string" && o.before !== ""
      ? new Date(o.before).toISOString()
      : undefined;
  const known =
    typeof o.who === "string" && o.who !== ""
      ? meant(o.who, people).known
      : undefined;
  const ref =
    typeof known === "string" && known !== ""
      ? `person:${known}`
      : `${UNKNOWN}${o.who}`;
  const res = readWhoChats(
    query,
    known,
    ref,
    query,
    before,
    target.sources,
    people,
    liveSources
  );
  if (
    res.person &&
    (typeof known !== "string" || known === "") &&
    res.events.length === 0
  ) {
    return asData([
      ...unread(res.failed),
      `(${nameRefusalOf(o.who as string, people)})`,
    ]);
  }
  const metaSources =
    target.source === undefined
      ? [...liveSources]
      : liveSources.filter((s) => s.name === target.source);
  const sent = sentDraftsNow();
  const canonicalChatOf = canonicalChatResolver();
  const style = await readChatsStyleLines(
    { chat: target.chat, source: target.source, sources: metaSources },
    typeof known === "string" && known !== "" ? ref : undefined,
    people,
    () => sent
  );
  const about =
    res.titled.length > 0
      ? readTitledChatLines(res.titled, liveSources)
      : chatTakesLinesOf(target.chat, metaSources);
  const textOfPage = (
    { next, page }: ReturnType<typeof readPageSlice>,
    isWhole = false
  ) =>
    asData([
      ...chatPageSpanLinesOf({
        end: res.end,
        from: o.from,
        isFullHistory: res.person || res.titled.length > 0,
        shown: isWhole ? PAGE : page.length,
        start: res.start,
      }),
      ...unread(res.failed),
      ...style,
      ...about,
      ...nextPageLinesOf(next, res.titled, { from: o.from, to: o.to }),
      ...chatLinesOf(page, people, undefined, sent, canonicalChatOf),
    ]);
  let slice = readPageSlice(res, liveSources, before);
  let text = textOfPage(slice, true);
  let limit = slice.page.length;
  while (text.length > budget && limit > 1) {
    limit = Math.max(
      1,
      Math.min(limit - 1, Math.floor((limit * budget) / text.length))
    );
    slice = readPageSlice(res, liveSources, before, limit);
    text = textOfPage(slice);
  }
  if (text.length > budget) {
    const { next, page } = slice;
    const bare = textOfPage({
      next,
      page: page.map((e) => ({ ...e, text: "" })),
    });
    const room = Math.floor((budget - bare.length) / page.length);
    text = textOfPage({
      next,
      page: page.map((e) => {
        const safe = redact(e.text);
        return safe.length <= room
          ? { ...e, text: safe }
          : {
              ...e,
              text: `${clip(safe, Math.max(1, room - CUT_MESSAGE.length))}${CUT_MESSAGE}`,
            };
      }),
    });
  }
  return text;
}

/** The sources that could not be read, said in one line; nothing when none. */
const unread = (names: string[]) =>
  names.length > 0 ? [`(could not read: ${names.join(", ")})`] : [];

/** How far back a chat counts as one he writes in (audit 5). */
const WROTE_DAYS = 60;

/**
 * The replies he owes up to `end` (`owed`, apps/server/src/memory/lookups/open-items.ts), as open items for `read_day`: in a 1:1 chat (its source can tell
 * a group) of his last 60 days, the last word is theirs. Who wrote is the person's name when Life has one.
 */
export async function repliesOwed(
  end: Date,
  existingPeople?: People
): Promise<Candidate[]> {
  const people = existingPeople ?? (await readPeople());
  const from = new Date(end.getTime() - WROTE_DAYS * DAY).toISOString();
  const { events } = readChatHistory(
    { from, to: end.toISOString() },
    tables().CHATS
  );
  const direct = (e: SourceEvent, others: number) =>
    isDirect(e.source, e.chat, others);
  return owed(events, direct).map((e) => ({
    at: e.at,
    id: e.id,
    kind: "reply",
    line: `- ${e.id} ${localDate(e.at)} reply owed: ${namedSenderOf(e, people)} wrote "${clip(redact(e.text).replaceAll(/\s+/g, " "), 200)}" (\`chats --chat ${e.chat}\`)`,
    person: people.resolve(e.sender, e.source) ?? undefined,
    said: localDate(e.at),
  }));
}
