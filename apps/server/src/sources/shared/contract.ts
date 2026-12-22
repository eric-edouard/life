import type { FilePart } from "../../core/chat-file-token";
import { within } from "../../core/lists";
import type { ShapeReport } from "../../core/shape-report";
import type { SourceName } from "../../core/source-name";
import type { Photo, SourceEvent, SourceFile } from "../../records/source";
import type {
  ChangeCursor,
  ChatCursor,
  ChatFile,
  ChatMessage,
  ChatSummary,
  ReadThrough,
} from "../../wire/chat-message";
import type { IntegrationTerms } from "../../wire/integration";
import type { ChatOpenFacts, Network, ReachHandles } from "./networks";
import { normalizedRecipientsOf } from "./normalize";

/** How a Screen Time website stint is named: `web: <domain>`, beside app bundle ids. */
export const WEB = "web: ";

/** The words found in photos, as shown, in characters at most. */
const OCR_MAX = 300;

/** The words found in photos as shown: the first that fit `OCR_MAX` characters. */
export const ocrText = (words: string[]) =>
  within(words, OCR_MAX, (w) => w.length + 1).join(" ");

const PHOTO_ADDRESS_WORDS = /[\s,]+/;

/** The address of a photo when it says more than its place: not when the place holds it, or all its words. */
export function addressBeyond({
  address,
  place,
}: Pick<Photo, "address" | "place">) {
  const known = place?.toLowerCase() ?? "";
  return address
    ?.split(PHOTO_ADDRESS_WORDS)
    .some((w) => w && !known.includes(w.toLowerCase()))
    ? address
    : undefined;
}

// The source contract: what Life knows about each source, in one descriptor. Each reader exports its descriptor; the
// registry (`memory/units/sources.ts`) lists them in cut order. Code asks a source's kind or what it can do, never its name.

/** The plural word for what a source's `Holding.count` counts, shared with backfill token pricing (`TOKENS_PER_ITEM`). */
export type HoldingNoun =
  | "calls"
  | "commits"
  | "conversations"
  | "events"
  | "items"
  | "messages"
  | "notes"
  | "photos"
  | "readings"
  | "tasks";

/**
 * What a source holds: how many of `noun` it has (`messages`, `photos`, `commits`...), and the earliest instant among
 * them, from the same read (`descriptor.holding`).
 */
export interface Holding {
  count: number;
  earliest: string | null;
  /** The plural word for what `count` counts, for a sentence about it. */
  noun: HoldingNoun;
}

/** When a source's newest item came, by part: what its integration's health reads. */
export interface Newest {
  at: string | null;
  /** Each part's newest (the bridged networks): the quietest one decides the health. */
  parts?: { at: string; label: string }[];
}

/**
 * What one copy of a store wrote: `messages`, the new rows of its `copies` table (versions, with their files); `chatRows`,
 * the rows beside them only a chat page reads (chat reactions, stickers, message details), 0 for a store with none.
 */
export interface Copied {
  chatRows: number;
  messages: number;
}

/**
 * An app's own store the archive copies (`archive.ts`), because the app wipes what is deleted or ages out. `app` writes
 * it and is kept running: closed, it receives nothing. `copy` copies what is new and says what it wrote (none for a
 * store Life no longer copies, which stays in the archive and its exports); `copies` is the table each copy is a row of.
 * `deleted`: what the app deletes is kept in the archive's `deleted` view, `media` its column that names a copied file.
 */
export interface AppStore {
  /** The app that writes it, kept open; none for a bridge (the bridges' one job keeps it running). */
  app?: string;
  /** Single implementer (WhatsApp): current capture-blocking issue on the bridge archive, if any (`host/bridges/bridge-check.ts`). */
  captureIssue?: () => string | undefined;
  copies: string;
  /** Copies what is new into the archive (a chat's `messages` mark `MESSAGES_ARRIVED`, its `chatRows` `CHATS_CHANGED`), none for a store Life no longer copies. A copy over the network is async: the archive never waits on it to copy the other stores. */
  copy?: () => Copied | Promise<Copied>;
  deleted?: { media?: string };
  /** Single implementer (WhatsApp): reads status or queues an explicit older-store history import (`host/commands/archive-command.ts`). */
  historyImport?: (action: "start" | "status") => {
    added: number;
    phase: string;
  };
}
/**
 * A card's draft as a send path takes it: `text`, `files` (in order, each its `size`, which refusals read, and the `path` of the send's own copy of it, checked against the digest the card showed and empty until the send),
 * `onMessage` (a message's id as `read` gives it: replied to, or with `reaction` reacted to), `mentions` (senders as
 * `read` gives them, each an `@name` of `text`).
 */
