import type { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { clock, MIN, realTime } from "../../core/clock";
import { isSameStamp, readFileStamp } from "../../core/file-stamp";
import { checkHostTakeover } from "../../core/host-lease";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { SourceName } from "../../core/source-name";
import { openWritable } from "../../core/sqlite";
import { messageRefOf } from "../../memory/corrections/deletions";
import { FRESHEN_MS } from "../../memory/owner-requests/owner-request-delivery";
import { chatRefOf } from "../../memory/refs/refs";
import type { IndexedSource } from "../../memory/search/search";
import { enabledSources, SOURCES } from "../../memory/units/sources";
import { notifyPluginEvent } from "../../plugins/loader";
import { COPY_NOW_DIR, MESSAGES_ARRIVED } from "../../sources/archive/archived";
import type { MatrixSyncAnswer as SyncAnswer } from "../../sources/matrix/matrix-service";
import { matrixService } from "../../sources/matrix/matrix-service";
import type { Descriptor } from "../../sources/shared/contract";
import type { ReadThrough } from "../../wire/chat-message";
import {
  isPortalJoinGateOpen,
  readPortalJoins,
  recordPortalJoinProof,
} from "../bridges/portal-joins";
import type { ChatChangedFact } from "./chat-changes";
import { CHANGES_FILE_ID, CHAT_CHANGES_SCHEMA } from "./chat-changes";
import { drainChanged } from "./chat-fold";
import { chatOf } from "./chat-marks";
import type { messageNotifyControllerOf } from "./message-notify";
import type { NetworkReach } from "./network-reach";
import { recordNetworkReaches } from "./network-reach";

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

/** The `cursors` row of the `/sync` position. */
export const MATRIX_SYNC_CURSOR = "matrix-sync";
/** How long a typing fact holds without being renewed. */
export const TYPING_MS = 15_000;
/** How often an open iMessage chat's typing is read: each read drives Messages (`activity-status`). */
export const IMESSAGE_TYPING_EVERY_MS = 5000;
/** `changes` keeps the last 24 h or this many rows, whichever is fewer. */
const CHANGES_KEPT = 20_000;
const CHANGES_KEPT_MS = 24 * 60 * MIN;
/** How often a freshen looks at `MESSAGES_ARRIVED`. */
const FRESHEN_POLL_MS = 50;
/** The `cursors` row of the translations told. */
const TRANSLATIONS = "message-translations";

const typingSource = () =>
  SOURCES.find((d) => Boolean(d.messaging?.readTyping));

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

export const syncCursorOf = (db: Database, key: string): string | undefined =>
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
    const rawUsers =
      typeof e.content === "object" &&
      e.content !== null &&
      "user_ids" in e.content &&
      Array.isArray(e.content.user_ids)
        ? e.content.user_ids.filter((u): u is string => typeof u === "string")
        : [];
    const users = rawUsers.filter((u) => u !== deps.owner);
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
    setCursor(db, MATRIX_SYNC_CURSOR, answer.next_batch);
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

const pruneTriedInvites = (tried: Set<string>, invited: Set<string>): void => {
  for (const room of tried.difference(invited)) {
    tried.delete(room);
  }
};

const proofInFlightFor = new WeakSet<Set<string>>();

/**
 * Joins the next of his invited portals (an invite some source's `chatOfRoom` claims; a bot's DM, a space or any other
 * invite is never joined) once the portal joins gate is open, tried once while still invited (`tried`); none, ever,
 * while it is closed.
 */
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
    const stored = syncCursorOf(db, s.name);
    const { chats, to } =
      stored !== undefined && stored !== ""
        ? drainChanged(
            s.messaging,
            z.record(z.string(), z.number()).parse(JSON.parse(stored))
          )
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
    recordChatChanges(db, deps, facts, () => {
      setCursor(db, s.name, JSON.stringify(to));
    });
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
        z
          .object({ print: z.string(), through: z.string() })
          .parse(JSON.parse(r.fingerprint)),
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
export const refsHeard = (
  files: ReturnType<ChatSyncDeps["files"]>
): Set<string> =>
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

/**
 * The chats whose messages' translations landed (or won't come for now): an `edit` fact each, as a message a page holds
 * already now draws otherwise; never `message`, which is news and re-reads only what is new.
 */
export function translationsPass(
  db: Database,
  deps: Pick<ChatSyncDeps, "now" | "stamp" | "translations">
): void {
  const after = Number(syncCursorOf(db, TRANSLATIONS) ?? 0);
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
