import { sliceWellFormedOf } from "../../core/clip-words";
import { byInstant } from "../../core/clock";
import { bubblesOf } from "../../memory/asks/draft";
import {
  chatMessagesShownOf,
  isChatMessageGone,
} from "../../memory/corrections/chat-deletions";
import { messageRefOf } from "../../memory/corrections/deletions";
import type { Party } from "../../memory/identity/party";
import type { FilterMatch } from "../../records/chat-filter-reading";
import type { ChatMarks } from "../../records/chat-mark";
import type { Descriptor } from "../../sources/shared/contract";
import type {
  ChatMessage,
  NetworkMarks,
  UnavailableContent,
} from "../../wire/chat-message";
import { NO_NETWORK_MARKS } from "../../wire/chat-message";
import type { ChatDraftCard } from "./chat-draft-visibility";
import type {
  ChatEntry,
  ChatFoldNow,
  ChatPeople,
  MessagingSource,
  UnreadFrom,
} from "./chat-fold";
import { UNREAD_READ_MAX } from "./chat-fold";
import { foldedMarksOf } from "./chat-marks";
import type { HiddenSubjects } from "./hidden-in-life";
import {
  hasAnyHidden,
  isChatHidden,
  isGroupSenderHidden,
  NO_HIDDEN,
} from "./hidden-in-life";

const PREVIEW_MAX = 120;
/** How many member pictures a group with no picture of its own stacks. */
const STACK_MAX = 3;

/** Words cut at 120 characters: a preview in the list. */
const clippedOf = (words: string) =>
  words.length > PREVIEW_MAX
    ? `${sliceWellFormedOf(words, PREVIEW_MAX - 1)}…`
    : words.toWellFormed();

/** What the list and a quote say of content only its own app can show. */
const UNAVAILABLE_WORDS: Record<UnavailableContent["kind"], string> = {
  file: "File",
  location: "Location",
  message: "Unsupported message",
  photo: "Photo",
  sticker: "Sticker",
  video: "Video",
  voice: "Voice message",
};

/** A message's preview in the list: its shown text cut at 120 characters, or its kind's word. */
export function previewOf(m: ChatMessage) {
  if (m.unavailable) {
    return UNAVAILABLE_WORDS[m.unavailable.kind];
  }
  if (m.text.trim()) {
    return clippedOf(m.text);
  }
  if (m.call) {
    return m.call.missed ? "Missed call" : "Call";
  }
  const stickerAlt = m.sticker?.alt ?? "";
  const words: Partial<Record<ChatMessage["kind"], string>> = {
    file: "File",
    gif: "GIF",
    photo: "Photo",
    sticker: stickerAlt !== "" ? `${stickerAlt} Sticker` : "Sticker",
    video: "Video",
    voice: "Voice message",
  };
  return words[m.kind] ?? m.link?.url ?? "";
}

/** A chat's newest message as he may see it: the newest left after his deletions (read further only when the newest is gone). */
function shownLastOf(e: ChatEntry, fold: ChatFoldNow) {
  const [last] = chatMessagesShownOf(
    e.source,
    [e.summary.last],
    fold.deletions
  );
  if (last) {
    return last;
  }
  const m = fold.messagingOf(e.source);
  return m
    ? chatMessagesShownOf(
        e.source,
        m.page(e.summary.chat, {}, UNREAD_READ_MAX),
        fold.deletions
      )[0]
    : undefined;
}

/** A row's newest message on the wire. */
const lastOf = (source: string, m: ChatMessage) => ({
  at: m.at,
  deleted: m.deleted !== null,
  fromMe: m.fromMe,
  id: messageRefOf(source, m.id),
  kind: m.kind,
  preview: previewOf(m),
  senderName: m.senderName,
});

const incomingOf = (e: ChatEntry) =>
  e.summary.lastIncoming && {
    at: e.summary.lastIncoming.at,
    id: messageRefOf(e.source, e.summary.lastIncoming.id),
  };

/** Life's marks as a row or a chat page's head shows them; `notify` its own, null while it follows the default. */
export const marksOf = (m: ChatMarks | undefined) => ({
  archived: Boolean(m?.archived),
  ...(m?.hiddenInLife ? { hiddenInLife: true as const } : {}),
  markedUnread: Boolean(m?.markedUnread),
  mutedUntil: m?.mutedUntil ?? null,
  notify: m?.notify ?? null,
  pinned: m?.pinned ?? null,
});