export interface Outgoing {
  cc?: string;
  /** A mail's `to` is its addresses, and its `chat`. */
  chat: string;
  files?: { mime: string; name: string; path: string; size: number }[];
  from?: string;
  mentions?: { name: string; sender: string }[];
  onMessage?: string;
  reaction?: string;
  subject?: string;
  text?: string;
  to?: string;
}

/**
 * What a chat takes besides text (`chat-takes.ts`): `reaction` true, or only these emoji; `edit` of his own message and
 * `unsend` of it for everyone, each within its window (seconds since it was sent; none: any age) and edits up to
 * `maxCount`; `typing` and `readReceipts`, whether his typing and his read receipts can reach it now.
 */
export interface ChatTakes {
  edit: false | { maxAgeS?: number; maxCount?: number };
  file: boolean;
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
  edit?: (chat: string, id: string, text: string) => Promise<void>;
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
  refusal: (draft: Outgoing) => Promise<string | undefined>;
  /** Sends once per `txn`; the sent messages' ids once confirmed, in order, at least one (Life's own event ids where it knows them; a draft whose files go as several messages has one each). `onHanded` is called as the network or the app takes each message, before the wait to see it, with that message's id (Life's own, as the send returns them) where the path knows it already, so a chat page names it with its card the moment it can land; `isLast` with the id of the draft's last message: nothing more of it will be handed over. Throws `not sent: …` (nothing went) or `may have gone: …`. */
  send: (
    draft: Outgoing,
    txn: string,
    onHanded?: (ids?: readonly string[], isLast?: boolean) => void
  ) => Promise<string[]>;
  /** What a chat takes besides text: the one source of `refusal`'s reply, reaction, mention and file rules, and what `read_chat_history` tells an agent. Synchronous: one local read, never a network call. */
  takes: (chat: string) => ChatTakes;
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

/** A message as its store first wrote it (`incoming`): its row there, its id as `read` gives it and its time. */
export interface NewRow {
  at: string;
  id: string;
  row: number;
}

/** A picture someone shows on a source (a person picture, `docs/glossary.md`), by the handles Life reads them as; a group chat's own image (a chat picture) by its `chat` key. */
export interface Picture {
  bytes: Uint8Array;
  chat?: string;
  handles: string[];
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

/** When a message was written, by its id: its versions' first and last instants, which its source's `read` then reads. */
export interface MessageAt {
  first: string;
  last: string;
}

/** What reading an export takes from memory (a source reads none): his names in truth/ (his own side), and the instant a wall clock reads as now. */
export interface ExportContext {
  atWall: (day: string, hm: string) => string;
  ownerNames: string[];
}

/** What keeping an export did: `message`, the line it prints; `isRefused`, nothing kept (not this source's after all); its messages' span; its counts, printed with the step's result. */
export interface KeptExport {
  counts?: Record<string, unknown>;
  first?: string;
  isRefused?: true;
  last?: string;
  message?: string;
}

/** One conversation in an assistant export (`ExportDoor.judgeable`, `Descriptor.readConversation`). */
export interface ExportConversation {
  id: string;
  messages: {
    at: string;
    fromMe: boolean;
    id: string;
    tags?: string[];
    text: string;
  }[];
  title: string;
  updatedAt: string;
}

/** What judging an assistant export folder would change and ask about (`memory/intake/imports.ts`). */
export interface JudgedImportPlan {
  after: Map<string, { first: ExportConversation; latest: ExportConversation }>;
  changed: { before?: ExportConversation; now: ExportConversation }[];
  /** These very bytes are kept already: `changed` is planned again as a crash may have left it, and nothing is new. */
  isHeld: boolean;
  keep: () => void;
  merged: ExportConversation[];
  source: SourceName;
}

/** How `bun life import` brings in a source's own export: the one door (`importFolder`, `memory/intake/imports.ts`) picks the source whose `isExport` says yes. */
export interface ExportDoor {
  /**
   * Single implementer (WhatsApp): the archive loop's pass drains a bounded slice of dropped export files into the
   * archive (`host/processes/archive.ts`); the door keeps which it tried this process, only those still on disk.
   */
  drainPending?: (ctx: {
    atWallOf: (copiedAt: string) => (day: string, hm: string) => string;
    ownerNames: string[];
  }) => { added: number; failed: ShapeReport[] };
  /** What importing it would bring, counted, nothing kept; `isUnreadable` when Life can't read its shape. None for an imported source: memory counts what its judging would read (`dryRun`). */
  dry?: (
    path: string,
    ctx: ExportContext
  ) => {
    counts: Record<string, unknown>;
    isUnreadable?: true;
  };
  /** The messages whose files it brought, written from `since` on: what an import describes. None when an import only keeps it, for its source's own reader. */
  filesOf?: (since: Date) => SourceEvent[];
  /** Whether `path` (a folder or a file) is this source's export. */
  isExport: (path: string) => boolean;
  /** Assistant exports judged by the model (`claude`, `chatgpt`): plans changes and filters kept turns (`memory/intake/imports.ts`). */
  judgeable?: {
    isKeptText: (text: string) => boolean;
    plan: (folder: string) => JudgedImportPlan;
  };
  /** Keeps it in his data, never replacing an earlier one. */
  keep: (path: string, ctx: ExportContext) => KeptExport;
  /** The kept copies Life cannot read now, each with its shape report and when it was copied: reported as paused (`offerPausedImportReports`). `dirs` names other places than his data's own (a test). */
  paused?: (dirs: { archive?: string; data?: string }) => {
    at: string;
    report: ShapeReport;
  }[];
  /** `keep` writes into the archive: it runs as the archive's one writer (its lock held). */
  writesArchive?: true;
}

/** A photo waiting for an AI description (`Descriptor.photos`). */
export interface WaitingPhoto {
  original?: string;
  preview?: string;
  uuid: string;
}

/** A photo description outcome written by `host/watcher/describe-photos.ts` (`Descriptor.photos`). */
export interface PhotoDescriptionRow {
  error?: string;
  model: string;
  outcome: "described" | "failed" | "no-image";
  text?: string;
  uuid: string;
}

/** A payment slip candidate found in Photos (`Descriptor.photos`). */
export interface PaymentSlipCandidate {
  amount: "seen" | "unread";
  at: string;
  path: string;
  savedBy?: string;
}

/** On-demand file-byte reader for source-managed files (`mail` .emlx parts, `gmail` raw attachments). */
export interface FileBytesReader {
  /** Whether this source can fetch bytes for `file` even without a local `path` (Gmail attachments). */
  canRead?: (file: SourceFile) => boolean;
  /** Reads the bytes of `file`, or returns undefined if this source does not own it. */
  read: (file: SourceFile) => Buffer | undefined | Promise<Buffer | undefined>;
}

/** Single implementer (iMessage): runs the live Messages.app automation self-test (`host/platform/mac-access.ts`). */
export type AutomationProver = (ownHandles: readonly string[]) => Promise<
  {
    act: "edit" | "reaction" | "read" | "reply" | "typing" | "unsend";
    why?: string;
  }[]
>;
/** Historical time-zone sample returned by `Descriptor.zoneSamples` (`mail` Date headers or `photos` UTC offsets). */
export type ZoneSample =
  | { kind: "mail"; date?: string }
  | { kind: "photos"; at: string; offset: number };

export type Descriptor = {
  /** The app's root on his phone (`whatsapp://`), where a chat with no exact link lands (glossary "chat open link"). */
  appOpenUrl?: string;
  /** Single implementer (Apple Health): watcher job syncs phone-uploaded measurements and auto-enables on first upload (`host/watcher/watch-jobs.ts`). */
  backgroundSync?: {
    hasLocalCopy: () => boolean;
    hasRemoteData: () => Promise<boolean>;
    sync: () => Promise<void>;
  };
  /** The bridge network it sends or reads through (`NETWORKS`); none for a source on no bridge. */
  bridge?: Network;
  /**
   * Single implementer (Phone): a source with calls but no messaging reads (glossary "calls with"): its 1:1 calls in
   * `[since, before)` whose other party's contact key (`writtenContactKeyOf`) is one of `keys`, raw (the host applies deletions).
   */
  callsWith?: (keys: string[], since: Date, before: Date) => SourceEvent[];
  /** On by default on a fresh install (`host/setup/init.ts`, `DEFAULT_SOURCES`): needs nothing from the owner. */
  defaultOn?: true;
  /** Single implementer (Gmail): its Google account is what Google's sign-in, integrations and contacts sync turn on (glossary "google account"). */
  googleAccount?: true;
  /** Single implementer (WhatsApp): folds ephemeral `@lid` handles to phone numbers in `memory/people/who.ts`. */
  handleAliases?: () => Map<string, string>;
  /** How a person's directory/Contacts handles map to this source on the People page (`memory/people/reach.ts`), ordered by `order`. */
  reach?: { handles: (d: ReachHandles) => string[]; order: number };
  /** Single implementer (GitHub): its ids hold `/` in the id, so the chat ends at the last `/` (`idPartsOf`, `normalize.ts`). */
  idParts?: "last-slash";
  /** Single implementer (Apple Mail): moved to junk or trash after it was read, a mail's id by a stored message (glossary "junk mail"); `close-junked-matters.ts`, the nightly. */
  junkMail?: {
    idOfMessage: (message: string) => string | undefined;
    readSkipped: (ids: readonly string[]) => ReadonlySet<string>;
  };
  /** Single implementer (WhatsApp): linked-device archive appender and text-upload import door (`host/platform/whatsapp-live.ts`, `host/windows/whatsapp-import.ts`, `host/windows/connect-whatsapp.ts`). */
  linked?: {
    append: (value: unknown, archive?: string) => boolean;
    keepExport: (path: string, ctx: ExportContext) => KeptExport;
  };
  /** Mail accounts owned by this source (`mail`, `gmail`), composed by `memory/units/sources.ts` for event filters and the send guard. */
  ownAccounts?: () => {
    accounts: { address?: string; addresses: string[] }[];
    active: string[];
    allOwnAddresses: string[];
  };
  /** Single implementer (Photos): exposes photo description queue and payment slip lookup (`host/watcher/describe-photos.ts`, `memory/owner-requests/payment-slip.ts`). */
  photos?: {
    descriptionPrompt: string;
    descriptionsPath: string;
    libraryDir: string;
    readSlips: (
      q: { amount: number; from: Date; until: Date },
      library?: string
    ) => PaymentSlipCandidate[];
    waiting: (
      limit: number,
      since: Date,
      library?: string,
      descriptions?: string
    ) => WaitingPhoto[];
    writeDescriptions: (rows: PhotoDescriptionRow[], path?: string) => void;
  };
  /** Single implementer (iMessage): runs the live Messages.app automation self-test (`host/platform/mac-access.ts`). */
  proveAutomation?: AutomationProver;
  /** Full imported conversation by id (`claude`, `chatgpt`), for `memory/lookups/find-refs.ts` and `memory/lookups/words.ts`. */
  readConversation?: (id: string) => ExportConversation | undefined;
  /** On-demand bytes of a source-managed file (`mail` .emlx parts, `gmail` raw attachments), for `memory/units/message-files.ts`. */
  readFileBytes?: FileBytesReader;
  /** Historical time-zone evidence in `[since, before)` (`mail` sent Date headers, `photos` UTC offsets), for `memory/units/historical-zones.ts`. */
  zoneSamples?: (since: Date, before: Date) => ZoneSample[];
  /** Single implementer (Screen Time): its bounded stints in `[since, before)` (glossary "stint"), read for the nightly's line, the calendar's screen blocks and the voice naming. */
  stints?: (since: Date, before?: Date) => SourceEvent[];
  /** Single implementer (Told Life): its words are what he told Life, so `save_owner_words_to_memory` is offered only while it is on (`host/http/tools/instruction-tools.ts`). */
  toldLife?: true;
  /** Whether a chat is a group, told by its id: then every other chat is 1:1, whatever handles one person wrote from. */
  group?: (chat: string) => boolean;
  /** The handle a 1:1 chat's key holds (who wrote a fact that predates `speakerFrom`). */
  handleOf?: (key: string) => string | undefined;
  /** The network's own link that opens a 1:1 chat with a handle (WhatsApp's `wa.me`, Messages' `sms:`, Telegram's `t.me`, Mail's `mailto:`); none for a handle it can't open, or a network without one. */
  chatLinkOf?: (handle: string) => string | undefined;
  /** The exact thread in the app on his phone (glossary "chat open link"); none when no link opens it, so `appOpenUrl` does. Not `chatLinkOf`. */
  chatOpenOf?: (c: ChatOpenFacts) => string | undefined;
  /** The name the network itself shows for a sender who is in no one's contacts (WhatsApp's push name); none when it shows none. Read from the network's own store, never stored. */
  shownNameOf?: (handle: string) => string | undefined;
  /**
   * For a chat or mail source with an ordered store: the messages its store first wrote from row `from` on (none
   * without one), oldest row first, and one past its last row (`events.ts`). An edit, a delete or a second copy of a message is not a new
   * message. Without it, the source has no events.
   */
  incoming?: (from?: number) => { end: number; rows: NewRow[] };
  /** For a chat or mail source whose store finds a message by its id (as `read` gives it), whatever its age: when it was written. */
  messageAt?: (id: string) => MessageAt | undefined;
  /**
   * It records without him doing anything (a chat archive, mail, the pendant): only such a source covers a day
   * (`memory/units/coverage.ts`). One that records only when he acts (a photo, a commit, a note) covers nothing.
   */
  capturesOnItsOwn?: true;
  /** What keeps it from being read now (a permission, an app never opened, a part not set up); nothing when it can be. */
  missing?: () => string | undefined;
  /** True when the underlying local store path itself is absent (`ENOENT`), distinct from a permission denial. */
  storeAbsent?: () => boolean;
  /** Its chats as Messaging reads them (glossary "messaging reads"); none for a source Messaging doesn't list. */
  messaging?: MessagingReads;
  /** How `bun life import` brings in its own export; none for a source without one. */
  exports?: ExportDoor;
  /** Imported from exports: its conversations' units are read only once the import step kept them (the `not-kept` rule). */
  imported?: boolean;
  /** Its terms as an integration (`wire/integration.ts`), a bridged source's its network's; none only for Told Life and Agents. */
  integration?: IntegrationTerms;
  /**
   * Its app exists only on the Mac (`platform.ts`): elsewhere it is never read, or, with a `store`, read from the
   * archive's copy and never copied.
   */
  macOnly?: true;
  /** What he calls it. */
  label: string;
  /**
   * Its senders are phones or emails however written, a bare number too (Messages, the Phone app; Photos' pictured
   * people, a Contacts field or a name): read through their contact key (`writtenContactKeyOf`). Without it a bare
   * number is a network's id, read exactly as written.
   */
  hasPhoneHandles?: true;
  /** The pictures its people show (a bridge's ghosts' avatars, the photos shared through Messages); none without. */
  pictures?: () => Picture[];
  /** No longer offered to new installs (kept only to read existing archives/units when already turned on): nothing new comes, so never an arrival nor a wait. */
  retired?: true;
  /** How a card's draft goes into one of its chats (`memory/owner-requests/draft-send.ts`); a source without it sends nothing. */
  send?: SendPath;
  /** What turns it on instead of its own row in setup: his Google sign-in (Gmail), the phone's app (Apple Health). */
  setupBy?: "google" | "phone";
  /** The app store the archive keeps a copy of; its units are read from that copy. */
  store?: AppStore;
  name: SourceName;
  /** Its newest item (the status snapshot's card); a voice source's is the voice server's to tell. */
  newest?: () => Newest | Promise<Newest>;
  /** What it holds, in one read of its metadata, no message text; null when its store is not there. */
  holding?: () => Holding | null;
  /** How long it may stay silent before its card turns amber (`toneOf`, integration-health.ts). */
  silentAfter: number;
} & (
  | {
      /**
       * own_writing: his own writing, no one else's words (Apple Notes, his messages to AI assistants); agent: what his agents
       * report they did, evidence of it, never anyone's words; screen: the time he spent in each app and website, as his
       * devices record it; physical: what his devices measure of his body; photos: his library, as Apple's analysis and he
       * described each photo.
       */
      kind:
        | "agent"
        | "chat"
        | "mail"
        | "own_writing"
        | "screen"
        | "physical"
        | "photos"
        | "repo";
      /**
       * Called with `since` alone, so a reader may take its own optional arguments. None for a source Life no longer
       * reads (`git`): its stored units stay, and their text is what the unit kept (`units.ts` `readBuiltFor`).
       */
      read?: (since: Date, before?: Date) => SourceEvent[];
      /** Optional hangup-indexed call reader for agent service recovery when a call's start predates its end window. */
      readEnded?: (since: Date, through: Date) => SourceEvent[];
      /** Mail only: his own mail since `since`, from any of his accounts, to any of `addresses` (a draft's check, `readHisMailTo`). */
      readSentTo?: (addresses: readonly string[], since: Date) => SentMail[];
    }
  /** Recorded conversations: their units come from the watcher's store, their words from the voice server. */
  | { kind: "voice" }
);
/** Activity: what his devices record (commits, Screen Time, body measurements, photos), never someone else's words (a photo's caption is his): never extracted, importance 1 at most. */
export const isActivity = (kind: Descriptor["kind"]) =>
  kind === "repo" ||
  kind === "screen" ||
  kind === "physical" ||
  kind === "photos";

/** A mail he sent, as a draft's check reads it: when, its id (`read`'s), its subject; never its words. */
export interface SentMail {
  at: string;
  id: string;
  subject: string;
}

/** Whether `recipients` (one address a line, as Mail and the Gmail archive keep them) holds any of `addresses`, case aside. */
export const isSentToAny = (
  recipients: string | null,
  addresses: readonly string[]
) => {
  const to = new Set(normalizedRecipientsOf(recipients));
  return addresses.some((a) => to.has(a.toLowerCase()));
};
