import { existsSync } from "node:fs";

import { z } from "zod";

import type { FilePart } from "../../core/chat-file-token";
import { byInstant } from "../../core/clock";
import { notDone } from "../../core/refused";
import { readMessagingSignals } from "../../core/settings";
import type { SourceName } from "../../core/source-name";
import {
  chatMessagesShownOf,
  isChatMessageCut,
  replyShownOf,
} from "../../memory/corrections/chat-deletions";
import { messageRefOf } from "../../memory/corrections/deletions";
import { chatRefOf, parseRef } from "../../memory/refs/refs";
import { decode, encode } from "../../memory/store/page-cursor";
import { filesReadSince } from "../../memory/units/gather";
import { enabledSources, idPartsOfSource } from "../../memory/units/sources";
import { annotationsForEntities } from "../../plugins/plugin-annotations";
import type { SourceEvent } from "../../records/source";
import { writtenContactKeyOf } from "../../sources/contacts/contacts";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import type { Descriptor } from "../../sources/shared/contract";
import { voiceServerMissing } from "../../voice-server/voice-server-call";
import type { ChatMessage, MessageTranslation } from "../../wire/chat-message";
import { ChatCursor, voiceNoteOf } from "../../wire/chat-message";
import type { ChatEntry, ChatFoldNow } from "./chat-fold";
import { withSendsShowing } from "./chat-fold";
import {
  chatOpenLinkOf,
  chatPictureOf,
  chatRowNameOf,
  marksInLifeOf,
  marksOf,
  partyKindOf,
  personOfChat,
  previewOf,
} from "./chat-list";
import { chatOf, foldedMarksOf, isPast, readIdOf } from "./chat-marks";
import { pageDraftsOf } from "./chat-page-drafts";
import type { HiddenSubjects } from "./hidden-in-life";
import {
  hasAnyHidden,
  isGroupSenderHidden,
  isPersonHidden,
  NO_HIDDEN,
} from "./hidden-in-life";
import type { MediaFacts } from "./media-facts";
import { readMediaFacts } from "./media-facts";
import { addressesIn } from "./message-addresses";
import { pageTranslator } from "./message-translations";

// A chat page (glossary, `read_messaging_chat_page`): one chat's history, or one person's 1:1 chats merged (a merged chat), newest
// first, paged by `(at, id)` keysets. A 1:1 chat's Phone & FaceTime calls (a source's `callsWith`, never its name) merge
// in by `at` as a second ordered stream over the same range, so one cursor bounds both. What he deleted is applied here
// (`chatMessagesShownOf`), after the cursors are taken from the rows as read, so a dropped message never breaks paging.

const LIMIT_MAX = 60;
// Past any message, and still an ISO instant that sorts as text (the archives compare `at` as text).
const FAR = new Date("9999-12-31T00:00:00.000Z");
const EPOCH = new Date(0);

/** A source whose calls merge into 1:1 chat pages (glossary "calls with"). */
export type CallSource = Pick<Descriptor, "callsWith" | "name">;

/** What `read_messaging_chat_page` asks: one of `chat` or `person` (neither with `around` alone), at most one of `before`, `after` or `around`. */
export interface ChatPageRequest {
  after?: string | null;
  around?: string | null;
  before?: string | null;
  chat?: string | null;
  /** Temporary UI reveal ("Show hidden"): keeps hidden group senders and independently hidden member chats visible. */
  includeHidden?: boolean;
  limit?: number;
  person?: string | null;
}

/** One stream of a page: a member chat, or the calls. */
interface Stream {
  key: string;
  read: (at: { after?: ChatCursor; before?: ChatCursor }) => ChatMessage[];
  source: SourceName;
}

/** A row as read, with the stream it came from. */
interface Read {
  m: ChatMessage;
  stream: Stream;
}

/**
 * Each stream's rows (newest first, in its source's own order: only it knows how its ids tie, a bridged `…/10` is newer
 * than `…/9`) merged newest first: the newest head next, a tie across streams by `isPast`.
 */