/** A chat or person picture as a row shows it: its own, else a group's members stacked (at most 3, then how many more). */
export type RowPicture = { id: string } | { more?: number; stack: string[] };

/** The person a 1:1 chat is with, when its one handle resolves to one. */
export const personOfChat = (
  e: Pick<ChatEntry, "source" | "summary">,
  people: Pick<ChatPeople, "resolve">
) => {
  const [handle] = e.summary.members;
  return !e.summary.isGroup &&
    e.summary.members.length === 1 &&
    handle !== undefined
    ? people.resolve(handle, e.source)
    : null;
};

/**
 * A chat's Life-only marks as they hold now: its own, with `archived` whether it is archived in Life: his own mark, else
 * whether one of his filters keeps it out (`filteringOf`, never over his mark or his pin).
 */
export const marksInLifeOf = (
  fold: Pick<ChatFoldNow, "filtering" | "marks">,
  e: Pick<ChatEntry, "ref">
): ChatMarks => {
  const m = fold.marks[e.ref];
  return { ...m, archived: m?.archived ?? fold.filtering.caught.has(e.ref) };
};

/**
 * A chat's open link (glossary "chat open link"): its exact thread in the app on his phone, "Open in <app>", else the
 * app's root, "Open <app>", so he knows where the tap lands; none for a source with no app to open.
 */
export function chatOpenLinkOf(
  d: Pick<Descriptor, "appOpenUrl" | "chatOpenOf" | "label">,
  summary: Pick<ChatEntry["summary"], "chat" | "isGroup" | "members">
) {
  const exact = d.chatOpenOf?.({
    chat: summary.chat,
    handles: summary.members,
    isGroup: summary.isGroup,
  });
  const hasAppOpenUrl = d.appOpenUrl !== undefined && d.appOpenUrl !== "";
  if (exact !== undefined && exact !== "") {
    return {
      label: `Open in ${d.label}`,
      url: exact,
      ...(exact.startsWith("https:") && hasAppOpenUrl
        ? { fallback: d.appOpenUrl }
        : {}),
    };
  }
  return hasAppOpenUrl ? { label: `Open ${d.label}`, url: d.appOpenUrl } : null;
}

/** A 1:1's member's handle picture (glossary): what its row shows while Life places that member nowhere. */
const handlePictureOf = (
  e: ChatEntry,
  handles: ChatFoldNow["handlePictures"]
): string | undefined =>
  e.summary.isGroup
    ? undefined
    : e.summary.members
        .map((h) => handles[e.source]?.[h])
        .find((id) => id !== undefined);

/** A chat's picture: a 1:1's person's, else its member's handle picture; a group's own, else its members' stacked; none when nothing shows one. */
export function chatPictureOf(
  e: ChatEntry,
  fold: Pick<ChatFoldNow, "handlePictures" | "people" | "pictures">
): RowPicture | null {
  const person = personOfChat(e, fold.people);
  if (!e.summary.isGroup) {
    const placed =
      person !== null && person !== ""
        ? fold.people.partyOf(person).picture
        : undefined;
    const unplaced = handlePictureOf(e, fold.handlePictures);
    return placed ?? (unplaced === undefined ? null : { id: unplaced });
  }
  const own = fold.pictures[e.ref];
  if (own !== undefined && own !== "") {
    return { id: own };
  }
  const ids = [
    ...new Set(
      e.summary.members.flatMap((h) => {
        const ref = fold.people.resolve(h, e.source);
        return ref !== null && ref !== ""
          ? (fold.people.partyOf(ref).picture?.id ?? [])
          : [];
      })
    ),
  ].slice(0, STACK_MAX);
  if (ids.length === 0) {
    return null;
  }
  const more = e.summary.members.length - ids.length;
  return { stack: ids, ...(more > 0 ? { more } : {}) };
}

/** Whether a 1:1 is with a person or an organization, which shapes its face (glossary "party"); nothing for a group or no one known. */
export function partyKindOf(
  e: Pick<ChatEntry, "source" | "summary">,
  people: ChatPeople
): { partyKind?: Party["kind"] } {
  const person = personOfChat(e, people);
  return person === null ? {} : { partyKind: people.partyOf(person).kind };
}

