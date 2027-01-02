import { existsSync } from "node:fs";

import type { FilePart } from "../../core/chat-file-token";
import { readMessagingSignals } from "../../core/settings";
import type { SourceName } from "../../core/source-name";
import {
  chatMessagesShownOf,
  isChatMessageCut,
  replyShownOf,
} from "../../memory/corrections/chat-deletions";
import { messageRefOf } from "../../memory/corrections/deletions";
import { chatRefOf } from "../../memory/refs/refs";
import { filesReadSince } from "../../memory/units/gather";
import { annotationsForEntities } from "../../plugins/plugin-annotations";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import type { Descriptor } from "../../sources/shared/contract";
import { voiceServerMissing } from "../../voice-server/voice-server-call";
import type {
  ChatCursor,
  ChatMessage,
  MessageTranslation,
} from "../../wire/chat-message";
import { voiceNoteOf } from "../../wire/chat-message";
import type { ChatEntry, ChatFoldNow } from "./chat-fold";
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
import { chatOf, foldedMarksOf, isPast } from "./chat-marks";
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
export interface Stream {
  key: string;
  read: (at: { after?: ChatCursor; before?: ChatCursor }) => ChatMessage[];
  source: SourceName;
}

/** A row as read, with the stream it came from. */
export interface Read {
  m: ChatMessage;
  stream: Stream;
}

export type MessagingSourceOf = ChatFoldNow["sources"][number];

/** The page's view of one member chat. */
export interface Member {
  entry: ChatEntry | undefined;
  key: string;
  m: MessagingReads;
  ref: string;
  source: MessagingSourceOf;
}

export function memberOf(fold: ChatFoldNow, ref: string): Member {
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

/** What each media file of a page says of itself (`readMediaFacts`), by its ref. */
type FactsOfFiles = ReadonlyMap<string, MediaFacts>;
export const readFactsOf = async (taken: Read[]): Promise<FactsOfFiles> =>
  new Map(
    await Promise.all(
      taken
        .flatMap(({ m }) => m.files)
        .map(async (f) => [f.ref, await readMediaFacts(f)] as const)
    )
  );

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

/** Who a quote is from: as Life knows them, else as they call themselves there; never a bare handle. */
function quotedNameOf(fold: ChatFoldNow, m: ChatMessage, source: SourceName) {
  const name = m.fromMe ? "You" : senderOf(fold, m, source)?.name;
  return name === undefined ||
    (name === m.sender && (m.senderName ?? "") === "")
    ? null
    : name;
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
export function pageMessagesShownOf(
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

/** A member chat's open link (`chatOpenLinkOf`), from the summary its fold entry holds; none without one. */
const openOf = (member: Member | undefined) =>
  member?.entry ? chatOpenLinkOf(member.source, member.entry.summary) : null;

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

/**
 * The page's chat: one chat's name, picture, Life-only marks and what it takes, or a person's, with each member chat and
 * their marks folded as a merged row folds them (merged). The marks are what its info sheet shows and taps, whether or
 * not a list row of it is loaded.
 */
export function headerOf(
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
