import type { FilePart } from "../../core/chat-file-token";
import type { Refused } from "../../core/refused";
import type { SourceEvent } from "../../records/source";
import type {
  ChangeCursor,
  ChatCursor,
  ChatFile,
  ChatMessage,
  ChatSummary,
  ReadThrough,
} from "../../wire/chat-message";

// The chat half of the source contract (`contract.ts`): how a chat source is read for Messaging and how a card's draft
// goes into one of its chats. A `Descriptor` carries both, as `messaging` and `send`.

/** Formatting features a chat or mail path can render, from `com.beeper.room_features.formatting` (or Gmail HTML). */
export const FORMATTING_FEATURES = [
  "bold",
  "italic",
  "strikethrough",
  "underline",
  "inline_code",
  "code_block",
  "blockquote",
  "unordered_list",
  "ordered_list",
  "inline_link",
  "headers",
  "spoiler",
] as const;
export type FormattingFeature = (typeof FORMATTING_FEATURES)[number];

/**
 * A card's draft as a send path takes it: `text`, `files` (in order, each its `size`, which refusals read, and the `path` of the send's own copy of it, checked against the digest the card showed and empty until the send),
 * `onMessage` (a message's id as `read` gives it: replied to, or with `reaction` reacted to), `mentions` (senders as
 * `read` gives them, each an `@name` of `text`), `formatting` (the room capabilities approved on the card, intersected
 * with live features at send), and `preserveLiteral` (true for owner-typed, forwarded, or hand-edited text).
 */
export interface Outgoing {
  cc?: string;
  /** A mail's `to` is its addresses, and its `chat`. */
  chat: string;
  files?: { mime: string; name: string; path: string; size: number }[];
  /** Approved formatting features stamped when the card was asked; omitted when plain or unknown. */
  formatting?: readonly FormattingFeature[];
  from?: string;
  mentions?: { name: string; sender: string }[];
  onMessage?: string;
  /** True when the owner composed, forwarded, or hand-edited this bubble: never silently strip literal punctuation. */
  preserveLiteral?: boolean;
  reaction?: string;
  subject?: string;
  text?: string;
  to?: string;
}

/**
 * What a chat takes besides text (`chat-takes.ts`): `reaction` true, or only these emoji; `edit` of his own message and
 * `unsend` of it for everyone, each within its window (seconds since it was sent; none: any age) and edits up to
 * `maxCount`; `typing` and `readReceipts`, whether his typing and his read receipts can reach it now; `formatting`,
 * which rich-text features the chat renders (omitted when plain or unknown).
 */
export interface ChatTakes {
  edit: false | { maxAgeS?: number; maxCount?: number };
  file: boolean;
  formatting?: readonly FormattingFeature[];
  mentions: boolean;
  reaction: boolean | string[];
  readReceipts: boolean;
  reply: boolean;
  typing: boolean;
  unsend: false | { maxAgeS?: number };
}