/** A chat's name: a 1:1's person as Life knows them, else the network's name, else its members' handles. */
export function chatRowNameOf(e: ChatEntry, people: ChatPeople) {
  const person = personOfChat(e, people);
  return person !== null && person !== ""
    ? people.partyOf(person).name
    : (e.summary.name ?? (e.summary.members.join(", ") || e.summary.chat));
}

/**
 * A row's reaction to him: the newest that still stands over its chats, on a message he sent and didn't delete, only
 * when it came after the row's newest message. It moves neither the row's place nor its unread.
 */
function reactionOf(
  fold: ChatFoldNow,
  entries: ChatEntry[],
  lastAt: string,
  hidden: HiddenSubjects = NO_HIDDEN
) {
  const canon = fold.people.canon ?? ((ref: string) => ref);
  const [newest] = entries
    .flatMap((e) =>
      e.summary.reactionsToHim
        .filter((r) => {
          if (
            byInstant(r.at, lastAt) <= 0 ||
            isChatMessageGone(e.source, r.on, fold.deletions)
          ) {
            return false;
          }
          if (e.summary.isGroup && hasAnyHidden(hidden)) {
            const senderRef = fold.people.resolve(r.sender, e.source);
            if (isGroupSenderHidden(hidden, canon, senderRef)) {
              return false;
            }
          }
          return true;
        })
        .map((r) => ({ e, r }))
    )
    .toSorted((a, b) => byInstant(b.r.at, a.r.at));
  if (!newest) {
    return null;
  }
  const { e, r } = newest;
  const person = fold.people.resolve(r.sender, e.source);
  const unplaced = e.summary.isGroup
    ? (r.senderName ?? r.sender)
    : chatRowNameOf(e, fold.people);
  return {
    at: r.at,
    key: r.key,
    onMessage: messageRefOf(e.source, r.on),
    senderName: person === null ? unplaced : fold.people.partyOf(person).name,
  };
}

/** A card's draft as bubbles of words: its own (`bubblesOf`), else its reaction alone. */
export const draftBubblesOf = (card: ChatDraftCard) => {
  const bubbles = card.draft ? bubblesOf(card.draft) : [];
  return bubbles.length > 0 ? bubbles : [card.draft?.reaction ?? ""];
};

/** A row's draft: an agent's open card. */
interface RowDraft {
  by: "agent";
  preview: string;
  requestForOwner: string;
}

/** A chat's open card, newest first: the list's draft. */
const rowDraftOf = (cards: ChatDraftCard[] | undefined): RowDraft | null => {
  const card = cards?.at(-1);
  return card
    ? {
        by: "agent",
        preview: clippedOf(
          (card.draft?.replacesMessage !== undefined ? "Edit: " : "") +
            draftBubblesOf(card).join(" ")
        ),
        requestForOwner: card.id,
      }
    : null;
};

/** One member chat of a row, as the list and a merged page name it. */
export interface RowMember {
  entry: ChatEntry;
  last: ChatMessage;
}

/** A chat row (glossary) on the wire: one chat, or (`merged`) one person's 1:1 chats. */
export interface ChatRow {
  /** The filters of his that keep it out of his list, each with the reason: empty for a listed row and one he archived. */
  caught: FilterMatch[];
  draft: ReturnType<typeof rowDraftOf>;
  isGroup: boolean;
  last: ReturnType<typeof lastOf>;
  lastIncoming: { at: string; id: string } | null;
  marks: ReturnType<typeof marksOf>;
  members: number;
  merged:
    | {
        last: { at: string; id: string };
        lastIncoming: { at: string; id: string } | null;
        ref: string;
        unread: number;
      }[]
    | null;
  name: string;
  network: NetworkMarks;
  /** A 1:1's known party's kind (`partyKindOf`); absent for a group or no one known. */
  partyKind?: Party["kind"];
  person?: string;
  picture: RowPicture | null;
  reaction: ReturnType<typeof reactionOf>;
  ref: string | null;
  source: string;
  unread: number;
  unreadFrom: UnreadFrom;
}

const keptRows = new WeakMap<
  ChatEntry,
  { key: unknown[]; row: ChatRow | null }
>();
const keptTakes = new WeakMap<
  ChatEntry,
  ReturnType<NonNullable<MessagingSource["send"]>["takes"]>
>();
const sharedTakes = new WeakMap<
  ChatFoldNow,
  Map<string, ReturnType<NonNullable<MessagingSource["send"]>["takes"]>>
