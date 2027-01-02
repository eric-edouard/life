import { statfsSync } from "node:fs";

import type { ShapeReport } from "../../core/shape-report";
import type { SourceName } from "../../core/source-name";
import type { SourceEvent, SourceFile } from "../../records/source";
import type {
  IntegrationAppearance,
  IntegrationTerms,
} from "../../wire/integration";
import type { MessagingReads, SendPath } from "./chat-contract";
import type {
  ChatOpenFacts,
  MapEntry,
  Network,
  ReachHandles,
} from "./networks";

/** An export Life won't import, in words for him. */
export class ExportRefused extends Error {
  override name = "ExportRefused";
}

const MOST_EXPORT_BYTES = 8 * 1024 ** 3;
const SPARE_DISK_BYTES = 1024 ** 3;

/** Refuses what would not fit: more than any export holds, or more than this computer has room for. */
export function refuseIfTooLarge(bytes: number, freeBytes: number) {
  if (bytes > MOST_EXPORT_BYTES) {
    throw new ExportRefused("This file is too large to be an export.");
  }
  const missing = bytes + SPARE_DISK_BYTES - freeBytes;
  if (missing > 0) {
    throw new ExportRefused(
      `This computer needs ${Math.ceil(missing / 1e9)} GB more space to open this file.`
    );
  }
}

/** Available disk bytes at `dir`, for `refuseIfTooLarge`. */
export const freeBytesAt = (dir: string) => {
  const { bavail, bsize } = statfsSync(dir);
  return bavail * bsize;
};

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
  /** Whether the first copy of all it holds is done, or there is nothing to copy; none: once its archive is there. */
  hasFirstCopy?: () => boolean;
  /** Single implementer (WhatsApp): reads status or queues an explicit older-store history import (`host/commands/archive-command.ts`). */
  historyImport?: (action: "start" | "status") => {
    added: number;
    phase: string;
  };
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

/** Minimal read-only zip entry shape used by untrusted `.zip` export extractors. */
export interface ZipEntry {
  compressedSize: number;
  externalFileAttributes: number;
  fileName: string | Buffer;
  openReadStream: () => Promise<AsyncIterable<Uint8Array>>;
  uncompressedSize: number;
}

/** Minimal read-only zip archive shape passed into `ExportDoor.extractZip` from a statically bundled zip opener. */
export interface ZipArchive {
  close: () => void;
  eachEntry: () => AsyncIterable<ZipEntry>;
}

/** Opens a `.zip` archive with raw (un-normalized) entry names (`decodeStrings: false`). */
export type OpenZip = (path: string) => Promise<ZipArchive>;

/** How `bun life import` brings in a source's own export: the one door (`importFolder`, `memory/intake/imports.ts`) picks the source whose `isExport` says yes. */
export interface ExportDoor {
  /**
   * Single implementer (WhatsApp): the archive loop's pass drains a bounded slice of dropped export files into the
   * archive (`host/processes/archive.ts`); the door keeps which it tried this process, only those still on disk.
   */
  drainPending?: (ctx: {
    atWallOf: (copiedAt: string) => (day: string, hm: string) => string;
    ownerNames: string[];
  }) => { added: number; failed: ShapeReport[]; left: number };
  /** What importing it would bring, counted, nothing kept; `isUnreadable` when Life can't read its shape. None for an imported source: memory counts what its judging would read (`dryRun`). */
  dry?: (
    path: string,
    ctx: ExportContext
  ) => {
    counts: Record<string, unknown>;
    isUnreadable?: true;
  };
  /** Untrusted `.zip` extractor for a source that accepts zipped exports (`extractWhatsappZip`): returns the extracted path in `intoDir`, or `null` if the zip is not this source's export. */
  extractZip?: (
    zipPath: string,
    intoDir: string,
    opts: { maxBytes?: number; openZip: OpenZip }
  ) => Promise<string | null>;
  /** The messages whose files it brought, written from `since` on: what an import describes. None when an import only keeps it, for its source's own reader. */
  filesOf?: (since: Date) => SourceEvent[];
  /** Whether `path` (a folder or a file) is this source's export. */
  isExport: (path: string) => boolean;
  /** Assistant exports judged by the model (`claude`, `chatgpt`): plans changes and filters kept turns (`memory/intake/imports.ts`). */
  judgeable?: {
    isKeptText: (text: string) => boolean;
    plan: (folder: string) => JudgedImportPlan;
  };
  /** Keeps it in his data, never replacing an earlier one. `requireMessages`: refuses one Life reads no message in. */
  keep: (
    path: string,
    ctx: ExportContext,
    options?: { requireMessages?: boolean }
  ) => KeptExport;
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
  cloudGuid?: string;
  fingerprint?: string;
  original?: string;
  preview?: string;
  uuid: string;
}

