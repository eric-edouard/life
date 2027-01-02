import { z } from "zod";

import { digest } from "../../core/hash";
import { readMessagingSignals } from "../../core/settings";
import {
  readOwnerLanguages,
  readTranslateInto,
} from "../../memory/identity/languages";
import { decode, encode } from "../../memory/store/page-cursor";
import type { ChatFilter, ChatNotify } from "../../records/chat-mark";
import { isoDateTime } from "../../records/fields";
import type { ChatFoldNow } from "./chat-fold";
import type { ChatRow } from "./chat-list-rows";
import {
  chatOpenLinkOf,
  chatRowsOf,
  isEntryHiddenInLife,
  marksInLifeOf,
  rowSendTakesOf,
} from "./chat-list-rows";
import type { HiddenSubjects } from "./hidden-in-life";
import { NO_HIDDEN } from "./hidden-in-life";
import type { NetworkReach } from "./network-reach";

export {
  chatOpenLinkOf,
  chatPictureOf,
  chatRowNameOf,
  chatRowsOf,
  chatSearchHeadsOf,
  isEntryHiddenInLife,
  marksInLifeOf,
  marksOf,
  partyKindOf,
  personOfChat,
  previewOf,
} from "./chat-list-rows";
export type { ChatRow, RowPicture } from "./chat-list-rows";

// The chat list (glossary "chat row", `read_chat_list`): the fold's chats as rows, one per chat or one per person
// (merged), in list order, Life-only marks, open cards, people and pictures folded in at read, never stored. Its version
// is the fold's stamp with what was asked.

/** A row's place in the list: pinned first in pin order, then newest first, then by ref. */
type RowKey = [number, number, string];
const keyOf = (r: ChatRow): RowKey => [
  r.marks.pinned ?? Number.POSITIVE_INFINITY,
  -Date.parse(r.last.at),
  r.ref ?? r.person ?? "",
];
const compareKeys = (a: RowKey, b: RowKey) =>
  a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : Number(a[2] > b[2]));

/** The list cursor: the sort key of a page's last row, opaque (`encode`d). */
const ListCursor = z.object({
  at: isoDateTime,
  pinned: z.number().nullable(),
  ref: z.string(),
});
const cursorOf = (k: RowKey) =>
  encode({
    at: new Date(-k[1]).toISOString(),
    pinned: Number.isFinite(k[0]) ? k[0] : null,
    ref: k[2],
  });
function keyOfCursor(cursor: string): RowKey {
  const c = decode(cursor, ListCursor);
  return [c.pinned ?? Number.POSITIVE_INFINITY, -Date.parse(c.at), c.ref];
}

/** What `read_chat_list` asks. */
export interface ChatListRequest {
  archived?: boolean;
  before?: string | null;
  /** Only the rows this filter of his keeps out of his list. */
  filter?: string | null;
  ifNot?: string | null;
  /** Temporary UI reveal ("Show hidden"): includes hidden chats and people without persisting or re-enabling alerts. */
  includeHidden?: boolean;
  limit?: number;
  merged?: boolean;
  sources?: string[] | null;
}

const LIMIT_MAX = 100;

/**
 * A source's network reach as the list shows it, with the unread messages its chats hold, neither muted nor archived in
 * Life (the filter chips' number, counted as the tab's badge is), and what Settings’ Messaging networks shows of it: his notify
 * mark on it (null: `on`, the default), his signals switches (`readMessagingSignals`) and which of them it takes at all
 * (`takes`: one of its chats takes it, by its send path's `takes`).
 */
export type ListedReach = NetworkReach & {
  label: string;
  notify: ChatNotify | null;
  signals: { readReceipts: boolean; typing: boolean };
  source: string;
  takes: { readReceipts: boolean; typing: boolean };
  unread: number;
};