>();

export function rowSendTakesOf(fold: ChatFoldNow, e: ChatEntry) {
  const send = fold.sources.find((s) => s.name === e.source)?.send;
  if (!send) {
    return undefined;
  }
  // Chat-independent capabilities may change without a chat entry changing.
  if (send.hasChatIndependentTakes === true) {
    let sources = sharedTakes.get(fold);
    if (!sources) {
      sources = new Map();
      sharedTakes.set(fold, sources);
    }
    let takes = sources.get(e.source);
    if (!takes) {
      takes = send.takes(e.summary.chat);
      sources.set(e.source, takes);
    }
    return takes;
  }
  let takes = keptTakes.get(e);
  if (!takes) {
    takes = send.takes(e.summary.chat);
    keptTakes.set(e, takes);
  }
  return takes;
}

function rowOfEntry(fold: ChatFoldNow, entry: ChatEntry) {
  const key = [
    fold.deletions,
    fold.people,
    fold.cards.get(entry.ref),
    JSON.stringify(fold.marks[entry.ref]),
    fold.filtering.caught
      .get(entry.ref)
      ?.map((m) => m.filter + m.why)
      .join(","),
    fold.pictures[entry.ref],
    handlePictureOf(entry, fold.handlePictures),
  ];
  const kept = keptRows.get(entry);
  if (kept && key.every((v, i) => v === kept.key[i])) {
    return kept.row;
  }
  const last = shownLastOf(entry, fold);
  const row = last ? chatRowOf(fold, { entry, last }) : null;
  keptRows.set(entry, { key, row });
  return row;
}

/** Each chat's own row. */
function chatRowOf(fold: ChatFoldNow, { entry: e, last }: RowMember): ChatRow {
  return {
    caught: fold.filtering.caught.get(e.ref) ?? [],
    draft: rowDraftOf(fold.cards.get(e.ref)),
    isGroup: e.summary.isGroup,
    last: lastOf(e.source, last),
    lastIncoming: incomingOf(e),
    marks: marksOf(marksInLifeOf(fold, e)),
    members: e.summary.members.length + 1,
    merged: null,
    name: chatRowNameOf(e, fold.people),
    network: e.through?.network ?? NO_NETWORK_MARKS,
    ...partyKindOf(e, fold.people),
    picture: chatPictureOf(e, fold),
    reaction: reactionOf(fold, [e], last.at),
    ref: e.ref,
    source: e.source,
    unread: e.unread,
    unreadFrom: e.unreadFrom,
  };
}

/**
 * One person's 1:1 chats as one row (a merged chat): the newest chat's last message, the sum of the unread, the marks
 * folded (the smallest pin, the latest mute, archived only when every chat is), each member's own unread and newest.
 */
function mergedRowOf(
  fold: ChatFoldNow,
  person: string,
  members: RowMember[]
): ChatRow {
  const sorted = members.toSorted((a, b) => byInstant(b.last.at, a.last.at));
  const [newest] = sorted;
  if (!newest) {
    throw new Error("mergedRowOf requires at least one member");
  }
  const party = fold.people.partyOf(person);
  const incoming = sorted
    .flatMap((m) => incomingOf(m.entry) ?? [])
    .sort((a, b) => byInstant(b.at, a.at));
  const draft = sorted
    .map((m) => rowDraftOf(fold.cards.get(m.entry.ref)))
    .find(Boolean);
  const marks = marksOf(
    foldedMarksOf(sorted.map((m) => marksInLifeOf(fold, m.entry)))
  );
  const caught = sorted.flatMap(
    (m) => fold.filtering.caught.get(m.entry.ref) ?? []
  );
  return {
    // Listed while one of its chats is: then no filter keeps the row out. Each filter once, its newest chat's reason.
    caught: marks.archived
      ? caught.filter(
          (c, i) => caught.findIndex((x) => x.filter === c.filter) === i
        )
      : [],
    draft: draft ?? null,
    isGroup: false,
    last: lastOf(newest.entry.source, newest.last),
    lastIncoming: incoming[0] ?? null,
    marks,
    members: 2,
    merged: sorted.map((m) => ({
      last: {
        at: m.last.at,
        id: messageRefOf(m.entry.source, m.last.id),
      },
      lastIncoming: incomingOf(m.entry),
      ref: m.entry.ref,
      unread: m.entry.unread,
    })),
    name: party.name,
    network: newest.entry.through?.network ?? NO_NETWORK_MARKS,
    partyKind: party.kind,
    person,
    picture: party.picture ?? null,
    reaction: reactionOf(
      fold,
      sorted.map((m) => m.entry),
      newest.last.at
    ),
    ref: null,
    source: newest.entry.source,
    unread: sorted.reduce((n, m) => n + m.entry.unread, 0),
    unreadFrom: newest.entry.unreadFrom,
  };
}