/** A photo description outcome written by `host/watcher/describe-photos.ts` (`Descriptor.photos`). */
export interface PhotoDescriptionRow {
  cloudGuid?: string;
  error?: string;
  fingerprint?: string;
  model: string;
  outcome: "described" | "failed" | "no-image";
  prompt?: string;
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

/** Strict photo-only payload accepted from a paired satellite (`Descriptor.photos`). */
export interface SatellitePhotoItem {
  address?: string;
  at: string;
  caption?: string;
  cloudGuid?: string;
  description?: {
    cloudGuid?: string;
    fingerprint?: string;
    model: string;
    prompt?: string;
    text: string;
  };
  favorite: boolean;
  fingerprint?: string;
  hasOffset: boolean;
  isVideo: boolean;
  lat?: number;
  lon?: number;
  ocr: string[];
  offsetSeconds?: number;
  pictured: { handle?: string; name: string }[];
  place?: string;
  scenes: string[];
  uuid: string;
  zone?: string;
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
  /** Optional visual metadata (accent colour and symbol) sent over the wire on `/status/integrations`. */
  appearance?: IntegrationAppearance;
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
  /** Mail sources (Apple Mail, Gmail): moved to junk or trash after it was read, a mail's id by a stored message (glossary "junk mail"); `close-junked-matters.ts`, the nightly. */
  junkMail?: {
    idOfMessage: (message: string) => string | undefined;
    readSkipped: (
      ids: readonly string[]
    ) => ReadonlySet<string> | Promise<ReadonlySet<string>>;
  };
  /** Mail accounts owned by this source (`mail`, `gmail`), composed by `memory/units/sources.ts` for event filters. */
  ownAccounts?: () => {
    accounts: { address?: string; addresses: string[] }[];
    active: string[];
    allOwnAddresses: string[];
  };
  /** Single implementer (Photos): exposes photo description queue and payment slip lookup (`host/watcher/describe-photos.ts`, `memory/owner-requests/payment-slip.ts`). */
  photos?: {
    backfillFingerprints: (library?: string, descriptions?: string) => number;
    descriptionPrompt: string;
    descriptionsPath: string;
    libraryDir: string;
    readSatelliteItems: (
      since: Date,
      options?: { descriptions?: string; library?: string; prompt?: string }
    ) => SatellitePhotoItem[];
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
  /** Whether a bridge's own record names a room a group (its portal has no one other person): then never 1:1, however few are left in it. */
  isPortalGroup?: (key: string) => boolean;
  /** The one other person's id in a bridged 1:1 room, from its bridge's portal; none for a group, or a room the bridge doesn't have. */
  portalHandleOf?: (key: string) => string | undefined;
  /** The network's own link that opens a 1:1 chat with a handle (WhatsApp's `wa.me`, Messages' `sms:`, Telegram's `t.me`, Mail's `mailto:`); none for a handle it can't open, or a network without one (reach then opens the chat in Life's own Messaging). */
  chatLinkOf?: (handle: string) => string | undefined;
  /** The exact thread in the app on his phone (glossary "chat open link"); none when no link opens it, so `appOpenUrl` does. Not `chatLinkOf`. */
  chatOpenOf?: (c: ChatOpenFacts) => string | undefined;
  /** The name the network itself shows for a sender who is in no one's contacts (WhatsApp's push name); none when it shows none. Read from the network's own store, never stored. */
  shownNameOf?: (handle: string) => string | undefined;
  /** Single implementer (WhatsApp): a message's words as its chat page shows them, without the line its bridge writes over a forward. */
  shownTextOf?: (text: string) => string;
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
  /** When `missing` reports a broken dependency, what retry can fix it (`"voice"` for an auto-mintable voice-server token, `"none"` when retrying cannot fix it). */
  missingRetry?: () => "none" | "voice" | undefined;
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
  /** Its place on the computer overview's map, or false: decided for each source, so none is left off by mistake. */
  onMap: MapEntry | false;
  /** What Settings calls it in the lists of sources, where that is not its `label`. */
  settingsLabel?: string;
  /**
   * What Activity calls it after "Read" or "Saved" (`host/status/activity-words.ts`), where that is not its name on the
   * map; `saved`: what one saved unit of it is, for "Saved 2 notes".
   */
  activity?: { name?: string; saved?: string };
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
  /** Refreshes a plugin source's cached events and holding metadata before synchronous `read()` calls. */
  sync?: () => Promise<void>;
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
