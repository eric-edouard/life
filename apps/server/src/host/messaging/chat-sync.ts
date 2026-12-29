import type { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { clock, MIN, realTime } from "../../core/clock";
import { isSameStamp, readFileStamp } from "../../core/file-stamp";
import { fileAt, foldersOf, onFileChange } from "../../core/file-trigger";
import { checkHostTakeover } from "../../core/host-lease";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  CHAT_CHANGES,
  CHAT_CHANGES_WRITTEN,
  MESSAGE_TRANSLATIONS_WRITTEN,
} from "../../core/paths";
import type { SourceName } from "../../core/source-name";
import { openWritable } from "../../core/sqlite";
import { deletionsNow } from "../../memory/corrections/corrections";
import { messageRefOf } from "../../memory/corrections/deletions";
import { FRESHEN_MS } from "../../memory/owner-requests/owner-request-delivery";
import { chatRefOf } from "../../memory/refs/refs";
import type { IndexedSource } from "../../memory/search/search";
import { indexChatsOnce } from "../../memory/search/search";
import { FILES } from "../../memory/store/memory-paths";
import { filesReadSince } from "../../memory/units/gather";
import { readFiles } from "../../memory/units/read-files";
import { enabledSources, SOURCES } from "../../memory/units/sources";
import { notifyPluginEvent } from "../../plugins/loader";
import type { SourceEvent } from "../../records/source";
import {
  CHATS_CHANGED,
  COPY_NOW_DIR,
  MESSAGES_ARRIVED,
} from "../../sources/archive/archived";
import type { MatrixSyncAnswer as SyncAnswer } from "../../sources/matrix/matrix-service";
import {
  joinMatrixRoom,
  matrixService,
  readMatrixSync,
} from "../../sources/matrix/matrix-service";
import type { Descriptor } from "../../sources/shared/contract";
import type { ReadThrough } from "../../wire/chat-message";
import { healBridges } from "../bridges/bridges";
import {
  isPortalJoinGateOpen,
  PORTAL_JOINS,
  readPortalJoins,
  recordPortalJoinProof,
} from "../bridges/portal-joins";
import { supervisedJob } from "../health/job-status";
import { readNetworkIntegrationReads } from "../integrations/integrations";
import type { ChatChangedFact } from "./chat-changes";
import { CHANGES_FILE_ID, CHAT_CHANGES_SCHEMA } from "./chat-changes";
import { drainChanged } from "./chat-fold";
import { readChatLeases } from "./chat-leases";
import { CHAT_MARKS, CHAT_READ_THROUGH, chatOf } from "./chat-marks";
import {
  messageNotifyControllerOf,
  messageNotifyDepsNow,
} from "./message-notify";
import { readLandedChats } from "./message-translations";
import type { NetworkReach } from "./network-reach";
import { networkReachesOf, recordNetworkReaches } from "./network-reach";

// `chat-sync` (`bun life chat-sync`, supervised on both systems, on Windows once a messaging server is there): the one writer of `chat-changes.sqlite`, the
// `chat.changed` facts his app's held poll reads. Its producers, each on its own trigger so none waits on another:
// - Matrix `/sync` as him: typing and receipts of the bridged rooms he joined, and a copy ask for a room whose timeline
//   moved (the archive alone copies: this never calls a store's `copy()`). Rooms become chats through each source's
//   `chatOfRoom`. Resumes from the stored `next_batch`. After each answer joins his invited portals, read at the
//   homeserver, only behind the portal joins gate.
// - Each source's `changed`, on the archive's stamps; an in-place store's (`inPlaceFiles`) read by stat, its `changed`
//   and `inPlace` fingerprints diffed against the stored ones.
// - What Life read off files (`memory/files.jsonl`): a voice note heard, so its chat's open page shows its words.
// - The messages translated for him (`message-translations.ts`): the chats whose translations landed.
// - Network reach on a 30 s timer; the search index's build on its own, sliced, never awaited by the `/sync` loop.
// After each commit it rewrites `CHAT_CHANGES_WRITTEN`, the stamp the held poll waits on.

