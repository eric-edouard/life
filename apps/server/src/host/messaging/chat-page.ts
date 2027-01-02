import { z } from "zod";

import { byInstant } from "../../core/clock";
import { notDone } from "../../core/refused";
import { messageRefOf } from "../../memory/corrections/deletions";
import { chatRefOf, parseRef } from "../../memory/refs/refs";
import { decode, encode } from "../../memory/store/page-cursor";
import { enabledSources, idPartsOfSource } from "../../memory/units/sources";
import type { SourceEvent } from "../../records/source";
import { writtenContactKeyOf } from "../../sources/contacts/contacts";
import type { ChatMessage } from "../../wire/chat-message";
import { ChatCursor } from "../../wire/chat-message";
import type { ChatEntry, ChatFoldNow } from "./chat-fold";
import { withSendsShowing } from "./chat-fold";
import { personOfChat } from "./chat-list";
import { isPast, readIdOf } from "./chat-marks";
import { pageDraftsOf } from "./chat-page-drafts";
import type {
  CallSource,
  ChatPageRequest,
  Member,
  MessagingSourceOf,
  Read,
  Stream,
} from "./chat-page-messages";
import {
  headerOf,
  memberOf,
  pageMessagesShownOf,
  readFactsOf,
} from "./chat-page-messages";
import type { HiddenSubjects } from "./hidden-in-life";
import { NO_HIDDEN } from "./hidden-in-life";
import { pageTranslator } from "./message-translations";

export { chatLanguagesOf } from "./chat-page-messages";
export type { CallSource, ChatPageRequest } from "./chat-page-messages";

// A chat page (glossary, `read_messaging_chat_page`): one chat's history, or one person's 1:1 chats merged (a merged chat), newest
// first, paged by `(at, id)` keysets. A 1:1 chat's Phone & FaceTime calls (a source's `callsWith`, never its name) merge
// in by `at` as a second ordered stream over the same range, so one cursor bounds both. What he deleted is applied here
// (`chatMessagesShownOf`), after the cursors are taken from the rows as read, so a dropped message never breaks paging.

const LIMIT_MAX = 60;
// Past any message, and still an ISO instant that sorts as text (the archives compare `at` as text).
const FAR = new Date("9999-12-31T00:00:00.000Z");
const EPOCH = new Date(0);

/**
 * Each stream's rows (newest first, in its source's own order: only it knows how its ids tie, a bridged `…/10` is newer
 * than `…/9`) merged newest first: the newest head next, a tie across streams by `isPast`.
 */
function mergeNewestFirst(lists: Read[][]): Read[] {
  const heads = lists.map(() => 0);
  const headOf = (i: number) => lists[i]?.[heads[i] ?? 0];
  const out: Read[] = [];
  for (;;) {
    let best = -1;
    for (let i = 0; i < lists.length; i += 1) {
      const r = headOf(i);
      const kept = headOf(best);
      if (r && (!kept || isPast(r.m, kept.m))) {
        best = i;
      }
    }
    const next = headOf(best);
    if (!next) {
      return out;
    }
    out.push(next);
    heads[best] = (heads[best] ?? 0) + 1;
  }
}
const cursorOfRow = (m: ChatMessage): ChatCursor => ({ at: m.at, id: m.id });

/** A page cursor, opaque (`encode`d): one `{at, id}`, or (a merged chat) one per member chat ref. */
const PageCursor = z.union([ChatCursor, z.record(z.string(), ChatCursor)]);
function cursorOfPage(
  cursor: string | null | undefined
): ((key: string) => ChatCursor | undefined) | undefined {
  if (cursor === undefined || cursor === null || cursor === "") {
    return undefined;
  }
  const c = decode(cursor, PageCursor);
  const single = ChatCursor.safeParse(c);
  if (single.success) {
    return () => single.data;
  }
  const byStream = z.record(z.string(), ChatCursor).parse(c);
  return (key) => byStream[key];
}

/** A call as its chat page shows it: a call line. */
const callMessageOf = (e: SourceEvent, chat: string): ChatMessage => ({
  at: e.at,
  call: {
    missed: e.phoneCall?.seconds === 0,
    seconds: e.phoneCall?.seconds ?? null,
    video: Boolean(e.phoneCall?.video),
  },
  chat,
  deleted: null,
  delivery: null,
  edited: null,
  files: [],
  fromMe: e.fromMe,
  id: e.id,
  kind: "call",
  link: null,
  reactions: [],
  replyTo: null,
  sender: e.sender,
  senderName: e.chatName ?? null,
  sticker: null,
  text: "",
});

