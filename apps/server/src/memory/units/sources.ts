import { clock, readEndOf } from "../../core/clock";
import { unreadable } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { SOURCE_NAMES, type SourceName } from "../../core/names";
import { WINDOWS } from "../../core/platform";
import { settings } from "../../core/settings";
import type { SourceEvent } from "../../records/source";
import { appleHealthSource } from "../../sources/apple-health";
import { archiveDb, readArchivedHolding } from "../../sources/archived";
import { assistantSources } from "../../sources/assistants";
import { bridgedSources } from "../../sources/bridged-sources";
import type {
  AppStore,
  Descriptor,
  ExportConversation,
} from "../../sources/contract";
import { githubSource, gitSource } from "../../sources/github";
import { imessageSource } from "../../sources/imessage-source";
import { gmailSource, mailSource } from "../../sources/mail-sources";
import {
  mergeOwnMailAccounts,
  type OwnMailAccount,
} from "../../sources/normalize";
import { notesSource } from "../../sources/notes";
import { phoneSource } from "../../sources/phone";
import { photosSource } from "../../sources/photos";
import { screenSource } from "../../sources/screen";
import { voiceSource } from "../../sources/voice-server/voice-server-feed";
import { whatsappSource } from "../../sources/whatsapp-source";
import { deletionsNow } from "../corrections/corrections";
import { deletedEventsOf } from "../corrections/deletions";
import { agentSource } from "./agent-source";
import { readFiles, registerFileByteReaders, showFiles } from "./message-files";
import { toldLifeSource } from "./told-life";

// The registry: every source's descriptor (`Descriptor`, `contract.ts`), each exported by its reader, listed here in cut
// order. The tables of sources are derived from it (`tablesOf`, below).

/**
 * Cut order: of two units with the same content, the first stays and the second is dropped as a duplicate.
 * Verified at runtime against `SOURCE_NAMES` so every source in `core/names.ts` is registered once.
 */
const CUT_ORDER: readonly SourceName[] = [
  "voice",
  "imessage",
  "whatsapp",
  "phone",
  ...bridgedSources.map((s) => s.name),
  "github",
  "mail",
  "gmail",
  "notes",
  ...assistantSources.map((s) => s.name),
  "told-life",
  "agent",
  "git",
  "screen",
  "apple-health",
  "photos",
];

const DESCRIPTORS: Record<SourceName, Descriptor> = Object.fromEntries(
  [
    voiceSource,
    imessageSource,
    whatsappSource,
    phoneSource,
    ...bridgedSources,
    githubSource,
    mailSource,
    gmailSource,
    notesSource,
    ...assistantSources,
    toldLifeSource,
    agentSource,
    gitSource,
    screenSource,
    appleHealthSource,
    photosSource,
  ].map((s) => [s.name, s])
) as Record<SourceName, Descriptor>;

if (
  CUT_ORDER.length !== SOURCE_NAMES.length ||
  SOURCE_NAMES.some((n) => !(n in DESCRIPTORS))
) {
  throw new Error("SOURCES registry does not match SOURCE_NAMES");
}

const LISTED: Descriptor[] = CUT_ORDER.map((name) => DESCRIPTORS[name]);

/** Whether its app is on this system: a Mac-only one only on the Mac. */
export const appHere = (s: Descriptor) => !(s.macOnly && WINDOWS);

export const SOURCES = LISTED.map((s): Descriptor => {
  if (!(s.store || appHere(s))) {
    return { ...s, missing: () => "macOS only" };
  }
  // An archived source is there once the archive has copied its store.
  const { store } = s;
  return store
    ? {
        ...s,
        holding: () => readArchivedHolding(s.name, store.copies),
        missing: () =>
          unreadable(archiveDb(s.name), `${s.label} not archived yet`),
      }
    : s;
});

/** The sources he turned on (the `sources` setting), in cut order: no other is read, searched or shown. */
export const enabledSources = <T extends Descriptor>(
  all: T[] = SOURCES as T[],
  on = settings().sources
) => all.filter((s) => on.includes(s.name));

/**
 * Whether source `name` is among `sources` (those he turned on; `readySources()` for those readable now): for a step
 * that calls that one source's own reader. Anything else asks a source's kind or what it can do, never its name.
 */
export const isSourceOn = (
  name: SourceName,
  sources: readonly Descriptor[] = enabledSources()
) => sources.some((s) => s.name === name);

export type Archived = Descriptor & { store: AppStore };
/**
 * The sources whose app store an archive holds, on any system: an export carries them all, and an archive moved from
 * the Mac keeps its deleted messages.
 */
