import "./only-in-tests";
import type { Party } from "../memory/identity/party";
import type {
  ChatTakes,
  MessagingReads,
} from "../sources/shared/chat-contract";
import { pageOf } from "../sources/shared/chat-reads";
import { NO_MESSAGE_ACTS } from "../sources/shared/chat-takes";
import type {
  ChatCursor,
  ChatMessage,
  ReactionToHim,
  ReadThrough,
} from "../wire/chat-message";
import { NO_NETWORK_MARKS } from "../wire/chat-message";

// A made-up source's messaging reads, in memory, for the host's chat reads (chat list, chat page) and the chat search
// index: every message added or edited is a new row `changed` sees (one removed is not: a row gone from the store), and
// each `chatList` call names the chats it was asked, so a test counts what a miss reads.

/** A made-up chat that takes every draft (files, mentions, a reaction, a reply) and no act on a sent message. */
export const TAKES_ALL: ChatTakes = {
  ...NO_MESSAGE_ACTS,
  file: true,
  mentions: true,
  reaction: true,
  reply: true,
};

/** A made-up chat message: text from someone else unless told otherwise. */
export const chatMessage = (
  m: Partial<ChatMessage> & Pick<ChatMessage, "at" | "id">
): ChatMessage => ({
  call: null,
  chat: "",
  deleted: null,
  delivery: null,
  edited: null,
  files: [],
  fromMe: false,
  kind: "text",
  link: null,
  reactions: [],
  replyTo: null,
  sender: "someone",
  senderName: null,
  sticker: null,
  text: "hello",
  ...m,
});

export interface FakeChat {
  chat: string;
  isGroup?: boolean;
  members: string[];
  name?: string;
}

/** A bridged source's id order: by its stream as a number (`…/9` before `…/10`). */
export const isBridgedIdAfter = (a: string, b: string) =>
  Number(a.slice(a.lastIndexOf("/") + 1)) >
  Number(b.slice(b.lastIndexOf("/") + 1));

/**
 * A fake source's messaging reads over `chats`, with `add` to write a message and `asked` the chats each `chatList` named;
 * one millisecond's rows tie by `isIdAfter` (text order unless told otherwise).
 */