/** `read_chat_list`'s answer: a page of rows, or `unchanged` when its version is the one asked not to repeat. */
export type ChatListAnswer =
  | { unchanged: true; version: string }
  | {
      archivedCount: number;
      chats: ReturnType<typeof listedRowOf>[];
      earlier: string | null;
      /**
       * His chat filters (Settings’ Chat filters), each with how many chats it keeps out of his list now (`caught`) and how
       * many chats it has still to be asked about (`toRead`, 0 while off).
       */
      filters: (ChatFilter & { caught: number; toRead: number })[];
      networkReach: ListedReach[];
      /**
       * `languages`: his languages (`readOwnerLanguages`), null while his entry has none (nothing translated);
       * `translateInto`: his memory language's code. `sendsFromHere`: whether the asking app may send and act (his
       * phone's token claim); else it shows "Pair again".
       */
      owner: {
        languages: string[] | null;
        sendsFromHere: boolean;
        translateInto: string;
      };
      unreadChats: number;
      version: string;
    };

/**
 * A listed row with what only a page's rows carry: its open link (`chatOpenLinkOf`), and, on it and on each merged
 * member, his receipts switch for its network (`signals`) and whether its chat takes his receipt now (`takes`), so a
 * Read swipe decides from the row alone (spec §4.1, "Receipts from the list"). A merged row opens its newest chat.
 */
function listedRowOf(
  fold: ChatFoldNow,
  signals: Record<string, ReturnType<typeof readMessagingSignals>>,
  row: ChatRow
) {
  const receiptsOf = (ref: string) => {
    const e = fold.entries.get(ref);

    return {
      signals: { readReceipts: Boolean(e && signals[e.source]?.readReceipts) },
      takes: {
        readReceipts: Boolean(e && rowSendTakesOf(fold, e)?.readReceipts),
      },
    };
  };
  const head = fold.entries.get(row.ref ?? row.merged?.[0]?.ref ?? "");
  const d = fold.sources.find((s) => s.name === head?.source);
  return {
    ...row,
    ...receiptsOf(head?.ref ?? ""),
    merged: row.merged?.map((m) => ({ ...m, ...receiptsOf(m.ref) })) ?? null,
    open: head && d ? chatOpenLinkOf(d, head.summary) : null,
  };
}

/** Each listed source's network reach. */
function listedReachesOf(
  fold: ChatFoldNow,
  hidden: HiddenSubjects = NO_HIDDEN
): ListedReach[] {
  return fold.sources.map((s) => {
    const reach: NetworkReach = fold.reach.get(s.name) ?? { state: "unknown" };
    const chats = [...fold.entries.values()].filter(
      (e) => e.source === s.name && !isEntryHiddenInLife(fold, e, hidden)
    );
    const unread = chats
      .filter((e) => {
        const mutedUntil = fold.marks[e.ref]?.mutedUntil;
        const isMuted = mutedUntil !== undefined && mutedUntil !== "";
        return !isMuted && marksInLifeOf(fold, e).archived !== true;
      })
      .reduce((n, e) => n + e.unread, 0);
    // A signal the network carries: one of its chats takes it, as the chat acts check (`send.takes`).
    let readReceipts = false;
    let typing = false;
    for (const e of chats) {
      const takes = rowSendTakesOf(fold, e);
      readReceipts ||= Boolean(takes?.readReceipts);
      typing ||= Boolean(takes?.typing);
      if (readReceipts && typing) {
        break;
      }
    }
    return {
      label: s.label,
      notify: fold.notify.sources[s.name]?.notify ?? null,
      signals: readMessagingSignals(s.name),
      source: s.name,
      ...reach,
      takes: {
        readReceipts,
        typing,
      },
      unread,
    };
  });
}

const listVersionOf = (parts: readonly unknown[]): string =>
  `v_${digest("sha256", JSON.stringify(parts), 12)}`;

const ownerMetaOf = (isOwnersApp: boolean) => ({
  languages: readOwnerLanguages() ?? null,
  sendsFromHere: isOwnersApp,
  translateInto: readTranslateInto(),
});

const earlierCursorOf = (
  from: readonly { key: RowKey }[],
  limit: number
): string | null => {
  const last = from.slice(0, limit).at(-1);
  return from.length > limit && last ? cursorOf(last.key) : null;
};