/**
 * The calls stream of a 1:1 page: each call source's calls with the contact keys of `handles`, over `[since, before)`,
 * raw (deletions are applied with the page's).
 */
function callStream(
  callSources: CallSource[],
  keys: string[],
  chat: string,
  range: () => { before: Date; since: Date }
): Stream[] {
  if (keys.length === 0) {
    return [];
  }
  return callSources.flatMap((s) =>
    s.callsWith
      ? [
          {
            key: `calls:${s.name}`,
            read: ({ after, before }) => {
              const r = range();
              return (s.callsWith?.(keys, r.since, r.before) ?? [])
                .map((e) => callMessageOf(e, chat))
                .filter(
                  (m): boolean =>
                    (!before || isPast(before, m)) &&
                    (!after || isPast(m, after))
                )
                .sort((x, y) => (isPast(x, y) ? -1 : 1));
            },
            source: s.name,
          },
        ]
      : []
  );
}

/** The contact key a 1:1 chat's one handle is written under, as a call's is: none for a group or a handle with none. */
const contactKeyOfChat = (
  e: ChatEntry | undefined,
  s: MessagingSourceOf
): string | undefined => {
  const handle = e?.summary.members[0];
  return e &&
    !e.summary.isGroup &&
    e.summary.members.length === 1 &&
    handle !== undefined
    ? writtenContactKeyOf(handle, Boolean(s.hasPhoneHandles))
    : undefined;
};

/**
 * A page over several streams, keyset per stream (`cursorOf`): before (newest first, the default) or after a cursor. The
 * chat streams are read first; the calls' range is then what the chat rows span, to the end where a stream ran out.
 */
function pageOver(
  chats: Stream[],
  calls: (range: { before: Date; since: Date }) => Stream[],
  cursorOf: ((key: string) => ChatCursor | undefined) | undefined,
  direction: "before" | "after",
  limit: number
) {
  const at = (s: Stream) => {
    const c = cursorOf?.(s.key);
    return c ? { [direction]: c } : {};
  };
  const chatRows = chats.map((s) => ({ rows: s.read(at(s)), s }));
  const full = chatRows.filter((x) => x.rows.length >= limit);
  const plus1 = (iso: string) => new Date(Date.parse(iso) + 1);
  const cursors = chats.flatMap((s) => cursorOf?.(s.key) ?? []);
  const cursorAts = cursors.map((c) => c.at).sort(byInstant);
  const latestCursorAt = cursorAts.at(-1);
  const earliestCursorAt = cursorAts[0];
  const oldestFullAt = full
    .flatMap((x) => {
      const lastAt = x.rows.at(-1)?.at;
      return lastAt === undefined ? [] : [lastAt];
    })
    .sort(byInstant)
    .at(-1);
  const newestFullAt = full
    .flatMap((x) => {
      const firstAt = x.rows[0]?.at;
      return firstAt === undefined ? [] : [firstAt];
    })
    .sort(byInstant)[0];
  const range =
    direction === "before"
      ? {
          before: latestCursorAt !== undefined ? plus1(latestCursorAt) : FAR,
          since: oldestFullAt !== undefined ? new Date(oldestFullAt) : EPOCH,
        }
      : {
          before: newestFullAt !== undefined ? plus1(newestFullAt) : FAR,
          since:
            earliestCursorAt !== undefined ? new Date(earliestCursorAt) : EPOCH,
        };
  const callStreams = calls(range);
  const all = mergeNewestFirst([
    ...chatRows.map(({ rows, s }) => rows.map((m) => ({ m, stream: s }))),
    ...callStreams.map((s) => s.read(at(s)).map((m) => ({ m, stream: s }))),
  ]);
  const taken =
    direction === "before" ? all.slice(0, limit) : all.slice(-limit);
  const isEnd = all.length <= limit && full.length === 0;
  return { isEnd, streams: [...chats, ...callStreams], taken };
}

/** Each stream's cursor after `taken`: its own row at `pick` (oldest or newest) taken, else the page's boundary row. */
function cursorsAfter(
  streams: Stream[],
  taken: Read[],
  pick: "oldest" | "newest"
): Record<string, ChatCursor> {
  const boundary = pick === "oldest" ? taken.at(-1) : taken[0];
  if (!boundary) {
    return {};
  }
  return Object.fromEntries(
    streams.map((s) => {
      const own = taken.filter((r) => r.stream === s);
      const row = (pick === "oldest" ? own.at(-1) : own[0]) ?? boundary;
      return [s.key, cursorOfRow(row.m)];
    })
  );
}