/** Everything `chat-sync` reads, calls and writes, injectable for tests. */
export interface ChatSyncDeps {
  /** The chats holding any of the files `refs` name, among the messages whose files Life reads on its own. */
  chatsOfFiles: (
    refs: ReadonlySet<string>
  ) => { chat: string; source: SourceName }[];
  copyNowDir: string;
  /** Milliseconds on a clock no correction moves, for spacing the joins. */
  elapsed: () => number;
  /** Whether someone types in iMessage chat `chat` (`readImessageTyping`): undefined when it can't be read. */
  imessageTyping: (chat: string) => Promise<boolean | undefined>;
  /** What Life read off files, by ref (`readFiles`). */
  files: () => ReadonlyMap<string, { madeBy?: unknown }>;
  /** The search index's one slice (`indexChatsOnce`). */
  index: () => { isDone: boolean };
  /** The rooms he is invited to now, read at the homeserver, never from a `/sync` answer (`readInvitedRooms`). */
  invited: () => string[];
  /** Joins a room as him (`joinRoom`). */
  join: (room: string) => Promise<unknown>;
  /** The chats his phone has open: chat ref → when its `watch` lease lapses (`readChatLeases`). */
  leases: () => Record<string, number>;
  /** Deterministic incoming message notification controller (push + Mac Catalyst notify facts + dismissal). */
  messageNotify?: ReturnType<typeof messageNotifyControllerOf>;
  /** The names `users` show in `room`. */
  namesOf: (room: string, users: string[]) => string[];
  now: () => number;
  /** Runs after an automatic one-room join proof records pass or fail (`healBridges`). */
  onProofChanged?: () => Promise<unknown> | void;
  owner: string;
  path: string;
  portalJoins: string;
  reaches: () => Promise<Map<string, NetworkReach>>;
  sources: () => (IndexedSource & { name: SourceName })[];
  stamp: string;
  /** One `/sync` from `since`; none while he has no homeserver account. */
  sync: (since: string | undefined) => Promise<SyncAnswer | undefined>;
  /** The chats whose messages' translations moved past `after`, and where that news ends (`readLandedChats`). */
  translations: (after: number) => { chats: string[]; to: number };
}

const {
  HOMESERVER_URL,
  memberNamesOf,
  OWNER,
  readInvitedRooms,
  readOwnerAccount,
} = matrixService;
const typingSource = () =>
  SOURCES.find((d) => Boolean(d.messaging?.readTyping));

export const account = () => {
  const { token } = readOwnerAccount();
  return token !== undefined && token !== ""
    ? { homeserver: HOMESERVER_URL, token }
    : undefined;
};

/** The messaging sources he turned on. */
const messagingSources = () =>
  enabledSources().flatMap((d) =>
    d.messaging ? [{ messaging: d.messaging, name: d.name }] : []
  );

/**
 * A file's ref names no chat on most networks, so its source's recent messages are read for it: a few files a day.
 * An older file is read only by hand; its page has its words when next opened.
 */
export const chatsOfFilesIn = (
  sources: readonly Pick<Descriptor, "messaging" | "name">[],
  refs: ReadonlySet<string>,
  readOf: (s: { name: SourceName }) => Pick<SourceEvent, "chat" | "files">[]
): { chat: string; source: SourceName }[] =>
  sources.flatMap((s) => {
    if (!(s.messaging && [...refs].some((r) => r.startsWith(`${s.name}:`)))) {
      return [];
    }
    const keyOf = s.messaging.readChatKeyOf();
    const chats = readOf(s)
      .filter((e) => (e.files ?? []).some((f) => refs.has(f.ref)))
      .map((e) => keyOf(e.chat));
    return [...new Set(chats)].map((chat) => ({ chat, source: s.name }));
  });

export const chatSyncDepsNow = (): ChatSyncDeps => ({
  chatsOfFiles: (refs) =>
    chatsOfFilesIn(enabledSources(), refs, ({ name }) => {
      const d = SOURCES.find((x) => x.name === name);
      return d && "read" in d ? (d.read?.(filesReadSince()) ?? []) : [];
    }),
  copyNowDir: COPY_NOW_DIR,
  elapsed: () => performance.now(),
  files: readFiles,
  imessageTyping: (chat) =>
    typingSource()?.messaging?.readTyping?.(chat) ?? Promise.resolve(false),
  index: () => indexChatsOnce(messagingSources(), deletionsNow()),
  invited: (): string[] => readInvitedRooms(OWNER),
  join: (room) => {
    const at = account();
    return at
      ? joinMatrixRoom(room, at)
      : Promise.reject(new Error("no homeserver account"));
  },
  leases: readChatLeases,
  messageNotify: messageNotifyControllerOf(
    messageNotifyDepsNow(messagingSources)
  ),
  namesOf: (room, users) => memberNamesOf(room, users),
  now: (): number => clock().getTime(),
  onProofChanged: () => healBridges(),
  owner: OWNER,
  path: CHAT_CHANGES,
  portalJoins: PORTAL_JOINS,
  reaches: async () =>
    networkReachesOf(await readNetworkIntegrationReads(clock())),
  sources: messagingSources,
  stamp: CHAT_CHANGES_WRITTEN,
  sync: (since) => {
    const at = account();
    return at ? readMatrixSync(since, at) : Promise.resolve(undefined);
  },
  translations: (after) => readLandedChats(after),
});

/** The `cursors` row of the `/sync` position. */
const MATRIX_SYNC = "matrix-sync";
/** How long a typing fact holds without being renewed. */
export const TYPING_MS = 15_000;
/** `changes` keeps the last 24 h or this many rows, whichever is fewer. */
const CHANGES_KEPT = 20_000;
const CHANGES_KEPT_MS = 24 * 60 * MIN;