export const ARCHIVED = SOURCES.filter((s): s is Archived => Boolean(s.store));
/** The archived sources he turned on that this system copies: no other app is opened, and a Mac-only one only on the Mac. */
export type CopyingStore = Archived & {
  store: AppStore & { copy: NonNullable<AppStore["copy"]> };
};
export const keptStores = (on = settings().sources) =>
  enabledSources(ARCHIVED, on).filter(
    (s): s is CopyingStore => Boolean(s.store.copy) && appHere(s)
  );

/**
 * The sources he turned on that can be read now. One that can't (`missing`: not set up, or its access gone) is left out,
 * its units and its days' episodes kept, shown as "can't read",
 * so it never fails a night (`gather` logs why); one that can be read and then throws still does (`safely`).
 */
export const readySources = (all = enabledSources()) =>
  all.filter((s) => !s.missing?.());

/** A source's earliest stored instant: null when it is missing, has nothing, or its read fails. */
export function earliestOf(source: Descriptor): string | null {
  if (source.missing?.()) {
    return null;
  }
  try {
    return source.holding?.()?.earliest ?? null;
  } catch {
    return null;
  }
}

/** Whether a voice source is on and set up: what the watcher listens to, and what voice search and `read_day` read. */
export const listening = () => readySources().some((s) => s.kind === "voice");

const BY_NAME = new Map(SOURCES.map((s) => [s.name, s]));
/** A stored source name's descriptor: every name has one (`sources.test.ts`). */
export const sourceOf = (name: SourceName) => BY_NAME.get(name) as Descriptor;
export const kindOf = (name: SourceName) => sourceOf(name).kind;
/** Where he writes with people: a chat or mail. Only such a unit's reading is continued (`continuedFrom`). */
export const isWithPeople = (kind: Descriptor["kind"]) =>
  kind === "chat" || kind === "mail";
/** Whether a chat is 1:1: not a group by its id (its source's `group`), or, for a source that cannot tell, one other sender at most. */
export const isDirect = (name: SourceName, chat: string, others: number) => {
  const { group } = sourceOf(name);
  return group ? !group(chat) : others <= 1;
};
/** The link that opens a chat in its network's app: the first of `handles` (the chat's own, then a sender's) its network opens (`chatLinkOf`; a WhatsApp `@lid` opens nothing); none when none does. */
export const chatOpenUrlOf = (
  name: SourceName,
  handles: readonly (string | undefined)[]
) =>
  handles
    .map((h) => h && sourceOf(name).chatLinkOf?.(h))
    .find((url): url is string => Boolean(url));

/** A source whose events show their files as lines, as the ledger has them now. */
const withFiles =
  (read: (since: Date, before?: Date) => SourceEvent[]) =>
  (since: Date, before?: Date): SourceEvent[] =>
    showFiles(read(since, before), readFiles());

/**
 * A source's reader with what he deleted applied (`deletedEventsOf`), never past a replayed copy's clock (`readEndOf`):
 * the one way a source's words come in, the draft paths aside (`draft-ask.ts` and `draft-send.ts`, which must send exactly what he approved).
 */
export const deletedReadOf =
  (name: string, read: (since: Date, before?: Date) => SourceEvent[]) =>
  (since: Date, before?: Date): SourceEvent[] =>
    deletedEventsOf(name, read(since, readEndOf(before)), deletionsNow());

/** Whether search reads a source's text as passages (`passages.ts`): chats, mail, his own writing and his photos, one passage each. */
export const isSearched = (s: Pick<Descriptor, "kind">) =>
  s.kind === "chat" ||
  s.kind === "mail" ||
  s.kind === "own_writing" ||
  s.kind === "photos";

/**
 * The tables of sources the steps outside `gather` read, derived from a registry (`SOURCES`; another in a test): each
 * a source's name to its reader (its events showing their files), in cut order.
 */
/** A source with a reader, which a table can read (not the voice server's, not one Life no longer reads). */
export type Readable = Descriptor & {
  read: (since: Date, before?: Date) => SourceEvent[];
};
/** Whether a source has a reader, so a table can read it. */
export const hasReader = (s: Descriptor): s is Readable =>
  s.kind !== "voice" && Boolean(s.read);

/** The other mail sources Life reads, which may hold a copy of `source`'s mail (Gmail, for an account Mail leaves out). */
export const otherMailReadersOf = (source: Descriptor) =>
  source.kind === "mail"
    ? enabledSources()
        .filter((s) => s.kind === "mail" && s.name !== source.name)
        .map((s) => sourceOf(s.name))
        .filter(hasReader)
    : [];

/** A stored-only source has no reader (`read`), only its previously built units. */
export const isStoredOnly = (s: Descriptor) =>
  s.kind !== "voice" && !hasReader(s);

