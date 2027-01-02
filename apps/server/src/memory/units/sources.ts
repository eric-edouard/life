import { statSync } from "node:fs";

import { clock, readEndOf } from "../../core/clock";
import { unreadable } from "../../core/file-access";
import { linesOf } from "../../core/file-lines";
import type { FileStamp } from "../../core/file-stamp";
import { isSameFile, seenOf } from "../../core/file-stamp";
import { parseLenientJsonlLines } from "../../core/jsonl";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { WINDOWS } from "../../core/platform";
import { PluginId } from "../../core/plugin-id";
import type { Settings } from "../../core/settings";
import { settings } from "../../core/settings";
import type { SourceName } from "../../core/source-name";
import { SOURCE_NAMES } from "../../core/source-name";
import { PluginSource } from "../../records/plugin-source";
import type { SourceEvent } from "../../records/source";
import { archiveDb, readArchivedHolding } from "../../sources/archive/archived";
import type {
  AppStore,
  Descriptor,
  ExportConversation,
} from "../../sources/shared/contract";
import type { OwnMailAccount } from "../../sources/shared/normalize";
import {
  idPartsOf,
  mergeOwnMailAccounts,
} from "../../sources/shared/normalize";
import { deletionsNow } from "../corrections/corrections";
import { deletedEventsOf } from "../corrections/deletions";
import { PLUGIN_SOURCES } from "../store/memory-paths";
import { registerFileByteReaders } from "./file-byte-readers";
import { readFiles, showFiles } from "./read-files";
import {
  REGISTERED_SOURCES as REGISTERED,
  registryProblemsOf,
} from "./source-registry";

const problems = registryProblemsOf(REGISTERED, SOURCE_NAMES);
if (problems.length > 0) {
  throw new Error(`SOURCES registry: ${problems.join("; ")}`);
}

/** Whether its app is on this system: a Mac-only one only on the Mac, except satellite Photos which runs on any host. */
export const appHere = (s: Descriptor) =>
  !(s.macOnly && WINDOWS) ||
  (s.photos !== undefined && settings().photos?.source === "satellite");

/** One registered source, an archived one's holding and missing told by its archive. */
export const withArchive = (s: Descriptor): Descriptor => {
  if (!(s.store || !(s.macOnly && WINDOWS))) {
    if (s.photos !== undefined) {
      const localMissing = s.missing;
      return {
        ...s,
        missing: () =>
          settings().photos?.source === "satellite"
            ? localMissing?.()
            : "macOS only",
      };
    }
    return { ...s, missing: () => "macOS only" };
  }
  // An archived source is there once the archive has copied its store.
  const { store } = s;
  return store
    ? {
        ...s,
        holding: () => readArchivedHolding(s.name, store.copies),
        missing:
          s.missing ??
          (() => unreadable(archiveDb(s.name), `${s.label} not archived yet`)),
      }
    : s;
};
/** The registry (`source-registry.ts`) as every reader takes it. */
export const SOURCES = REGISTERED.map(withArchive);

/** The sources he turned on (the `sources` setting), in cut order: no other is read, searched or shown. */
export function enabledSources(all?: undefined, on?: string[]): Descriptor[];
export function enabledSources<T extends Descriptor>(
  all: T[],
  on?: string[]
): T[];
export function enabledSources(
  all: Descriptor[] = SOURCES,
  on = settings().sources
): Descriptor[] {
  return all.filter((s) => on.includes(s.name));
}

export type Archived = Descriptor & { store: AppStore };
const isArchived = (s: Descriptor): s is Archived => Boolean(s.store);
/**
 * The sources whose app store an archive holds, on any system: an export carries them all, and an archive moved from
 * the Mac keeps its deleted messages.
 */
export const ARCHIVED = SOURCES.filter(isArchived);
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
  all.filter((s) => (s.missing?.() ?? "") === "");