/** `chat-changes.sqlite` opened to write (WAL), its tables made and its own id set once. */
export function openChatChanges(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const db = openWritable(path);
  db.run(CHAT_CHANGES_SCHEMA);
  // Idempotent upgrade for existing chat-changes.sqlite files created before `notify` was added.
  const cols = db
    .query<{ name: string }, []>("pragma table_info(changes)")
    .all();
  if (!cols.some((c) => c.name === "notify")) {
    db.run("alter table changes add column notify text");
  }
  db.query("insert or ignore into cursors values (?, ?)").run(
    CHANGES_FILE_ID,
    crypto.randomUUID()
  );
  return db;
}

const cursorOf = (db: Database, key: string): string | undefined =>
  db
    .query<{ cursor: string }, [string]>(
      "select cursor from cursors where source = ?"
    )
    .get(key)?.cursor;
const setCursor = (db: Database, key: string, cursor: string) =>
  db.query("insert or replace into cursors values (?, ?)").run(key, cursor);

/**
 * Commits `facts` and `alsoWrite` in one transaction, drops the rows past what `changes` keeps, then rewrites the
 * stamp (only when a fact was added) so the held poll hears it.
 */
export function recordChatChanges(
  db: Database,
  deps: Pick<ChatSyncDeps, "now" | "stamp">,
  facts: Omit<ChatChangedFact, "at">[],
  alsoWrite: () => void = (): undefined => undefined
): void {
  const at = new Date(deps.now()).toISOString();
  const add = db.prepare(
    "insert into changes (at, chat, source, changes, typing, newest, readThrough, notify) values (?, ?, ?, ?, ?, ?, ?, ?)"
  );
  db.transaction((): void => {
    alsoWrite();
    for (const f of facts) {
      add.run(
        at,
        f.chat,
        f.source,
        JSON.stringify(f.changes),
        f.typing ? JSON.stringify(f.typing) : null,
        f.newest ? JSON.stringify(f.newest) : null,
        f.readThrough ? JSON.stringify(f.readThrough) : null,
        f.notify ?? null
      );
    }
    db.query(
      "delete from changes where seq <= (select max(seq) from changes) - ? or at < ?"
    ).run(CHANGES_KEPT, new Date(deps.now() - CHANGES_KEPT_MS).toISOString());
  })();
  if (facts.length > 0) {
    writeFileSync(deps.stamp, at);
  }
}