function mergeNewestFirst(lists: Read[][]): Read[] {
  const heads = lists.map(() => 0);
  const headOf = (i: number) => lists[i]?.[heads[i] ?? 0];
  const out: Read[] = [];
  while (true) {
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
  return "at" in c && typeof c.at === "string"
    ? () => c as ChatCursor
    : (key) => (c as Record<string, ChatCursor>)[key];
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
): string | undefined =>
  e && !e.summary.isGroup && e.summary.members.length === 1
    ? writtenContactKeyOf(
        e.summary.members[0] as string,
        Boolean(s.hasPhoneHandles)
      )
    : undefined;
type MessagingSourceOf = ChatFoldNow["sources"][number];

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
  const range =
    direction === "before"
      ? {
          before:
            cursors.length > 0
              ? plus1(
                  cursors
                    .map((c) => c.at)
                    .sort(byInstant)
                    .at(-1) as string
                )
              : FAR,
          since:
            full.length > 0
              ? new Date(
                  full
                    .map((x) => x.rows.at(-1)?.at as string)
                    .sort(byInstant)
                    .at(-1) as string
                )
              : EPOCH,
        }
      : {
          before:
            full.length > 0
              ? plus1(
                  full
                    .map((x) => x.rows[0]?.at as string)
                    .sort(byInstant)[0] as string
                )
              : FAR,
          since:
            cursors.length > 0
              ? new Date(cursors.map((c) => c.at).sort(byInstant)[0] as string)
              : EPOCH,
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

/** One chat reaction list as a page shows it: per emoji, how many, whether his, who. */
function reactionsOf(
  m: ChatMessage,
  nameOf: (handle: string) => string,
  isHiddenSender?: (handle: string) => boolean
) {
  const visible = isHiddenSender
    ? m.reactions.filter((r) => r.fromMe || !isHiddenSender(r.sender))
    : m.reactions;
  return [...Map.groupBy(visible, (r) => r.key)].map(([key, list]) => ({
    count: list.length,
    key,
    mine: list.some((r) => r.fromMe),
    names: list.map((r) => (r.fromMe ? "You" : nameOf(r.sender))),
  }));
}

/**
 * The files `shown` keeps of `stored` (the message as read), as a page names them: each by its part (sealed into a chat
 * file token by the connector), no Mac path, a photo's and video's size read off the file. A part numbers the stored
 * files, as each source's `fileOf` does, so a sibling file he deleted never shifts it. Only a document has a name to
 * show: a photo's, video's or voice note's is its network's, never sent.
 */
const filesOf = (
  stored: ChatMessage,
  shown: ChatMessage,
  facts: FactsOfFiles
) => {
  const others = stored.files
    .filter((f) => f.kind !== "sticker")
    .map((f) => f.ref);
  return shown.files.map(({ name, path: _, ref, ...f }) => {
    const part: FilePart =
      f.kind === "sticker" ? "sticker" : { file: others.indexOf(ref) };
    const { height, width } = facts.get(ref) ?? {};
    return {
      ...(height !== undefined && width !== undefined ? { height, width } : {}),
      ...f,
      ...(name !== undefined && f.kind === "file" ? { name } : {}),
      part,
    };
  });
};

/** What each media file of a page says of itself (`readMediaFacts`), by its ref. */
type FactsOfFiles = ReadonlyMap<string, MediaFacts>;
const readFactsOf = async (taken: Read[]): Promise<FactsOfFiles> =>
  new Map(
    await Promise.all(
      taken
        .flatMap(({ m }) => m.files)
        .map(async (f) => [f.ref, await readMediaFacts(f)] as const)
    )
  );

/** The page's view of one member chat. */
interface Member {
  entry: ChatEntry | undefined;
  key: string;
  m: MessagingReads;
  ref: string;
  source: MessagingSourceOf;
}

function memberOf(fold: ChatFoldNow, ref: string): Member {
  const { chat, source } = chatOf(ref);
  const s = fold.sources.find((x) => x.name === source);
  const m = fold.messagingOf(source);
  if (!(s && m)) {
    throw new Error(`Not done: "${ref}" is no chat Messaging reads.`);
  }
  const key = m.readChatKeyOf()(chat);
  const canonical = chatRefOf(source, key);
  return {
    entry: fold.entries.get(canonical),
    key,
    m,
    ref: canonical,
    source: s,
  };
}

/** The quote of the message `shown` replies to: gone ("Deleted") when he deleted it or when a hidden group sender wrote it, else its shown text, its sender and kind. */
function replyOf(
  fold: ChatFoldNow,
  member: Member,
  taken: Read[],
  parentId: string,
  hidden: HiddenSubjects = NO_HIDDEN
) {
  const source = member.source.name;
  const parent =
    taken.find((r) => r.m.id === parentId)?.m ??
    member.m
      .page(member.key, { around: parentId }, 1)
      .find((p) => p.id === parentId);
  const id = messageRefOf(source, parentId);
  if (
    parent &&
    !parent.fromMe &&
    member.entry?.summary.isGroup === true &&
    hasAnyHidden(hidden)
  ) {
    const canon = fold.people.canon ?? ((ref: string) => ref);
    const parentSender = fold.people.resolve(parent.sender, source);
    if (isGroupSenderHidden(hidden, canon, parentSender)) {
      return { gone: true as const, id };
    }
  }
  const quote = replyShownOf(source, parentId, parent, fold.deletions);
  if ("gone" in quote) {
    return { gone: true as const, id };
  }
  return {
    id,
    kind: parent?.kind ?? null,
    // Never the sentence a bridge wrote in a message's place.
    preview:
      parent?.unavailable && quote.preview !== null
        ? previewOf(parent)
        : quote.preview,
    senderName: parent ? quotedNameOf(fold, parent, source) : null,
  };
}

/** Who a quote is from: as Life knows them, else as they call themselves there; never a bare handle. */
function quotedNameOf(fold: ChatFoldNow, m: ChatMessage, source: SourceName) {
  const name = m.fromMe ? "You" : senderOf(fold, m, source)?.name;
  return name === undefined ||
    (name === m.sender && (m.senderName ?? "") === "")
    ? null
    : name;
}

/** Who wrote a message, as Life knows them: none for his own. */
function senderOf(fold: ChatFoldNow, m: ChatMessage, source: SourceName) {
  if (m.fromMe) {
    return null;
  }
  const ref = fold.people.resolve(m.sender, source);
  const party =
    ref !== null && ref !== "" ? fold.people.partyOf(ref) : undefined;
  return {
    name: party?.name ?? m.senderName ?? m.sender,
    ...(party ? { partyKind: party.kind } : {}),
    picture: party?.picture ?? null,
    ref,
  };
}

/**
 * How far a voice note's words are, from its line in `memory/files.jsonl` (`entry`): `ready`; heard with nothing said
 * (`no_speech`, its length kept) or not hearable, for good (`failed`: no audio in it, or past the voice server's 10
 * minutes); its file not on this Mac (`unavailable`); still to come (`pending`, asked again until heard); or never on its
 * own (`not_transcribed`: older than the days Life reads files of, or no voice server set up).
 */
function voiceStateOf(
  at: string,
  note: { path?: string; present: boolean },
  entry: { durationMs?: number; text?: string } | undefined
) {
  if ((entry?.text ?? "") !== "") {
    return "ready" as const;
  }
  if (entry) {
    return entry.durationMs === undefined
      ? ("failed" as const)
      : ("no_speech" as const);
  }
  if (!(note.present && existsSync(note.path ?? ""))) {
    return "unavailable" as const;
  }
  return Date.parse(at) >= filesReadSince().getTime() &&
    (voiceServerMissing() ?? "") === ""
    ? ("pending" as const)
    : ("not_transcribed" as const);
}

/**
 * A voice message's note as its page shows it: its transcript (what Life heard, `memory/files.jsonl`) and how far it is
 * (`voiceStateOf`); no transcript once he cut the message (`isCut`'s rule); none for any other message. Its word times
 * come on play (`read_voice_note_transcript`). Its length is the one kept when heard, else read off the file.
 */
function voiceOf(
  shown: ChatMessage,
  isCut: boolean,
  texts: ReadonlyMap<string, { durationMs?: number; text?: string }>,
  facts: FactsOfFiles
) {
  const note = voiceNoteOf(shown);
  if (!note) {
    return null;
  }
  if (isCut) {
    return { durationMs: null, state: "ready" as const, transcript: null };
  }
  const entry = texts.get(note.ref);
  return {
    durationMs: entry?.durationMs ?? facts.get(note.ref)?.durationMs ?? null,
    state: voiceStateOf(shown.at, note, entry),
    transcript: entry?.text ?? null,
  };
}

/**
 * How far each of his messages got: the source's own word, else by its chat's newest read and newest delivered message
 * (`through`), so a merged page's networks each keep their ticks and a page around an old message has them too.
 */
function deliveryReader(taken: Read[], members: Member[]) {
  const bounds = new Map(
    members.map((x) => {
      const at = (id: string | null | undefined) =>
        typeof id === "string"
          ? (taken.find((r) => r.stream.key === x.ref && r.m.id === id)?.m ??
            x.m.page(x.key, { around: id }, 1).find((m) => m.id === id))
          : undefined;
      const through = x.entry?.through;
      return [
        x.ref,
        { delivered: at(through?.delivered), theirs: at(through?.theirs) },
      ];
    })
  );
  return ({ m, stream }: Read): ChatMessage["delivery"] => {
    const bound = bounds.get(stream.key);
    if (m.delivery || !m.fromMe || !bound) {
      return m.delivery;
    }
    const isBy = (b: ChatMessage | undefined) =>
      b !== undefined && !isPast(m, b);
    if (isBy(bound.theirs)) {
      return "read";
    }
    return isBy(bound.delivered) ? "delivered" : null;
  };
}

/**
 * Each message as its page shows it (newest first): deletions applied, quotes, reactions, senders, his hidden ones, a
 * voice note's transcript, the street addresses in its words, the translation of one he can't read, and the card that
 * sent one of his (`sentByCard`).
 */
function shownOf(
  fold: ChatFoldNow,
  taken: Read[],
  members: Member[],
  texts: ReadonlyMap<string, { durationMs?: number; text?: string }>,
  facts: FactsOfFiles,
  translations: ReadonlyMap<string, MessageTranslation>,
  hidden: HiddenSubjects = NO_HIDDEN
) {
  const pageChat = members[0]?.ref ?? "";
  const isGroup =
    members.length === 1 && members[0]?.entry?.summary.isGroup === true;
  const canon = fold.people.canon ?? ((ref: string) => ref);
  const deliveryOf = deliveryReader(taken, members);
  const nameOf = (source: SourceName) => (handle: string) => {
    const person = fold.people.resolve(handle, source);
    return person !== null && person !== ""
      ? fold.people.partyOf(person).name
      : handle;
  };
  const hiddenSenderOf = (source: SourceName) =>
    isGroup && hasAnyHidden(hidden)
      ? (handle: string) =>
          isGroupSenderHidden(
            hidden,
            canon,
            fold.people.resolve(handle, source)
          )
      : undefined;
  const messageIds = taken.map(({ m, stream }) =>
    messageRefOf(stream.source, m.id)
  );
  const annotationsByMessage = annotationsForEntities("message", messageIds);
  return taken.flatMap((read) => {
    const { m, stream } = read;
    const [shown] = chatMessagesShownOf(stream.source, [m], fold.deletions);
    if (!shown) {
      return [];
    }
    const isHiddenSender = hiddenSenderOf(stream.source);
    if (isHiddenSender && !shown.fromMe && isHiddenSender(shown.sender)) {
      return [];
    }
    const isCall = stream.key.startsWith("calls:");
    const chat = isCall ? pageChat : stream.key;
    const parentId = isCall ? null : shown.replyTo;
    const msgId = messageRefOf(stream.source, shown.id);
    const translation = translations.get(msgId);
    const annotations = annotationsByMessage.get(msgId) ?? [];
    const cut = isChatMessageCut(stream.source, shown.id, fold.deletions);
    const addresses = addressesIn(shown.text);
    return [
      {
        ...(addresses.length > 0 ? { addresses } : {}),
        ...(annotations.length > 0 ? { annotations } : {}),
        at: shown.at,
        call: shown.call,
        chat,
        cut,
        deleted: shown.deleted,
        delivery: deliveryOf(read),
        edited: shown.edited,
        files: filesOf(m, shown, facts),
        fromMe: shown.fromMe,
        hidden: (fold.marks[chat]?.hidden ?? []).includes(shown.id),
        id: msgId,
        kind: shown.kind,
        link: shown.link,
        reactions: reactionsOf(shown, nameOf(stream.source), isHiddenSender),
        replyTo:
          parentId !== null && parentId !== ""
            ? replyOf(fold, memberOf(fold, chat), taken, parentId, hidden)
            : null,
        sender: senderOf(fold, shown, stream.source),
        sentByCard: shown.fromMe
          ? (fold.sentBy.get(`${stream.source} ${shown.id}`) ?? null)
          : null,
        sticker: shown.sticker,
        text: shown.text,
        ...(translation ? { translation } : {}),
        unavailable: shown.unavailable ?? null,
        voice: voiceOf(shown, cut, texts, facts),
      },
    ];
  });
}

/** A member chat as a merged page's header names it (each with its own read point, `mine`, and open link). */
const mergedOf = (member: Member) => {
  const e = member.entry;
  const last = e?.summary.last;
  return {
    last: last && {
      at: last.at,
      id: messageRefOf(member.source.name, last.id),
    },
    lastIncoming: e?.summary.lastIncoming
      ? {
          at: e.summary.lastIncoming.at,
          id: messageRefOf(member.source.name, e.summary.lastIncoming.id),
        }
      : null,
    mine: e?.mine ? messageRefOf(member.source.name, e.mine.id) : null,
    open: openOf(member),
    ref: member.ref,
    signals: readMessagingSignals(member.source.name),
    takes: member.source.send?.takes(member.key) ?? null,
    unread: e?.unread ?? 0,
  };
};

/** A member chat's open link (`chatOpenLinkOf`), from the summary its fold entry holds; none without one. */
const openOf = (member: Member | undefined) =>
  member?.entry ? chatOpenLinkOf(member.source, member.entry.summary) : null;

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

/**
 * A chat's `languages`, from his directory: one person's own list, or for several each one's first, most common first
 * (ties by code). Data, never a guess: none known, none listed. Pure.
 */
export function chatLanguagesOf(
  people: ChatFoldNow["people"],
  refs: readonly (string | null)[]
): string[] {
  const listOf = (ref: string | null): string[] =>
    people.truth.people.find((p) => `person:${p.id}` === ref)?.languages ?? [];
  if (refs.length === 1) {
    return [...listOf(refs[0] ?? null)];
  }
  const counts = new Map<string, number>();
  for (const first of refs.flatMap((r) => listOf(r).slice(0, 1))) {
    counts.set(first, (counts.get(first) ?? 0) + 1);
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([code]) => code);
}

/**
 * The page's chat: one chat's name, picture, Life-only marks and what it takes, or a person's, with each member chat and
 * their marks folded as a merged row folds them (merged). The marks are what its info sheet shows and taps, whether or
 * not a list row of it is loaded.
 */
function headerOf(
  fold: ChatFoldNow,
  request: ChatPageRequest,
  members: Member[],
  hidden: HiddenSubjects = NO_HIDDEN
) {
  const [head] = members;
  const e = head?.entry;
  const canon = fold.people.canon ?? ((ref: string) => ref);
  const marks = marksOf(
    members.length > 0
      ? foldedMarksOf(
          members.map((x) =>
            x.entry ? marksInLifeOf(fold, x.entry) : (fold.marks[x.ref] ?? {})
          )
        )
      : undefined
  );
  const networkReach = fold.reach.get(head?.source.name ?? "") ?? {
    state: "unknown" as const,
  };
  const chatRefs = members.map((x) => x.ref);
  const annotationsByChat = annotationsForEntities("chat", chatRefs);
  const annotations = chatRefs.flatMap(
    (ref) => annotationsByChat.get(ref) ?? []
  );
  if (
    request.person !== undefined &&
    request.person !== null &&
    request.person !== ""
  ) {
    const party = fold.people.partyOf(request.person);
    return {
      ...(annotations.length > 0 ? { annotations } : {}),
      isGroup: false,
      languages: chatLanguagesOf(fold.people, [request.person]),
      marks,
      members: 2,
      merged: members.map(mergedOf),
      name: party.name,
      networkReach,
      open: openOf(head),
      partyKind: party.kind,
      person: request.person,
      personNotify: personNotifyOf(fold, request.person),
      picture: party.picture ?? null,
      ref: null,
      sendVia: members.map((x) => x.ref),
    };
  }
  return {
    ...(annotations.length > 0 ? { annotations } : {}),
    isGroup: Boolean(e?.summary.isGroup),
    ...(e?.summary.isGroup === true
      ? {
          memberNames: groupMemberNamesOf(e, fold.people, hidden, canon),
          participants: groupParticipantsOf(e, fold.people, hidden, canon),
        }
      : {}),
    languages: chatLanguagesOf(
      fold.people,
      (e?.summary.members ?? []).map((h) => fold.people.resolve(h, e?.source))
    ),
    marks,
    members: (e?.summary.members.length ?? 0) + 1,
    name: e ? chatRowNameOf(e, fold.people) : (head?.key ?? ""),
    networkReach,
    open: openOf(head),
    ...(e ? partyKindOf(e, fold.people) : {}),
    personNotify: personNotifyOf(fold, e && personOfChat(e, fold.people)),
    picture: e ? chatPictureOf(e, fold) : null,
    ref: head?.ref ?? null,
    signals: readMessagingSignals(head?.source.name ?? ""),
    takes: head?.source.send?.takes(head.key) ?? null,
  };
}

/** Raw network/protocol IDs that must never be shown as a person's name in a group chat header. */
const RAW_GROUP_MEMBER_ID =
  /@(?:g\.us|s\.whatsapp\.net|c\.us|lid|broadcast|newsletter)$|^@[^:\s]+:[^:\s]+$|^\d{6,}$/i;

/** Human-readable group roster for the chat header: resolved people first, deduplicated, never raw JIDs or numeric IDs. */
function groupMemberNamesOf(
  e: ChatEntry,
  people: ChatFoldNow["people"],
  hidden: HiddenSubjects,
  canon: (ref: string) => string
): string[] {
  const resolved: string[] = [];
  const fallback: string[] = [];
  for (const handle of e.summary.members) {
    const person = people.resolve(handle, e.source);
    if (hasAnyHidden(hidden) && isGroupSenderHidden(hidden, canon, person)) {
      continue;
    }
    if (person !== null && person !== "") {
      const name = people.partyOf(person).name.trim();
      if (name !== "") {
        resolved.push(name);
      }
      continue;
    }
    const trimmed = handle.trim();
    if (trimmed !== "" && !RAW_GROUP_MEMBER_ID.test(trimmed)) {
      fallback.push(trimmed);
    }
  }
  return [...new Set([...resolved, ...fallback])];
}

type GroupParticipant = {
  kind?: "organization" | "person";
  name: string;
  picture?: { id: string } | null;
  ref?: string;
};

/** Read-only group member roster for the group info page: resolved people (with Life party ref and picture) first, then clean display names. */
function groupParticipantsOf(
  e: ChatEntry,
  people: ChatFoldNow["people"],
  hidden: HiddenSubjects,
  canon: (ref: string) => string
): GroupParticipant[] {
  const resolved: GroupParticipant[] = [];
  const seenRefs = new Set<string>();
  const fallback: GroupParticipant[] = [];
  const seenFallback = new Set<string>();
  for (const handle of e.summary.members) {
    const person = people.resolve(handle, e.source);
    if (hasAnyHidden(hidden) && isGroupSenderHidden(hidden, canon, person)) {
      continue;
    }
    if (person !== null && person !== "") {
      if (seenRefs.has(person)) {
        continue;
      }
      const party = people.partyOf(person);
      const name = party.name.trim();
      if (name !== "") {
        seenRefs.add(person);
        resolved.push({
          kind: party.kind,
          name,
          ...(party.picture ? { picture: party.picture } : {}),
          ref: person,
        });
      }
      continue;
    }
    const trimmed = handle.trim();
    if (
      trimmed !== "" &&
      !RAW_GROUP_MEMBER_ID.test(trimmed) &&
      !seenFallback.has(trimmed)
    ) {
      seenFallback.add(trimmed);
      fallback.push({ name: trimmed });
    }
  }
  return [...resolved, ...fallback];
}

/** A 1:1's person (or a merged page's) and his notify mark on them (null: the default); none for a group or no one known. */
const personNotifyOf = (
  fold: ChatFoldNow,
  person: string | null | undefined
) => {
  if (person === undefined || person === null || person === "") {
    return null;
  }
  const canon = fold.people.canon ?? ((ref: string) => ref);
  const isHidden = isPersonHidden(fold.hidden, canon, person);
  return {
    ...(isHidden ? { hiddenInLife: true as const } : {}),
    notify: fold.notify.people[person]?.notify ?? null,
    person,
  };
};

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
      messages: shownOf(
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