const listPageAnswerOf = (args: {
  fold: ChatFoldNow;
  owner: ReturnType<typeof ownerMetaOf>;
  request: ChatListRequest;
  signals: Record<string, ReturnType<typeof readMessagingSignals>>;
  version: string;
}): ChatListAnswer => {
  const { fold, owner, request, signals, version } = args;
  const hidden = request.includeHidden === true ? NO_HIDDEN : fold.hidden;
  const rows = chatRowsOf(fold, Boolean(request.merged), hidden);
  const live = rows.filter((r) => !r.marks.archived);
  // A merged person is on every network they have a chat on, or unread messages counted there would have no row.
  const { sources } = request;
  const isAsked = (r: ChatRow) =>
    !sources ||
    sources.includes(r.source) ||
    (r.merged ?? []).some((m) =>
      sources.includes(fold.entries.get(m.ref)?.source ?? "")
    );
  const archived = rows.filter((r) => r.marks.archived && isAsked(r));
  const filter = request.filter ?? undefined;
  const out =
    filter === undefined
      ? archived
      : archived.filter((r) => r.caught.some((c) => c.filter === filter));
  const isOut = request.archived === true || filter !== undefined;
  const listed = (isOut ? out : live.filter(isAsked))
    .map((r) => ({ key: keyOf(r), row: r }))
    .sort((a, b) => compareKeys(a.key, b.key));
  const after =
    request.before !== undefined &&
    request.before !== null &&
    request.before !== ""
      ? keyOfCursor(request.before)
      : undefined;
  const limit = Math.min(request.limit ?? 50, LIMIT_MAX);
  const from = after
    ? listed.filter((r) => compareKeys(r.key, after) > 0)
    : listed;
  return {
    archivedCount: archived.length,
    chats: from.slice(0, limit).map((r) => listedRowOf(fold, signals, r.row)),
    earlier: earlierCursorOf(from, limit),
    filters: fold.filtering.filters.map((f) => ({
      ...f,
      caught: [...fold.filtering.caught.entries()].filter(([ref, matches]) => {
        const entry = fold.entries.get(ref);
        return (
          !(entry && isEntryHiddenInLife(fold, entry, hidden)) &&
          matches.some((m) => m.filter === f.id)
        );
      }).length,
      toRead: fold.filtering.toRead.get(f.id) ?? 0,
    })),
    networkReach: listedReachesOf(fold, hidden),
    owner,
    unreadChats: live.filter(
      (r) =>
        (r.unread > 0 || r.marks.markedUnread) &&
        (r.marks.mutedUntil === null || r.marks.mutedUntil === "")
    ).length,
    version,
  };
};

/**
 * The chat list (`read_chat_list`): a page of rows in list order, `earlier` the cursor past its last, the version its
 * inputs make (`unchanged` when it is `ifNot`). `unreadChats` (the tab's badge) counts every row, every source, with
 * unread or marked unread, neither muted nor archived in Life; `archivedCount` the rows archived in Life, of the sources
 * asked (so "Archived (N)" under a filter counts that filter's). Whether the asking app is his phone is in the version
 * too: pairing again turns sending on without any chat changing.
 */
export function chatListReader(readFold: () => Promise<ChatFoldNow>) {
  let kept: { version: string; answer: ChatListAnswer } | undefined;
  return async (
    request: ChatListRequest,
    isOwnersApp: boolean
  ): Promise<ChatListAnswer> => {
    const fold = await readFold();
    const { ifNot: _, ...asked } = request;
    const owner = ownerMetaOf(isOwnersApp);
    // His switches are in the version: turning receipts on changes every row of that network without a chat moving.
    // ponytail: a chat's `takes` is not, so a room joined since shows its receipts at the list's next change.
    const signals = Object.fromEntries(
      fold.sources.map((d) => [d.name, readMessagingSignals(d.name)])
    );
    const version = listVersionOf([fold.stamp, asked, owner, signals]);
    if (request.ifNot === version) {
      return { unchanged: true, version };
    }
    if (kept?.version === version) {
      return kept.answer;
    }
    const answer = listPageAnswerOf({
      fold,
      owner,
      request,
      signals,
      version,
    });
    kept = { answer, version };
    return answer;
  };
}