export function tablesOf(sources: Descriptor[]) {
  const messages = sources.filter(hasReader);
  const readers = (
    keep: (s: (typeof messages)[number]) => boolean,
    show = withFiles
  ) =>
    Object.fromEntries(
      messages
        .filter(keep)
        .map((s) => [s.name, show(deletedReadOf(s.name, s.read))])
    );
  return {
    /** The chat apps, where people speak for themselves (not mail, nor his notes). */
    CHATS: readers((s) => s.kind === "chat"),
    /** His own writing (his notes, his imported assistant chats), as days of his persona: read by personas only. */
    OWN_WRITING: readers((s) => s.kind === "own_writing"),
    /** What `search` reads chat messages and notes from: the sources it has a window for. */
    SEARCHED: readers((s) => isSearched(s) && s.kind !== "mail"),
    /** The mail `search` reads, in a section of its own. */
    SEARCHED_MAIL: readers((s) => s.kind === "mail"),
    /**
     * Where he writes with people, as the sources give it (no file lines): the chat apps and mail. Read over years once a
     * night (`readWithPeople`, closeness.ts), the one read of sources outside `gather`: closeness counts its 1:1 days and
     * personas sample their messages, 1:1 and in groups (their recordings come from the stored units).
     */
    WITH_PEOPLE: readers(
      (s) => isWithPeople(s.kind),
      (read) => read
    ),
  };
}
/** The tables of the sources that can be read now, worked out on each call (settings and permissions change). */
export const tables = () => tablesOf(readySources());
export type Tables = ReturnType<typeof tablesOf>;

/**
 * Reads one source. A broken one is logged and named in `failed`, and gives no rows: the caller must not
 * mistake that for a quiet day (a unit file rebuilt without that source's units would lose them).
 */
export async function safely<T>(
  source: string,
  read: () => T[] | Promise<T[]>,
  failed: string[],
  isEveryReadLogged = true
): Promise<T[]> {
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);
  try {
    // ponytail: no timeout, every reader is synchronous (a timer could not fire); a hung source holds the run.
    const rows = await read();
    if (isEveryReadLogged) {
      log("source.read", { count: rows.length, ms: ms(), ok: true, source });
    }
    return rows;
  } catch (e) {
    log("source.read", {
      ...errorOf(e),
      ms: ms(),
      ok: false,
      source,
    });
    failed.push(source);
    return [];
  }
}

/** `safely`, logging only a failure: a read repeated every few minutes (the watcher's sync of today). */
export const quietly: typeof safely = (source, read, failed) =>
  safely(source, read, failed, false);

let mailAccountsCache: { accounts: OwnMailAccount[]; at: number } | undefined;

/**
 * His mail accounts composed from every `Descriptor.ownAccounts` (Gmail active accounts first with Apple Mail's aliases,
 * then Mail's remaining accounts), cached for one minute for synchronous wait filters (`events/`).
 */
export function ownMailAccountsNow(now = clock().getTime()): OwnMailAccount[] {
  if (!mailAccountsCache || now - mailAccountsCache.at > 60_000) {
    const parts = SOURCES.flatMap((s) =>
      s.ownAccounts ? [s.ownAccounts()] : []
    );
    const accounts = mergeOwnMailAccounts(
      parts.flatMap((p) => p.active),
      parts.filter((p) => p.active.length === 0).flatMap((p) => p.accounts)
    );
    mailAccountsCache = { accounts, at: now };
  }
  return mailAccountsCache.accounts;
}

/** His own mail addresses across every mail source (`Descriptor.ownAccounts`), lower-cased. */
export const ownMailAddressesNow = (): string[] => [
  ...new Set(
    SOURCES.flatMap((s) => s.ownAccounts?.().allOwnAddresses ?? []).map((a) =>
      a.toLowerCase()
    )
  ),
];

/** Reads events from one enabled non-voice source over `[since, before)` (empty when off or voice). */
export function readSource(
  name: SourceName,
  since: Date,
  before?: Date
): SourceEvent[] {
  const s = sourceOf(name);
  return isSourceOn(name) && s.kind !== "voice" && s.read
    ? s.read(since, before)
    : [];
}

/** Full imported conversation by id (`Descriptor.readConversation`). */
export const readConversationFromSources = (
  id: string
): ExportConversation | undefined => {
  for (const s of SOURCES) {
    const conv = s.readConversation?.(id);
    if (conv !== undefined) {
      return conv;
    }
  }
};

registerFileByteReaders(
  SOURCES.flatMap((s) => (s.readFileBytes ? [s.readFileBytes] : []))
);