/** How one source sends a card's draft (.claude/rules/acts-and-sends.md, "Life sends only…"): asked when the card is, run on his answer. */
export interface SendPath {
  /** Why it can't send now (a bridge not added, not linked, not answering); none when it can. */
  block: () => Promise<string | undefined>;
  /**
   * Replaces the text of his own message `id` with `text`: words leave, so only a card's send calls it
   * (`draft-send-parts.ts`, for a draft with `replacesMessage`), within `takes(chat).edit`, checked again here. Throws
   * `not sent: …` (nothing changed: refused, too old, no room) or `may have gone: …` (handed over, unconfirmed), like `send`.
   */
  edit?: (
    chat: string,
    id: string,
    text: string,
    options?: {
      formatting?: readonly FormattingFeature[];
      onBody?: (body: string) => void;
      preserveLiteral?: boolean;
    }
  ) => Promise<void>;
  /** Whether every chat shares the same current capabilities, read afresh independently of chat changes. */
  hasChatIndependentTakes?: boolean;
  /** Of these chats, the ones it can send into today. */
  holds: (chats: string[]) => string[];
  /** Every key the archive may read one chat under (a 1:1 chat opened by its phone is read under the `@lid` the network then gives it), the chat's own first; none when a chat has one key. */
  keysOf?: (chat: string) => string[];
  /** How long a send of this draft may take, at most (its own waits added up): the app draws it. */
  limitMs: (draft: Outgoing) => number;
  /** Sends his read receipt up to message `id` (a chat act, `host/messaging/chat-acts.ts`). Throws `not done: …` or `may have happened: …`. */
  markRead?: (chat: string, id: string) => Promise<void>;
  /** The id `read` gives a message it sent into `chat`, from the id `send` returned (Matrix: a bare `$event` once the homeserver holds it); an id already as `read` gives it comes back as it is; none where they are the same. */
  messageIdOf?: (chat: string, id: string) => string;
  /** For a chat it can open (a new 1:1 chat, a new issue): its name there, none when it has no such chat. */
  opens?: (chat: string) => Promise<string | undefined>;
  /** How `to` names a chat it can open, for the agent asking (with `opens`). */
  opensHint?: string;
  /** How many people a chat holds, him included, as its network keeps them (a draft's "N people"); none when it can't say. */
  people?: (chat: string) => number | undefined;
  /** What of this draft its chat can't take (what `takes` says no to, by `takesProblemOf`, then its own limits: a file of this kind or size…), asked again just before the send; none when it takes all. */
  refusal: (draft: Outgoing) => Promise<string | Refused | undefined>;
  /** Sends once per `txn`; the sent messages' ids once confirmed, in order, at least one (Life's own event ids where it knows them; a draft whose files go as several messages has one each). `onHanded` is called as the network or the app takes each message, before the wait to see it, with that message's id (Life's own, as the send returns them) where the path knows it already, so a chat page names it with its card the moment it can land; `isLast` with the id of the draft's last message: nothing more of it will be handed over. Throws `not sent: …` (nothing went) or `may have gone: …`. */
  send: (
    draft: Outgoing,
    txn: string,
    onHanded?: (ids?: readonly string[], isLast?: boolean) => void,
    onBody?: (body: string) => void
  ) => Promise<string[]>;
  /** What a chat takes besides text: the one source of `refusal`'s reply, reaction, mention and file rules, and what `read_chat_history` tells an agent. Synchronous: one local read, never a network call. `from`: a mail's sender, as not every account of his takes the same. */
  takes: (chat: string, from?: string) => ChatTakes;
  /** Shows (`on`, lapsing after 15 s unless renewed) or clears his typing in `chat` (a chat act). Throws `not done: …`; never confirmed. */
  typing?: (chat: string, on: boolean) => Promise<void>;
  /** Removes his own chat reaction `key` from message `id` (a chat act). Throws `not done: …` or `may have happened: …`. */
  unreact?: (chat: string, id: string, key: string) => Promise<void>;
  /**
   * Deletes his own message `id` for everyone, resolving once its network confirms: his Undo (`unsendDraft`) or his
   * unsend (a chat act), each only once `unsendLine` says it may now. Throws `not deleted: …` or `may not be deleted: …`. None where nothing can be
   * unsent (mail; iMessage only through iMessage automation).
   */
  unsend?: (chat: string, id: string) => Promise<void>;
  /** What the other side will see once `unsend` deletes a message sent at `sentAt`; none when the chat allows no delete now (too old, or never). */
  unsendLine?: (chat: string, sentAt: string, now: Date) => string | undefined;
}

/**
 * A chat source's reads for Messaging (glossary "messaging reads"): its chats and their pages, read live or from the
 * archive. Every read bounds `at` or reads through a `(chat, …)` index (`scripts/gates/source-query-plans.test.ts`). Ids are the ids
 * `read` gives; chats are canonical keys (`readChatKeyOf`).
 */