/** A page centred on one message (`around`, a message ref of that chat's source) of one chat, with the calls of the range it spans. */
function aroundPage(
  members: Member[],
  chats: Stream[],
  calls: (range: { before: Date; since: Date }) => Stream[],
  around: string,
  limit: number
): ReturnType<typeof pageOver> {
  const [member] = members;
  const [stream] = chats;
  if (!(member && stream) || members.length > 1) {
    throw new Error("Not done: around takes one chat.");
  }
  const id = readIdOf(around, member.source.name);
  const rows = member.m.page(member.key, { around: id }, limit);
  const callStreams = calls({
    before: new Date(Date.parse(rows[0]?.at ?? FAR.toISOString()) + 1),
    since: new Date(rows.at(-1)?.at ?? EPOCH),
  });
  const taken = mergeNewestFirst([
    rows.map((m) => ({ m, stream })),
    ...callStreams.map((s) => s.read({}).map((m) => ({ m, stream: s }))),
  ]);
  // Only report `hasNewer` (a non-null `later` cursor) when a newer message or call actually exists past `taken[0]`.
  const newestRow = rows[0];
  const newestTaken = taken[0]?.m;
  const hasNewerMessage =
    newestRow !== undefined &&
    member.m.page(member.key, { after: cursorOfRow(newestRow) }, 1).length > 0;
  const hasNewerCall =
    !hasNewerMessage &&
    newestTaken !== undefined &&
    calls({
      before: FAR,
      since: new Date(Date.parse(newestTaken.at)),
    }).some((s) => s.read({ after: cursorOfRow(newestTaken) }).length > 0);
  return {
    isEnd: !(hasNewerMessage || hasNewerCall),
    streams: [...chats, ...callStreams],
    taken,
  };
}

/** One chat's read points as message refs: his (the later of the network's and Life's), and theirs; none on a merged page. */
function readThroughOf(member: Member | undefined) {
  const e = member?.entry;
  const refOf = (id: string | null | undefined): string | null =>
    member && id !== undefined && id !== null && id !== ""
      ? messageRefOf(member.source.name, id)
      : null;
  return {
    delivered: refOf(e?.through?.delivered),
    mine: refOf(e?.mine?.id),
    theirs: refOf(e?.through?.theirs),
  };
}

/**
 * A page's cursors and whether it is the chat's start: `earlier` past its oldest row, `later` past its newest, none where
 * nothing is left that way. One chat's streams share one keyset, so its cursor is the page's own end row, which bounds
 * every stream; a merged page's has one per stream.
 */
function endsOf(
  page: ReturnType<typeof pageOver>,
  single: boolean,
  direction: "before" | "after" | "around",
  hasBefore: boolean
) {
  const cursorAt = (pick: "oldest" | "newest"): string | null => {
    const end = pick === "oldest" ? page.taken.at(-1) : page.taken[0];
    if (!end) {
      return null;
    }
    return single
      ? encode(cursorOfRow(end.m))
      : encode(cursorsAfter(page.streams, page.taken, pick));
  };
  const isStart = direction === "before" && page.isEnd;
  const hasNewer =
    (direction === "around" && !page.isEnd) ||
    (direction === "before" && hasBefore) ||
    (direction === "after" && !page.isEnd);
  return {
    earlier: isStart ? null : cursorAt("oldest"),
    isStart,
    later: hasNewer ? cursorAt("newest") : null,
    resume: cursorAt("newest"),
  };
}

/** The page's chats: the one asked, or the person's 1:1 chats, newest first (filtering independently hidden member chats unless `includeHidden`). */
const membersOf = (
  fold: ChatFoldNow,
  request: ChatPageRequest,
  hidden: HiddenSubjects = NO_HIDDEN
) => {
  if (
    request.chat !== undefined &&
    request.chat !== null &&
    request.chat !== ""
  ) {
    return [memberOf(fold, request.chat)];
  }
  const canon = fold.people.canon ?? ((ref: string) => ref);
  const target =
    request.person !== undefined &&
    request.person !== null &&
    request.person !== ""
      ? canon(request.person)
      : null;
  return [...fold.entries.values()]
    .filter((e) => {
      const p = personOfChat(e, fold.people);
      // Always exclude independently hidden member chats unless `includeHidden` cleared `hidden` to `NO_HIDDEN`.
      return (
        p !== null &&
        target !== null &&
        canon(p) === target &&
        !hidden.chats.has(e.ref)
      );
    })
    .sort((a, b) => byInstant(b.summary.last.at, a.summary.last.at))
    .map((e) => memberOf(fold, e.ref));
};