export function fakeMessaging(
  chats: FakeChat[],
  isIdAfter = (a: string, b: string) => a > b
) {
  const isAfter = (a: ChatCursor, b: ChatCursor) =>
    a.at > b.at || (a.at === b.at && isIdAfter(a.id, b.id));
  const rows: ChatMessage[] = [];
  // What `changed` sees, one entry per row written.
  const log: { chat: string; id: string }[] = [];
  const asked: string[][] = [];
  const reactions = new Map<string, ReactionToHim[]>();
  const throughs = new Map<string, Partial<ReadThrough>>();
  const byKey = new Map(chats.map((c) => [c.chat, c]));
  const newestFirst = (chat: string) =>
    rows
      .filter((m) => m.chat === chat)
      .sort((a, b) => (isAfter(a, b) ? -1 : 1));
  const summaryOf = (chat: string) => {
    const c = byKey.get(chat);
    const all = newestFirst(chat);
    const [last] = all;
    if (!(c && last)) {
      return [];
    }
    const incoming = all.find((m) => !m.fromMe);
    return [
      {
        chat,
        isGroup: Boolean(c.isGroup),
        last,
        lastIncoming: incoming ? { at: incoming.at, id: incoming.id } : null,
        members: c.members,
        name: c.name ?? null,
        reactionsToHim: (reactions.get(chat) ?? [])
          .filter((r) => r.at > last.at)
          .toSorted((a, b) => b.at.localeCompare(a.at)),
      },
    ];
  };
  const reads: MessagingReads = {
    changed: (from) => {
      const past = log.slice(from.messages ?? 0);
      return {
        chats: [...new Set(past.map((m) => m.chat))],
        messages: past,
        to: { ...from, messages: log.length },
      };
    },
    chatList: (since, before, options) => {
      asked.push(options?.chats ?? []);
      const active = [...byKey.keys()].filter((chat) => {
        const at = newestFirst(chat)[0]?.at;
        return (
          options?.only !== true &&
          at !== undefined &&
          at >= since.toISOString() &&
          (!before || at < before.toISOString())
        );
      });
      return [...new Set([...active, ...(options?.chats ?? [])])]
        .flatMap(summaryOf)
        .sort((a, b) => b.last.at.localeCompare(a.last.at));
    },
    end: () => ({ messages: log.length }),
    fileOf: () => undefined,
    page: (chat, at, limit) =>
      pageOf(
        at,
        limit,
        (side) => {
          const all = newestFirst(chat);
          const c = side.cursor;
          const kept = all.filter((m) => {
            if (!c) {
              return true;
            }
            if (side.isInclusive && m.at === c.at && m.id === c.id) {
              return true;
            }
            return side.direction === "before" ? isAfter(c, m) : isAfter(m, c);
          });
          return (side.direction === "before" ? kept : kept.toReversed()).slice(
            0,
            side.limit
          );
        },
        (id) => {
          const m = rows.find((r) => r.chat === chat && r.id === id);
          return m && { at: m.at, id: m.id };
        }
      ),
    readChatKeyOf: () => (key) => key,
    readThrough: (keys) =>
      new Map(
        keys.flatMap((k): [string, ReadThrough][] => {
          const t = throughs.get(k);
          return t
            ? [
                [
                  k,
                  {
                    delivered: null,
                    mine: null,
                    network: NO_NETWORK_MARKS,
                    theirs: null,
                    unread: null,
                    ...t,
                  },
                ],
              ]
            : [];
        })
      ),
    versions: () => [],
  };
  return {
    /** Writes a message into its chat, a new row past every cursor. */
    add: (
      chat: string,
      m: Partial<ChatMessage> & Pick<ChatMessage, "at" | "id">
    ) => {
      rows.push(chatMessage({ ...m, chat }));
      log.push({ chat, id: m.id });
    },
    asked,
    /** Changes a message's text in its row, a change `changed` sees (an edit's row). */
    edit: (chat: string, id: string, text: string) => {
      const m = rows.find((r) => r.chat === chat && r.id === id);
      if (m) {
        m.text = text;
      }
      log.push({ chat, id });
    },
    /** Sets the reactions to him standing in a chat, a change `changed` sees. */
    react: (chat: string, standing: ReactionToHim[]) => {
      reactions.set(chat, standing);
      log.push({ chat, id: standing[0]?.on ?? "" });
    },
    reads,
    /** Removes a message's row, unseen by `changed` (deleted in its app). */
    remove: (chat: string, id: string) => {
      rows.splice(
        rows.findIndex((r) => r.chat === chat && r.id === id),
        1
      );
    },
    /** Sets what the network keeps of a chat's read through. */
    through: (chat: string, t: Partial<ReadThrough>) => throughs.set(chat, t),
  };
}

/** Made-up people: who each handle is, and each person's name and picture. */
export function fakePeople(
  handles: Record<string, string>,
  people: Record<
    string,
    {
      isGuess?: boolean;
      isOrganization?: boolean;
      languages?: string[];
      name: string;
      picture?: string;
    }
  >
) {
  return {
    isGuess: (ref: string): boolean => people[ref]?.isGuess ?? false,
    partyOf: (ref: string): Party => ({
      kind: people[ref]?.isOrganization === true ? "organization" : "person",
      name: people[ref]?.name ?? ref,
      ...(people[ref]?.picture !== undefined && people[ref].picture !== ""
        ? { picture: { id: people[ref].picture } }
        : {}),
      ref,
    }),
    resolve: (handle: string) => handles[handle] ?? null,
    truth: {
      people: Object.entries(people).map(([ref, p]) => ({
        id: ref.slice("person:".length),
        ...(p.languages && { languages: p.languages }),
      })),
    },
  };
}