export interface MessagingReads {
  /**
   * Rows past `from` in every table a chat page reads (messages, reactions, stickers, details, edit versions): the chats
   * they moved and the messages, each by its read id and chat. Not `incoming`, which gives only a message's first row and
   * feeds agents.
   */
  changed: (from: ChangeCursor) => {
    chats: string[];
    messages: { chat: string; id: string }[];
    to: ChangeCursor;
  };
  /**
   * The SQLite stores `changed` reads: while none moved (`readStoreStamp`), `changed` past where it last ended finds
   * nothing, so a reader may skip it. None: `changed` is always asked.
   */
  changeStores?: string[];
  /**
   * Each chat's newest message, name, group flag and members, newest first: chats whose newest message is at or after
   * `since` and before `before`, plus every chat in `chats` whatever its age.
   */
  chatList: (
    since: Date,
    before?: Date,
    options?: { chats?: string[]; only?: true }
  ) => ChatSummary[];
  /**
   * The chat a message belongs to, by its read id: for a source whose read id carries no chat key (iMessage's
   * `imessage:<guid>`). None when the source's ids carry their chat (`idPartsOf`) or the message is not there.
   */
  chatOfMessage?: (id: string) => string | undefined;
  /**
   * The chat a homeserver room is (`/sync`): a bridged source answers for its portal rooms, WhatsApp for its bridge's.
   * None for a room it doesn't own.
   */
  chatOfRoom?: (room: string) => string | undefined;
  /** Where `changed` would end now, read at once (no row read): a first pass starts from here, history being no news. */
  end: () => ChangeCursor;
  /** The file a chat file token names, read now; none when the message or that part is gone. */
  fileOf: (chat: string, id: string, part: FilePart) => ChatFile | undefined;
  /** True when historical `read()` rows carry the chat's live current title instead of a per-message archived title (e.g. iMessage `chat.display_name`). */
  hasLiveOnlyChatName?: boolean;
  /**
   * For a store that changes rows in place (iMessage, native WhatsApp): one fingerprint per chat with messages in the
   * last 7 days, read live, over receipts, unread counts, edits and unsends. None where every change is a new row.
   */
  inPlace?: () => Map<string, string>;
  /** The store files whose change means `inPlace` may have moved, read by stat (the apps hold them open). */
  inPlaceFiles?: string[];
  /** Exact messages read together for search's source re-check, under their canonical chat keys. */
  messagesById?: (messages: { chat: string; id: string }[]) => ChatMessage[];
  /**
   * One chat's messages newest first: strictly before or after an `(at, id)` cursor, the newest without one, or centred
   * on the message `around` (a read id).
   */
  page: (
    chat: string,
    at: { after?: ChatCursor; around?: string; before?: ChatCursor },
    limit: number
  ) => ChatMessage[];
  /**
   * The chat key rule read once: the canonical key of any key a chat is stored or drafted under (WhatsApp folds a `@lid`
   * to its phone JID; else itself). Read it once per call and apply it to every key.
   */
  readChatKeyOf: () => (key: string) => string;
  /** One chat's source events in `[since, before)`, oldest first, read chat-scoped without materializing other chats. */
  readEvents?: (chat: string, since: Date, before?: Date) => SourceEvent[];
  /** Read through, live from the network's own store, of each chat given (canonical keys). */
  readThrough: (chats: string[]) => Map<string, ReadThrough>;
  /** Single implementer (iMessage): reads Messages.app typing indicator for open watch leases (`host/messaging/chat-sync.ts`). */
  readTyping?: (chat: string) => Promise<boolean | undefined>;
  /**
   * The chat's newest title proven to exist before `before` (from archived rows with both `at < before` and
   * `seenAt < before`, excluding rows where `isHiddenId(readId)` is true). None when the source cannot prove
   * historical titles or no qualifying row exists.
   */
  titleBefore?: (
    chat: string,
    before: Date,
    isHiddenId: (id: string) => boolean
  ) => string | undefined;
  /** Every text version of one message, oldest first, each with its edit's instant; empty when it was never edited. */
  versions: (chat: string, id: string) => { at: string; text: string }[];
}