/**
 * The chat holding the message a ref names, for a page asked by `around` alone (a tapped `msg:` link): its source's read
 * id, or its own lookup where the id carries no chat (iMessage). Refused for a chat Messaging lists no more.
 */
function chatAround(fold: ChatFoldNow, around: string) {
  const ref = parseRef(around);
  if ("error" in ref || ref.kind !== "message") {
    throw notDone(`"${around}" is no message.`);
  }
  const { message, source } = ref;
  const chat =
    idPartsOfSource(source, message)?.chat ??
    fold.messagingOf(source)?.chatOfMessage?.(message);
  const member =
    chat === undefined ? undefined : memberOf(fold, chatRefOf(source, chat));
  if (!member?.entry) {
    throw notDone(`no chat Messaging lists holds "${around}".`);
  }
  return member.ref;
}

/**
 * A chat page (`read_messaging_chat_page`), over the fold `readFold` keeps and each source in `callSources` with calls: one chat
 * (`chat`) or one person's 1:1 chats merged (`person`), before, after or around a message, at most 60. `around` alone
 * reads the chat holding that message. `isOwnersApp`: his own app reads it, so the translations it lacks are asked for (`pageTranslator`).
 */
export function chatPageReader(
  readFold: () => Promise<ChatFoldNow>,
  callSources: () => CallSource[] = () =>
    enabledSources().filter((d) => d.callsWith),
  readTranslations = pageTranslator()
) {
  return async (asked: ChatPageRequest, isOwnersApp = false) => {
    const named = [asked.chat, asked.person].filter(Boolean).length;
    const isByMessage = named === 0 && Boolean(asked.around);
    if (!isByMessage && named !== 1) {
      throw new Error("Not done: name exactly one of chat or person.");
    }
    const limit = Math.min(asked.limit ?? 50, LIMIT_MAX);
    const fold = await readFold();
    const hidden = asked.includeHidden === true ? NO_HIDDEN : fold.hidden;
    const request = isByMessage
      ? { ...asked, chat: chatAround(fold, asked.around ?? "") }
      : asked;
    const members = membersOf(fold, request, hidden);
    const pageChat = members[0]?.ref ?? "";
    const keys = [
      ...new Set(
        members.flatMap((x) => contactKeyOfChat(x.entry, x.source) ?? [])
      ),
    ];
    const chats: Stream[] = members.map((x) => ({
      key: x.ref,
      read: (at) => x.m.page(x.key, at, limit),
      source: x.source.name,
    }));
    const calls = (range: { before: Date; since: Date }) =>
      callStream(callSources(), keys, pageChat, () => range);
    let direction: "before" | "after" | "around" = "before";
    if ((request.around ?? "") !== "") {
      direction = "around";
    } else if ((request.after ?? "") !== "") {
      direction = "after";
    }
    const page =
      direction === "around"
        ? aroundPage(members, chats, calls, request.around ?? "", limit)
        : pageOver(
            chats,
            calls,
            cursorOfPage(request[direction]),
            direction,
            limit
          );
    // What a send in flight already shows here is that card's, before its network said so.
    const sent = members.reduce(
      (known, x) => {
        const keyOf = x.m.readChatKeyOf();
        return withSendsShowing(
          known,
          fold.sendsStarted,
          x.source.name,
          (chat) => keyOf(chat) === x.key,
          page.taken.filter((r) => r.stream.key === x.ref).map((r) => r.m)
        );
      },
      { sentBy: fold.sentBy, sentTranslations: fold.sentTranslations }
    );
    const shown = { ...fold, ...sent };
    const single = members.length === 1;
    const ends = endsOf(page, single, direction, Boolean(request.before));
    return {
      chat: headerOf(fold, request, members, hidden),
      drafts: await pageDraftsOf(fold, members),
      ...ends,
      messages: pageMessagesShownOf(
        shown,
        page.taken,
        members,
        fold.fileTexts(),
        await readFactsOf(page.taken),
        await readTranslations(
          shown,
          members.map((x) => ({
            chat: x.ref,
            key: x.key,
            messages: page.taken
              .filter((r) => r.stream.key === x.ref)
              .map((r) => r.m),
            source: x.source.name,
          })),
          isOwnersApp
        ),
        hidden
      ),
      readThrough: readThroughOf(single ? members[0] : undefined),
    };
  };
}