/** Whether `entry` is hidden in Life under `hidden` (single chat hide or hidden 1:1 person; groups stay visible unless hidden themselves). */
export function isEntryHiddenInLife(
  fold: Pick<ChatFoldNow, "people">,
  entry: ChatEntry,
  hidden: HiddenSubjects
): boolean {
  if (!hasAnyHidden(hidden)) {
    return false;
  }
  const canon = fold.people.canon ?? ((ref: string) => ref);
  return isChatHidden(
    hidden,
    canon,
    entry.ref,
    personOfChat(entry, fold.people)
  );
}

/** A group chat's newest message that is not attributed to a hidden person; falls back to a neutral preview when all recent messages are hidden. */
function visibleGroupRowOf(
  fold: ChatFoldNow,
  entry: ChatEntry,
  base: ChatRow,
  hidden: HiddenSubjects
): ChatRow {
  if (!(entry.summary.isGroup && hasAnyHidden(hidden))) {
    return base;
  }
  const canon = fold.people.canon ?? ((ref: string) => ref);
  const isSenderHidden = (m: ChatMessage) =>
    !m.fromMe &&
    isGroupSenderHidden(
      hidden,
      canon,
      fold.people.resolve(m.sender, entry.source)
    );
  const rawLast = shownLastOf(entry, fold);
  let last = base.last;
  if (rawLast && isSenderHidden(rawLast)) {
    const messaging = fold.messagingOf(entry.source);
    const fallback = messaging
      ? chatMessagesShownOf(
          entry.source,
          messaging.page(entry.summary.chat, {}, UNREAD_READ_MAX),
          fold.deletions
        ).find((m) => !isSenderHidden(m))
      : undefined;
    last = fallback
      ? lastOf(entry.source, fallback)
      : { ...base.last, preview: "", senderName: null };
  }
  return {
    ...base,
    last,
    reaction: reactionOf(fold, [entry], last.at, hidden),
  };
}

/** Every row of the fold: one per chat, or with `merged` one per person for the 1:1 chats whose handle resolves. */
export function chatRowsOf(
  fold: ChatFoldNow,
  merged: boolean,
  hidden: HiddenSubjects = NO_HIDDEN
) {
  const entries = [...fold.entries.values()].filter(
    (entry) => !isEntryHiddenInLife(fold, entry, hidden)
  );
  if (!merged) {
    return entries.flatMap((entry) => {
      const row = rowOfEntry(fold, entry);
      return row ? [visibleGroupRowOf(fold, entry, row, hidden)] : [];
    });
  }
  const members: RowMember[] = entries.flatMap((entry) => {
    const row = rowOfEntry(fold, entry);
    const last = row && shownLastOf(entry, fold);
    return last ? [{ entry, last }] : [];
  });
  const byPerson = new Map<string, RowMember[]>();
  const rows: ChatRow[] = [];
  for (const m of members) {
    const person = personOfChat(m.entry, fold.people);
    if (person !== null && person !== "") {
      byPerson.set(person, [...(byPerson.get(person) ?? []), m]);
    } else {
      const row = rowOfEntry(fold, m.entry);
      if (row) {
        rows.push(visibleGroupRowOf(fold, m.entry, row, hidden));
      }
    }
  }
  for (const [person, list] of byPerson) {
    rows.push(mergedRowOf(fold, person, list));
  }
  return rows;
}

/** Search's chat names, kept rows reused but pictures read only for the hits it shows. */
export const chatSearchHeadsOf = (
  fold: ChatFoldNow,
  hidden: HiddenSubjects = NO_HIDDEN
) =>
  [...fold.entries.values()].flatMap((entry) => {
    if (isEntryHiddenInLife(fold, entry, hidden)) {
      return [];
    }
    const row = rowOfEntry(fold, entry);
    return row
      ? [{ name: row.name, ref: entry.ref, source: entry.source }]
      : [];
  });