/** A source's earliest stored instant: null when it is missing, has nothing, or its read fails. */
export function earliestOf(source: Descriptor): string | null {
  if ((source.missing?.() ?? "") !== "") {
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
/** Looks up a registered source descriptor by name, or undefined when not registered. */
export const sourceByName = (name: string): Descriptor | undefined =>
  BY_NAME.get(name);
/** Registers a plugin source descriptor at runtime; built-ins and duplicates cannot be overwritten. */
export function registerSource(descriptor: Descriptor): () => void {
  const id = PluginId.parse(descriptor.name);
  if (BY_NAME.has(id)) {
    throw new Error(`source already registered: ${id}`);
  }
  const wrapped = withArchive(descriptor);
  SOURCES.push(wrapped);
  BY_NAME.set(id, wrapped);
  if (isArchived(wrapped)) {
    ARCHIVED.push(wrapped);
  }
  return () => {
    if (BY_NAME.get(id) !== wrapped) return;
    BY_NAME.delete(id);
    SOURCES.splice(SOURCES.indexOf(wrapped), 1);
    if (isArchived(wrapped)) ARCHIVED.splice(ARCHIVED.indexOf(wrapped), 1);
  };
}
const BUILTIN_SOURCE_NAMES: ReadonlySet<string> = new Set(SOURCE_NAMES);
/** Whether `name` is a built-in source rather than a plugin source. */
export const isBuiltinSource = (name: string) => BUILTIN_SOURCE_NAMES.has(name);

let pluginSourcesCache:
  | {
      map: Map<string, PluginSource>;
      path: string;
      stamp: FileStamp | undefined;
    }
  | undefined;

/** Last remembered kind and label per plugin source (`memory/plugin-sources.jsonl`), cached by file stamp; damaged or missing reads as empty. */
export function readPluginSources(
  path = PLUGIN_SOURCES
): ReadonlyMap<string, PluginSource> {
  const st = statSync(path, { throwIfNoEntry: false });
  if (!st) {
    pluginSourcesCache = { map: new Map(), path, stamp: undefined };
    return pluginSourcesCache.map;
  }
  if (
    pluginSourcesCache &&
    pluginSourcesCache.path === path &&
    pluginSourcesCache.stamp !== undefined &&
    isSameFile(pluginSourcesCache.stamp, st)
  ) {
    return pluginSourcesCache.map;
  }
  const map = new Map<string, PluginSource>();
  try {
    for (const row of parseLenientJsonlLines(linesOf(path), PluginSource)) {
      map.set(row.name, row);
    }
  } catch {
    // A damaged or unreadable plugin-sources.jsonl must never stop memory.
  }
  pluginSourcesCache = { map, path, stamp: seenOf(st) };
  return map;
}

const goneSourceOf = (name: SourceName): Descriptor => {
  const remembered = readPluginSources().get(name);
  return {
    kind: remembered?.kind ?? "chat",
    label: remembered?.label ?? name,
    name,
    onMap: false,
    silentAfter: 0,
  };
};

/** A stored source name's descriptor: registered, or a stored-only fallback when a plugin source is gone. */
export const sourceOf = (name: SourceName): Descriptor =>
  BY_NAME.get(name) ?? goneSourceOf(name);
export const kindOf = (name: SourceName) => sourceOf(name).kind;
/** Where he writes with people: a chat or mail. Only such a unit's reading is continued (`continuedFrom`). */
export const isWithPeople = (kind: Descriptor["kind"]) =>
  kind === "chat" || kind === "mail";
/** Whether a chat is 1:1: not a group by its id (its source's `group`), or, for a source that cannot tell, one other sender at most and no bridge record of a group. */
export const isDirect = (name: SourceName, chat: string, others: number) => {
  const { group, isPortalGroup } = sourceOf(name);
  return group ? !group(chat) : others <= 1 && isPortalGroup?.(chat) !== true;
};
/** The link that opens a chat in its network's app: the first of `handles` (the chat's own, then a sender's) its network opens (`chatLinkOf`; a WhatsApp `@lid` opens nothing); none when none does. */
export const chatOpenUrlOf = (
  name: SourceName,
  handles: readonly (string | undefined)[]
) => {
  const linkOf = BY_NAME.get(name)?.chatLinkOf;
  return linkOf
    ? handles
        .map((h) => (typeof h === "string" && h !== "" ? linkOf(h) : undefined))
        .find((url): url is string => Boolean(url))
    : undefined;
};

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

/** The other mail sources of `sources` (those he turned on), which may hold a copy of `source`'s mail (Gmail, for an account Mail leaves out). */
export const otherMailReadersOf = (
  source: Descriptor,
  sources: readonly Descriptor[]
) =>
  source.kind === "mail"
    ? sources
        .filter((s) => s.kind === "mail" && s.name !== source.name)
        .map((s) => sourceOf(s.name))
        .filter(hasReader)
    : [];

/** A stored-only source has no reader (`read`), only its previously built units. */
export const isStoredOnly = (s: Descriptor) =>
  s.kind !== "voice" && !hasReader(s);

/** Canonical chat-key normalizer built once per call from each source's `readChatKeyOf`, resilient to unreadable stores. */
export const chatKeyNormalizerOf = (
  liveSources: readonly Descriptor[]
): ((source: string, key: string) => string) => {
  const bySource = new Map<string, (key: string) => string>();
  for (const s of liveSources) {
    if (s.messaging !== undefined) {
      try {
        bySource.set(s.name, s.messaging.readChatKeyOf());
      } catch {
        // Store unavailable: leave keys as-is.
      }
    }
  }
  return (source: string, key: string): string =>
    bySource.get(source)?.(key) ?? key;
};

/** One source's window reader, plus an optional chat-scoped reader when `messaging.readEvents` is available. */
export type SourceReader = ((since: Date, before?: Date) => SourceEvent[]) & {
  readChat?: (chat: string, since: Date, before?: Date) => SourceEvent[];
};

const sourceReaderOf = (s: Readable, show: typeof withFiles): SourceReader => {
  const all: SourceReader = show(deletedReadOf(s.name, s.read));
  const byChat = s.messaging?.readEvents;
  if (byChat === undefined) {
    return all;
  }
  return Object.assign(all, {
    readChat: (chat: string, since: Date, before?: Date): SourceEvent[] =>
      show(deletedReadOf(s.name, (f, t) => byChat(chat, f, t)))(since, before),
  });
};

export function tablesOf(sources: Descriptor[]) {
  const messages = sources.filter(hasReader);
  const readers = (
    keep: (s: (typeof messages)[number]) => boolean,
    show = withFiles
  ): Record<string, SourceReader> =>
    Object.fromEntries(
      messages.filter(keep).map((s) => [s.name, sourceReaderOf(s, show)])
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

/** The parts of a read id (`idPartsOf`, `sources/shared/normalize.ts`), by its source's rule (`Descriptor.idParts`). */
export const idPartsOfSource = (source: string, id: string) =>
  idPartsOf(
    source,
    id,
    SOURCES.find((s) => s.name === source)?.idParts === "last-slash"
  );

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
  return undefined;
};

registerFileByteReaders(
  SOURCES.flatMap((s) => (s.readFileBytes ? [s.readFileBytes] : []))
);

/** Something people ask Life for that no account or app here can answer yet, and the page of his Life app that connects it. */
export interface NotConnected {
  connectAt: string;
  what: "calendar" | "mail" | "messages";
}

const settingsPage = (place: string) => `life://open?screen=settings/${place}`;

/**
 * What an agent would otherwise learn as "nothing found": a source that broke says so in Life's health, one he never
 * connected said nothing, so his agent told him to do it himself.
 */
export function notConnected(
  config: Pick<Settings, "appointmentsCalendar" | "sources"> = settings(),
  readyOf: (sources: Descriptor[]) => Descriptor[] = readySources
): NotConnected[] {
  const ready = readyOf(
    enabledSources(undefined, config.sources).filter(
      (s) => (s.messaging !== undefined || s.kind === "mail") && appHere(s)
    )
  );
  return [
    ...(ready.some((s) => s.messaging !== undefined)
      ? []
      : [
          {
            connectAt: settingsPage("phone/messaging-networks"),
            what: "messages" as const,
          },
        ]),
    ...(ready.some((s) => s.kind === "mail")
      ? []
      : [{ connectAt: settingsPage("computer/setup"), what: "mail" as const }]),
    ...(config.appointmentsCalendar === undefined
      ? [
          {
            connectAt: settingsPage("appointmentsCalendar"),
            what: "calendar" as const,
          },
        ]
      : []),
  ];
}