/** Asks the archive to copy `source`'s store now (a copy ask): its stamp rewritten, content-free. */
function askCopy(dir: string, source: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${source}.stamp`), "");
}

/**
 * A bubble's freshen (`Freshen`, the bubble loop's): asks the archive to copy `channel`'s store now (a copy ask) and
 * resolves once it wrote messages (`MESSAGES_ARRIVED` moved) or `FRESHEN_MS` passed; at once for a source read live
 * (one with no archived `store`, iMessage's chat.db).
 */
export async function freshenChannel(
  channel: string,
  sources: readonly Descriptor[] = enabledSources(),
  dir = COPY_NOW_DIR,
  arrived = MESSAGES_ARRIVED
): Promise<void> {
  if (!sources.find((s) => s.name === channel)?.store) {
    return;
  }
  const before = readFileStamp(arrived);
  askCopy(dir, channel);
  const end = realTime() + FRESHEN_MS;
  while (realTime() < end && isSameStamp(before, readFileStamp(arrived))) {
    await Bun.sleep(FRESHEN_POLL_MS);
  }
}
/** How often a freshen looks at `MESSAGES_ARRIVED`. */
const FRESHEN_POLL_MS = 50;

/** The source and chat key a homeserver room is, asked of every source's `chatOfRoom`; none for a room none claims. */
export function chatOfRoom(
  sources: readonly IndexedSource[],
  room: string
): { chat: string; source: IndexedSource } | undefined {
  for (const s of sources) {
    const chat = s.messaging.chatOfRoom?.(room);
    if (chat !== undefined && chat !== "") {
      return { chat, source: s };
    }
  }

  return undefined;
}

/** A chat's read points as `chat.changed` carries them: message refs, as `read_messaging_chat_page` gives them. */
const readThroughFactOf = (source: string, t: ReadThrough | undefined) => ({
  delivered:
    t?.delivered !== undefined && t.delivered !== null && t.delivered !== ""
      ? messageRefOf(source, t.delivered)
      : null,
  theirs:
    t?.theirs !== undefined && t.theirs !== null && t.theirs !== ""
      ? messageRefOf(source, t.theirs)
      : null,
});

/** One event of a claimed room as a fact: who types (never him), or on a receipt or a send status its read points now; none for another. */
function factOf(
  deps: Pick<ChatSyncDeps, "namesOf" | "owner">,
  room: string,
  claim: { chat: string; source: IndexedSource },
  e: { content?: unknown; type?: string }
): Omit<ChatChangedFact, "at"> | undefined {
  const source = claim.source.name;
  const chat = chatRefOf(source, claim.chat);
  if (e.type === "m.typing") {
    const users = (
      (e.content as { user_ids?: string[] } | undefined)?.user_ids ?? []
    ).filter((u) => u !== deps.owner);
    const typing = users.length > 0 ? deps.namesOf(room, users) : [];
    return { changes: ["typing"], chat, source, typing };
  }
  if (e.type === "m.receipt" || e.type === matrixService.SEND_STATUS) {
    const through = claim.source.messaging
      .readThrough([claim.chat])
      .get(claim.chat);
    return {
      changes: ["receipt"],
      chat,
      readThrough: readThroughFactOf(source, through),
      source,
    };
  }

  return undefined;
}

/**
 * One `/sync` answer applied: typing and receipts of the rooms a source claims as facts, the typing rows renewed, a copy
 * ask per source whose room's timeline moved, and `next_batch` stored, all in one commit.
 */
export function applySyncAnswer(
  db: Database,
  deps: ChatSyncDeps,
  answer: SyncAnswer
): void {
  const sources = deps.sources();
  const asks = new Set<string>();
  const facts = Object.entries(answer.rooms?.join ?? {}).flatMap(
    ([room, r]) => {
      const claim = chatOfRoom(sources, room);
      if (!claim) {
        return [];
      }
      if ((r.timeline?.events?.length ?? 0) > 0) {
        asks.add(claim.source.name);
      }
      return [
        ...(r.ephemeral?.events ?? []),
        ...(r.timeline?.events ?? []),
      ].flatMap((e) => factOf(deps, room, claim, e) ?? []);
    }
  );
  recordChatChanges(db, deps, facts, (): void => {
    writeTypingRows(db, deps, facts);
    setCursor(db, MATRIX_SYNC, answer.next_batch);
  });
  if (facts.some((f) => f.changes.includes("receipt"))) {
    void deps.messageNotify?.checkDismissals().catch((error: unknown) => {
      log("run.error", { ...errorOf(error), step: "chat-sync.notify-dismiss" });
    });
  }
  for (const s of asks) {
    askCopy(deps.copyNowDir, s);
  }
}

/** The `typing` rows of `facts`: renewed for `TYPING_MS` while someone types, dropped when no one does. */
function writeTypingRows(
  db: Database,
  deps: Pick<ChatSyncDeps, "now">,
  facts: readonly Omit<ChatChangedFact, "at">[]
): void {
  const until = new Date(deps.now() + TYPING_MS).toISOString();
  for (const { chat, typing } of facts) {
    if (typing !== undefined && typing.length > 0) {
      db.query("insert or replace into typing values (?, ?, ?)").run(
        chat,
        JSON.stringify(typing),
        until
      );
    } else if (typing) {
      db.query("delete from typing where chat = ?").run(chat);
    }
  }
}

/** Direct typing is read only for the chats his phone has open; another source's comes from `/sync`. */
const TYPING_SOURCE_NAME = typingSource()?.name;
const IMESSAGE_CHAT =
  TYPING_SOURCE_NAME !== undefined && TYPING_SOURCE_NAME !== ""
    ? chatRefOf(TYPING_SOURCE_NAME, "")
    : "";

/**
 * One read of iMessage typing (§4.7 step 6): each iMessage chat whose `watch` lease is live read once
 * (`imessageTyping`, which reads nothing unless the live test proved `typing` and Messages is not in front), and a
 * `typing` fact where it moved from `last`; a chat whose lease lapsed is read no more, its typing cleared.
 * ponytail: Messages shows no name, so a fact names the chat's key; the phone shows the chat's own name.
 */
export async function imessageTypingPass(
  db: Database,
  deps: Pick<ChatSyncDeps, "imessageTyping" | "leases" | "now" | "stamp">,
  last: Map<string, boolean>
): Promise<void> {
  if (TYPING_SOURCE_NAME === undefined || TYPING_SOURCE_NAME === "") {
    return;
  }
  const now = deps.now();
  const open = Object.entries(deps.leases()).flatMap(([ref, until]) =>
    until > now && ref.startsWith(IMESSAGE_CHAT) ? [ref] : []
  );
  const facts: Omit<ChatChangedFact, "at">[] = [];
  const fact = (
    ref: string,
    isTyping: boolean
  ): Omit<ChatChangedFact, "at"> => ({
    changes: ["typing"],
    chat: ref,
    source: TYPING_SOURCE_NAME,
    typing: isTyping ? [chatOf(ref).chat] : [],
  });
  for (const [ref, was] of last) {
    if (open.includes(ref)) {
      continue;
    }
    last.delete(ref);
    if (was) {
      facts.push(fact(ref, false));
    }
  }
  // Typing still on renews its row (`expireTyping` would drop it after `TYPING_MS`) with no fact: nothing moved.
  const still: Omit<ChatChangedFact, "at">[] = [];
  for (const ref of open) {
    const is = await deps.imessageTyping(chatOf(ref).chat);
    if (is === undefined) {
      // Unread: its row may lapse meanwhile, so the next read that sees typing is a move again.
      last.delete(ref);
      continue;
    }
    if (is !== (last.get(ref) ?? false)) {
      facts.push(fact(ref, is));
    } else if (is) {
      still.push(fact(ref, is));
    }
    last.set(ref, is);
  }
  recordChatChanges(db, deps, facts, (): void =>
    writeTypingRows(db, deps, [...facts, ...still])
  );
}

/** Typing no one renewed within `TYPING_MS`: its row dropped, and one `typing: []` fact per chat. */
export function expireTyping(db: Database, deps: ChatSyncDeps): void {
  const now = new Date(deps.now()).toISOString();
  const gone = db
    .query<{ chat: string }, [string]>(
      "select chat from typing where until <= ?"
    )
    .all(now);
  if (gone.length === 0) {
    return;
  }
  recordChatChanges(
    db,
    deps,
    gone.map((g) => ({
      changes: ["typing"],
      chat: g.chat,
      source: chatOf(g.chat).source,
      typing: [],
    })),
    (): void => {
      for (const g of gone) {
        db.query("delete from typing where chat = ?").run(g.chat);
      }
    }
  );
}

/**
 * Joins the next of his invited portals (an invite some source's `chatOfRoom` claims; a bot's DM, a space or any other
 * invite is never joined) once the portal joins gate is open, tried once while still invited (`tried`); none, ever,
 * while it is closed. One a call: a first pass can hold hundreds, and the homeserver refuses joins sent together. The
 * invites are read at the homeserver, so those from before the gate opened are joined too. A failed join is skipped for that room alone and not retried while it is still an invite (a stale invite to a torn-down portal
 * keeps failing); the gate and double puppeting stay as they are for every other room. A restart forgets `tried`, so
 * such a room is tried once more per run.
 */
const pruneTriedInvites = (tried: Set<string>, invited: Set<string>): void => {
  for (const room of tried.difference(invited)) {
    tried.delete(room);
  }
};

const proofInFlightFor = new WeakSet<Set<string>>();

export function joinInvitedPortals(
  deps: Pick<
    ChatSyncDeps,
    "invited" | "join" | "now" | "onProofChanged" | "portalJoins" | "sources"
  >,
  tried: Set<string>
): void {
  if (checkHostTakeover().stopped) {
    return;
  }
  const gate = readPortalJoins(deps.portalJoins);
  if (gate.failedWhy !== null) {
    return;
  }
  const sources = deps.sources();
  const invited = new Set(deps.invited());
  pruneTriedInvites(tried, invited);
  const room = [...invited].find(
    (r) => !tried.has(r) && chatOfRoom(sources, r) !== undefined
  );
  if (room === undefined) {
    return;
  }
  if (!isPortalJoinGateOpen(gate)) {
    if (proofInFlightFor.has(tried)) {
      return;
    }
    tried.add(room);
    proofInFlightFor.add(tried);
    void (async () => {
      let changed = false;
      try {
        await deps.join(room);
        // Re-read immediately before recording pass so a concurrent manual --fail or --pass is never overwritten.
        const current = readPortalJoins(deps.portalJoins);
        if (current.failedWhy === null && current.passedAt === null) {
          recordPortalJoinProof({ kind: "proof-room", room }, deps.portalJoins);
          recordPortalJoinProof(
            { at: new Date(deps.now()).toISOString(), kind: "pass" },
            deps.portalJoins
          );
          changed = true;
        }
      } catch (error: unknown) {
        const why = error instanceof Error ? error.message : String(error);
        recordPortalJoinProof(
          { kind: "fail", why: why || "join failed" },
          deps.portalJoins
        );
        changed = true;
        log("run.error", {
          ...errorOf(error),
          room,
          step: "chat-sync.join-proof",
        });
      } finally {
        proofInFlightFor.delete(tried);
      }
      if (changed && deps.onProofChanged) {
        try {
          await deps.onProofChanged();
        } catch (error: unknown) {
          log("run.error", {
            ...errorOf(error),
            room,
            step: "chat-sync.join-proof-heal",
          });
        }
      }
    })();
    return;
  }
  tried.add(room);
  deps.join(room).catch((error: unknown) => {
    log("run.error", { ...errorOf(error), room, step: "chat-sync.join" });
  });
}

/**
 * Each source's rows past its cursor as one `message` fact per chat moved, with its newest message; returns those chats'
 * refs. A source with no cursor yet only records where it ends: history is no news.
 */
export function changedPass(
  db: Database,
  deps: ChatSyncDeps,
  sources: readonly IndexedSource[]
): string[] {
  const moved: string[] = [];
  for (const s of sources) {
    const stored = cursorOf(db, s.name);
    const { chats, to } =
      stored !== undefined && stored !== ""
        ? drainChanged(s.messaging, JSON.parse(stored))
        : { chats: new Set<string>(), to: s.messaging.end() };
    const facts = [...chats].map((chat) => {
      const [newest] = s.messaging.page(chat, {}, 1);
      return {
        changes: ["message" as const],
        chat: chatRefOf(s.name, chat),
        source: s.name,
        ...(newest
          ? {
              newest: {
                at: newest.at,
                id: messageRefOf(s.name, newest.id),
              },
            }
          : {}),
      };
    });
    recordChatChanges(db, deps, facts, () =>
      setCursor(db, s.name, JSON.stringify(to))
    );
    for (const fact of facts) {
      void notifyPluginEvent({
        at: fact.newest?.at ?? clock().toISOString(),
        entityId: fact.newest?.id ?? fact.chat,
        meta: { chat: fact.chat, source: fact.source },
        type: "message.received",
      });
    }
    moved.push(...facts.map((f) => f.chat));
  }
  return moved;
}

/**
 * An in-place store moved (receipts, unread, edits, unsends rewrite its rows): its new rows (`changed`), then each
 * chat's fingerprint against the stored one. Its read points moved: `receipt`; else its text did: `edit` (an edit or an
 * unsend, both re-read). A chat with no stored fingerprint only records. Returns the chats that got messages.
 */
export function inPlacePass(
  db: Database,
  deps: ChatSyncDeps,
  s: IndexedSource
): { arrived: string[]; edited: string[]; receipts: string[] } {
  const arrived = changedPass(db, deps, [s]);
  const prints = s.messaging.inPlace?.() ?? new Map<string, string>();
  const stored = new Map(
    db
      .query<{ chat: string; fingerprint: string }, [string]>(
        "select chat, fingerprint from in_place where source = ?"
      )
      .all(s.name)
      .map((r) => [
        r.chat,
        JSON.parse(r.fingerprint) as { print: string; through: string },
      ])
  );
  const moved = [...prints].filter(([c, p]) => stored.get(c)?.print !== p);
  if (moved.length === 0) {
    return { arrived, edited: [], receipts: [] };
  }
  const throughs = s.messaging.readThrough(moved.map(([c]) => c));
  const facts: Omit<ChatChangedFact, "at">[] = [];
  const edited: string[] = [];
  const receipts: string[] = [];
  const rows = moved.map(([chat, print]) => {
    const t = readThroughFactOf(s.name, throughs.get(chat));
    const was = stored.get(chat);
    const through = JSON.stringify([t, throughs.get(chat)?.unread ?? null]);
    if (was) {
      const isReceipt = was.through !== through;
      const ref = chatRefOf(s.name, chat);
      if (isReceipt) {
        receipts.push(ref);
      } else {
        edited.push(ref);
      }
      facts.push({
        changes: [isReceipt ? "receipt" : "edit"],
        chat: ref,
        source: s.name,
        ...(isReceipt ? { readThrough: t } : {}),
      });
    }
    return { chat, value: JSON.stringify({ print, through }) };
  });
  recordChatChanges(db, deps, facts, (): void => {
    for (const r of rows) {
      db.query("insert or replace into in_place values (?, ?, ?)").run(
        s.name,
        r.chat,
        r.value
      );
    }
  });
  return { arrived, edited, receipts };
}

/** The files Life read by code, voice notes' words among them, by ref (a photo's description shows on no chat page). */
const refsHeard = (files: ReturnType<ChatSyncDeps["files"]>): Set<string> =>
  new Set(
    [...files].flatMap(([ref, e]) => (e.madeBy !== undefined ? [] : [ref]))
  );

/**
 * The chats holding a file read since `seen` (a voice note heard) moved: a `message` fact each, so their open pages show
 * the words; never a `reread`, which empties the phone's files. Returns the files read so far.
 */
export function filesPass(
  db: Database,
  deps: Pick<ChatSyncDeps, "chatsOfFiles" | "files" | "now" | "stamp">,
  seen: ReadonlySet<string>
): Set<string> {
  const heard = refsHeard(deps.files());
  const landed = heard.difference(seen);
  if (landed.size > 0) {
    recordChatChanges(
      db,
      deps,
      deps.chatsOfFiles(landed).map(({ chat, source }) => ({
        changes: ["message"],
        chat: chatRefOf(source, chat),
        source,
      }))
    );
  }
  return heard;
}

/** The `cursors` row of the translations told. */
const TRANSLATIONS = "message-translations";
/**
 * The chats whose messages' translations landed (or won't come for now): an `edit` fact each, as a message a page holds
 * already now draws otherwise; never `message`, which is news and re-reads only what is new.
 */
export function translationsPass(
  db: Database,
  deps: Pick<ChatSyncDeps, "now" | "stamp" | "translations">
): void {
  const after = Number(cursorOf(db, TRANSLATIONS) ?? 0);
  const { chats, to } = deps.translations(after);
  if (to === after) {
    return;
  }
  recordChatChanges(
    db,
    deps,
    chats.map((chat) => ({
      changes: ["edit"],
      chat,
      source: chatOf(chat).source,
    })),
    () => {
      setCursor(db, TRANSLATIONS, String(to));
    }
  );
}

/** Each messaging source's network reach now; a source whose reach moved gets one `networkReach` fact. */
export async function reachPass(
  db: Database,
  deps: Pick<ChatSyncDeps, "now" | "reaches" | "stamp">
): Promise<void> {
  const reaches = await deps.reaches();
  const moved = db.transaction(() => {
    const changed = recordNetworkReaches(db, reaches);
    // Reach rows survive restarts and disabled sources. Date each confirmed issue,
    // including an unchanged one, without emitting another chat change.
    for (const [source, reach] of reaches) {
      if (reach.state === "signed_out" || reach.state === "down") {
        setCursor(db, `reach:${source}`, String(deps.now()));
      }
    }
    return changed;
  })();
  recordChatChanges(
    db,
    deps,
    moved.map((source) => ({ changes: ["networkReach"], chat: null, source }))
  );
}

/** How often typing is checked for its lapse, and network reach read. */
const TYPING_EVERY_MS = 1000;
/** How often an open iMessage chat's typing is read: each read drives Messages (`activity-status`). */
export const IMESSAGE_TYPING_EVERY_MS = 5000;
const REACH_EVERY_MS = 30_000;
/** How long the `/sync` loop waits after a failed call, or while he has no homeserver account. */
const SYNC_RETRY_MS = 30_000;
/** How often one portal is joined at most: Synapse takes one join per 10 s of a user (`rc_joins.local`). */
const JOIN_EVERY_MS = 12_000;
/** How often an in-place store's files are stat'ed, and the fallback beside it. */
const IN_PLACE_STAT_MS = 500;
const IN_PLACE_FALLBACK_MS = 5000;

/**
 * Starts every producer; returns its stop. The `/sync` loop, the archive's stamps, each in-place store's stat trigger,
 * the typing lapse, network reach and the search index each run on their own, none awaited by another.
 */
export function startChatSync(deps: ChatSyncDeps = chatSyncDepsNow()) {
  const db = openChatChanges(deps.path);
  let isStopped = false;
  // The search index: sliced, yielding between slices so a `/sync` answer is never held behind a build.
  let isIndexing = false;
  let isIndexAgain = false;
  const indexSoon = (): void => {
    if (isIndexing) {
      isIndexAgain = true;
      return;
    }
    isIndexing = true;
    isIndexAgain = false;
    const slice = async (): Promise<void> => {
      if (isStopped) {
        isIndexing = false;
        return;
      }
      const result = await indexJob.run();
      if (result?.ok === true && !result.value.isDone) {
        setTimeout(slice, 0);
        return;
      }
      isIndexing = false;
      if (isIndexAgain) {
        indexSoon();
      }
    };
    setTimeout(slice, 0);
  };
  const indexJob = supervisedJob({
    every: MIN,
    name: "chat-sync.index",
    persistRuns: false,
    run: () => deps.index(),
  });

  // The service lock owns this producer; each long poll publishes its own outcome.
  const tried = new Set<string>();
  let joinedAt = Number.NEGATIVE_INFINITY;
  const syncJob = supervisedJob({
    every: SYNC_RETRY_MS,
    isQuietWhileFailing: true,
    name: "chat-sync.sync",
    run: async (): Promise<boolean> => {
      const answer = await deps.sync(cursorOf(db, MATRIX_SYNC));
      if (!isStopped && answer) {
        applySyncAnswer(db, deps, answer);
        if (deps.elapsed() - joinedAt >= JOIN_EVERY_MS) {
          joinInvitedPortals(deps, tried);
          joinedAt = deps.elapsed();
        }
      }
      return Boolean(answer);
    },
  });
  (async (): Promise<void> => {
    while (!isStopped) {
      const result = await syncJob.run();
      if (!(isStopped || (result?.ok === true && result.value))) {
        await Bun.sleep(SYNC_RETRY_MS);
      }
    }
  })();

  const notifyForChats = (
    refs: readonly string[],
    changeKind: "edit" | "message"
  ): void => {
    const controller = deps.messageNotify;
    if (!controller || refs.length === 0) {
      return;
    }
    void controller
      .onChatsMoved(refs)
      .then((approved) => {
        if (isStopped || approved.size === 0) {
          return;
        }
        const facts: Omit<ChatChangedFact, "at">[] = [...approved].map(
          ([chat, notify]) => ({
            changes: [changeKind],
            chat,
            notify,
            source: chatOf(chat).source,
          })
        );
        recordChatChanges(db, deps, facts);
      })
      .catch((error: unknown) => {
        log("run.error", { ...errorOf(error), step: "chat-sync.notify" });
      });
  };
  const dismissSoon = (): void => {
    const controller = deps.messageNotify;
    if (!controller) {
      return;
    }
    void controller.checkDismissals().catch((error: unknown) => {
      log("run.error", { ...errorOf(error), step: "chat-sync.notify-dismiss" });
    });
  };

  const changed = supervisedJob({
    every: MIN,
    name: "chat-sync.changed",
    persistRuns: false,
    run: (): void => {
      const moved = changedPass(db, deps, deps.sources());
      notifyForChats(moved, "message");
      indexSoon();
    },
  }).run;
  let heard = refsHeard(deps.files());
  const filesRead = supervisedJob({
    every: MIN,
    name: "chat-sync.files",
    persistRuns: false,
    run: (): void => {
      heard = filesPass(db, deps, heard);
    },
  }).run;
  const translated = supervisedJob({
    every: MIN,
    name: "chat-sync.translations",
    persistRuns: false,
    run: (): void => {
      translationsPass(db, deps);
    },
  }).run;
  const stops = [
    ...foldersOf([MESSAGES_ARRIVED, CHATS_CHANGED]).map((f) =>
      onFileChange({
        debounceMs: 50,
        fallbackMs: MIN,
        job: "chat-sync.changed",
        ...f,
        run: async (): Promise<void> => {
          await changed();
        },
      })
    ),
    onFileChange({
      debounceMs: 50,
      fallbackMs: MIN,
      job: "chat-sync.files",
      ...fileAt(FILES),
      run: async (): Promise<void> => {
        await filesRead();
      },
    }),
    onFileChange({
      debounceMs: 50,
      fallbackMs: MIN,
      job: "chat-sync.translations",
      ...fileAt(MESSAGE_TRANSLATIONS_WRITTEN),
      run: async (): Promise<void> => {
        await translated();
      },
    }),
    // Cross-device dismissal: reads in Life, "Mark as read" from a notification, and new mutes/archives.
    ...foldersOf([CHAT_READ_THROUGH, CHAT_MARKS]).map((f) =>
      onFileChange({
        debounceMs: 50,
        fallbackMs: MIN,
        job: "chat-sync.notify-dismiss",
        ...f,
        run: (): Promise<void> => {
          dismissSoon();
          return Promise.resolve();
        },
      })
    ),
    // ponytail: the in-place stores are those on at start; a source turned on later is read at the next restart.
    ...deps.sources().flatMap((s) =>
      s.messaging.inPlace
        ? (() => {
            const pass = supervisedJob({
              every: IN_PLACE_FALLBACK_MS,
              name: `chat-sync.in-place.${s.name}`,
              run: (): void => {
                const res = inPlacePass(db, deps, s);
                notifyForChats(res.arrived, "message");
                // In-place edits cover reactions on iMessage/WhatsApp.
                notifyForChats(res.edited, "edit");
                if (res.receipts.length > 0) {
                  dismissSoon();
                }
                indexSoon();
              },
            });
            return foldersOf(s.messaging.inPlaceFiles ?? []).map((f) =>
              onFileChange({
                debounceMs: 50,
                fallbackMs: IN_PLACE_FALLBACK_MS,
                job: "chat-sync.in-place",
                ...f,
                run: async (): Promise<void> => {
                  await pass.run();
                },
                statEveryMs: IN_PLACE_STAT_MS,
              })
            );
          })()
        : []
    ),
  ];
  const typingJob = supervisedJob({
    every: TYPING_EVERY_MS,
    name: "chat-sync.typing",
    run: (): void => expireTyping(db, deps),
  });
  const typing = setInterval(typingJob.run, TYPING_EVERY_MS);
  const imessageTyping = new Map<string, boolean>();
  const readTypingJob = supervisedJob({
    every: IMESSAGE_TYPING_EVERY_MS,
    name: "chat-sync.imessage-typing",
    run: (): Promise<void> => imessageTypingPass(db, deps, imessageTyping),
  });
  const readTyping = setInterval(readTypingJob.run, IMESSAGE_TYPING_EVERY_MS);
  const reach = supervisedJob({
    every: REACH_EVERY_MS,
    name: "chat-sync.reach",
    run: (): Promise<void> => reachPass(db, deps),
  }).run;
  const reaches = setInterval(reach, REACH_EVERY_MS);
  reach();
  indexSoon();
  // Seed on first run or run bounded 5-minute startup catch-up without blocking sync.
  void deps.messageNotify?.startupCatchUp().catch((error: unknown) => {
    log("run.error", { ...errorOf(error), step: "chat-sync.notify-startup" });
  });
  return (): void => {
    isStopped = true;
    deps.messageNotify?.stop();
    clearInterval(typing);
    clearInterval(readTyping);
    clearInterval(reaches);
    for (const s of stops) {
      s();
    }
  };
}
