import type { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { clock, MIN, realTime } from "../core/clock";
import { foldersOf, onFileChange } from "../core/file-trigger";
import { isSameStamp, readFileStamp } from "../core/files";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { SourceName } from "../core/names";
import { CHAT_CHANGES, CHAT_CHANGES_WRITTEN } from "../core/paths";
import { openWritable } from "../core/sqlite";
import {
  type IndexedSource,
  indexChatsOnce,
} from "../memory/chat-search-index";
import { messageRefOf } from "../memory/deletions";
import { FRESHEN_MS } from "../memory/draft-send-parts";
import { deletionsNow } from "../memory/memory-files";
import { chatRefOf } from "../memory/refs";
import { enabledSources } from "../memory/sources";
import type { ReadThrough } from "../records/chat-message";
import {
  CHATS_CHANGED,
  COPY_NOW_DIR,
  MESSAGES_ARRIVED,
} from "../sources/archived";
import type { Descriptor } from "../sources/contract";
import {
  HOMESERVER_URL,
  joinRoom,
  memberNamesOf,
  OWNER,
  readInvitedRooms,
  readOwnerAccount,
  readSync,
  type SyncAnswer,
} from "../sources/matrix-homeserver";
import { imessageSource, readImessageTyping } from "../sources/messages-app";
import { healBridges } from "./bridges";
import {
  CHANGES_FILE_ID,
  CHAT_CHANGES_SCHEMA,
  type ChatChangedFact,
} from "./chat-changes";
import { drainChanged } from "./chat-fold";
import { readChatLeases } from "./chat-leases";
import { chatOf } from "./chat-marks";
import { readNetworkIntegrationReads } from "./integrations";
import {
  type NetworkReach,
  networkReachesOf,
  recordNetworkReaches,
} from "./network-reach";
import {
  isPortalJoinGateOpen,
  PORTAL_JOINS,
  type PortalJoinChange,
  readPortalJoins,
  recordPortalJoinProof,
} from "./portal-joins";
import {
  startQuickSuggestions,
  suggestionSyncDepsNow,
} from "./suggestion-sync";

// `chat-sync` (`bun life chat-sync`, supervised on the Mac only): the one writer of `chat-changes.sqlite`, the
// `chat.changed` facts his app's held poll reads. Its producers, each on its own trigger so none waits on another:
// - Matrix `/sync` as him: typing and receipts of the bridged rooms he joined, and a copy ask for a room whose timeline
//   moved (the archive alone copies: this never calls a store's `copy()`). Rooms become chats through each source's
//   `chatOfRoom`. Resumes from the stored `next_batch`. After each answer joins his invited portals, read at the
//   homeserver, only behind the portal joins gate.
// - Each source's `changed`, on the archive's stamps; an in-place store's (`inPlaceFiles`) read by stat, its `changed`
//   and `inPlace` fingerprints diffed against the stored ones.
// - Network reach on a 30 s timer; the search index's build on its own, sliced, never awaited by the `/sync` loop.
// After each commit it rewrites `CHAT_CHANGES_WRITTEN`, the stamp the held poll waits on.

/** Everything `chat-sync` reads, calls and writes, injectable for tests. */
export interface ChatSyncDeps {
  copyNowDir: string;
  /** Whether someone types in iMessage chat `chat` (`readImessageTyping`): undefined when it can't be read. */
  imessageTyping: (chat: string) => Promise<boolean | undefined>;
  /** The search index's one slice (`indexChatsOnce`). */
  index: () => { isDone: boolean };
  /** The rooms he is invited to now, read at the homeserver, never from a `/sync` answer (`readInvitedRooms`). */
  invited: () => string[];
  /** Joins a room as him (`joinRoom`). */
  join: (room: string) => Promise<unknown>;
  /** The chats his phone has open: chat ref → when its `watch` lease lapses (`readChatLeases`). */
  leases: () => Record<string, number>;
  /** The names `users` show in `room`. */
  namesOf: (room: string, users: string[]) => string[];
  now: () => number;
  owner: string;
  path: string;
  portalJoins: string;
  reaches: () => Promise<Map<string, NetworkReach>>;
  sources: () => IndexedSource[];
  stamp: string;
  /** Life's quick suggestions in this process (`startQuickSuggestions`): handed each chat that got messages. */
  suggestions: () => ReturnType<typeof startQuickSuggestions>;
  /** One `/sync` from `since`; none while he has no homeserver account. */
  sync: (since: string | undefined) => Promise<SyncAnswer | undefined>;
}

const account = () => {
  const { token } = readOwnerAccount();
  return token ? { homeserver: HOMESERVER_URL, token } : undefined;
};

/** The messaging sources he turned on. */
const messagingSources = (): IndexedSource[] =>
  enabledSources().flatMap((d) =>
    d.messaging ? [{ messaging: d.messaging, name: d.name }] : []
  );

export const chatSyncDepsNow = (): ChatSyncDeps => ({
  copyNowDir: COPY_NOW_DIR,
  imessageTyping: (chat) => readImessageTyping(chat),
  index: () => indexChatsOnce(messagingSources(), deletionsNow()),
  invited: () => readInvitedRooms(OWNER),
  join: (room) => {
    const at = account();
    return at
      ? joinRoom(room, at)
      : Promise.reject(new Error("no homeserver account"));
  },
  leases: readChatLeases,
  namesOf: (room, users) => memberNamesOf(room, users),
  now: () => clock().getTime(),
  owner: OWNER,
  path: CHAT_CHANGES,
  portalJoins: PORTAL_JOINS,
  reaches: async () =>
    networkReachesOf(await readNetworkIntegrationReads(clock())),
  sources: messagingSources,
  stamp: CHAT_CHANGES_WRITTEN,
  suggestions: () => startQuickSuggestions(suggestionSyncDepsNow()),
  sync: (since) => {
    const at = account();
    return at ? readSync(since, at) : Promise.resolve(undefined);
  },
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
  db.query("insert or ignore into cursors values (?, ?)").run(
    CHANGES_FILE_ID,
    crypto.randomUUID()
  );
  return db;
}

const cursorOf = (db: Database, key: string) =>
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
  alsoWrite: () => void = () => undefined
) {
  const at = new Date(deps.now()).toISOString();
  const add = db.prepare(
    "insert into changes (at, chat, source, changes, typing, newest, readThrough) values (?, ?, ?, ?, ?, ?, ?)"
  );
  db.transaction(() => {
    alsoWrite();
    for (const f of facts) {
      add.run(
        at,
        f.chat,
        f.source,
        JSON.stringify(f.changes),
        f.typing ? JSON.stringify(f.typing) : null,
        f.newest ? JSON.stringify(f.newest) : null,
        f.readThrough ? JSON.stringify(f.readThrough) : null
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
function askCopy(dir: string, source: string) {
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
) {
  if (!sources.find((s) => s.name === channel)?.store) {
    return;
  }
  const before = readFileStamp(arrived);
  askCopy(dir, channel);
  const end = realTime() + FRESHEN_MS;
  while (realTime() < end && isSameStamp(before, readFileStamp(arrived))) {
    // biome-ignore lint/performance/noAwaitInLoops: polling one stamp until it moves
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
    if (chat) {
      return { chat, source: s };
    }
  }
}

/** A chat's read points as `chat.changed` carries them: message refs, as `read_chat_page` gives them. */
const readThroughFactOf = (source: string, t: ReadThrough | undefined) => ({
  delivered: t?.delivered ? messageRefOf(source, t.delivered) : null,
  theirs: t?.theirs ? messageRefOf(source, t.theirs) : null,
});

/** One ephemeral event of a claimed room as a fact: who types (never him), or its read points now; none for another. */
function ephemeralFactOf(
  deps: Pick<ChatSyncDeps, "namesOf" | "owner">,
  room: string,
  claim: { chat: string; source: IndexedSource },
  e: { content?: unknown; type: string }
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
  if (e.type === "m.receipt") {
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
}

/**
 * One `/sync` answer applied: typing and receipts of the rooms a source claims as facts, the typing rows renewed, a copy
 * ask per source whose room's timeline moved, and `next_batch` stored, all in one commit.
 */
export function applySyncAnswer(
  db: Database,
  deps: ChatSyncDeps,
  answer: SyncAnswer
) {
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
      return (r.ephemeral?.events ?? []).flatMap(
        (e) => ephemeralFactOf(deps, room, claim, e) ?? []
      );
    }
  );
  recordChatChanges(db, deps, facts, () => {
    writeTypingRows(db, deps, facts);
    setCursor(db, MATRIX_SYNC, answer.next_batch);
  });
  for (const s of asks) {
    askCopy(deps.copyNowDir, s);
  }
}

/** The `typing` rows of `facts`: renewed for `TYPING_MS` while someone types, dropped when no one does. */
function writeTypingRows(
  db: Database,
  deps: Pick<ChatSyncDeps, "now">,
  facts: readonly Omit<ChatChangedFact, "at">[]
) {
  const until = new Date(deps.now() + TYPING_MS).toISOString();
  for (const { chat, typing } of facts) {
    if (typing?.length) {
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

/** iMessage typing is read only for the chats his phone has open; another source's comes from `/sync`. */
const IMESSAGE_CHAT = chatRefOf(imessageSource.name, "");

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
) {
  const now = deps.now();
  const open = Object.entries(deps.leases()).flatMap(([ref, until]) =>
    until > now && ref.startsWith(IMESSAGE_CHAT) ? [ref] : []
  );
  const facts: Omit<ChatChangedFact, "at">[] = [];
  const fact = (ref: string, isTyping: boolean) => ({
    changes: ["typing"],
    chat: ref,
    source: imessageSource.name,
    typing: isTyping ? [chatOf(ref).chat] : [],
  });
  for (const [ref, was] of last) {
    if (!open.includes(ref)) {
      last.delete(ref);
      if (was) {
        facts.push(fact(ref, false));
      }
    }
  }
  // Typing still on renews its row (`expireTyping` would drop it after `TYPING_MS`) with no fact: nothing moved.
  const still: Omit<ChatChangedFact, "at">[] = [];
  for (const ref of open) {
    // biome-ignore lint/performance/noAwaitInLoops: each read drives Messages: one at a time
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
  recordChatChanges(db, deps, facts, () =>
    writeTypingRows(db, deps, [...facts, ...still])
  );
}

/** Typing no one renewed within `TYPING_MS`: its row dropped, and one `typing: []` fact per chat. */
export function expireTyping(db: Database, deps: ChatSyncDeps) {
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
    () => {
      for (const g of gone) {
        db.query("delete from typing where chat = ?").run(g.chat);
      }
    }
  );
}

/**
 * Joins his invited portals (an invite some source's `chatOfRoom` claims; a bot's DM, a space or any other invite is
 * never joined) once the portal joins gate is open, each once per process (`joined`); none, ever, while it is closed. The
 * invites are read at the homeserver, so those from before the gate opened are joined too, and a failed join, still an
 * invite, is tried again after the next `/sync`.
 */
export function joinInvitedPortals(
  deps: Pick<ChatSyncDeps, "invited" | "join" | "portalJoins" | "sources">,
  joined: Set<string>
) {
  if (!isPortalJoinGateOpen(readPortalJoins(deps.portalJoins))) {
    return;
  }
  const sources = deps.sources();
  const portals = deps
    .invited()
    .filter((r) => !joined.has(r) && chatOfRoom(sources, r));
  for (const room of portals) {
    joined.add(room);
    deps.join(room).catch((e) => {
      joined.delete(room);
      log("run.error", { ...errorOf(e), step: "chat-sync.join" });
    });
  }
}

/**
 * Each source's rows past its cursor as one `message` fact per chat moved, with its newest message; returns those chats'
 * refs. A source with no cursor yet only records where it ends: history is no news.
 */
export function changedPass(
  db: Database,
  deps: ChatSyncDeps,
  sources: readonly IndexedSource[]
) {
  const moved: string[] = [];
  for (const s of sources) {
    const stored = cursorOf(db, s.name);
    // ponytail: a first pass drains every row's id once (CHANGED_SLICE at a time); a source end read if it's slow.
    const { chats, to } = drainChanged(
      s.messaging,
      stored ? JSON.parse(stored) : {}
    );
    const facts = stored
      ? [...chats].map((chat) => {
          const [newest] = s.messaging.page(chat, {}, 1);
          return {
            changes: ["message"],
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
        })
      : [];
    recordChatChanges(db, deps, facts, () =>
      setCursor(db, s.name, JSON.stringify(to))
    );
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
) {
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
    return arrived;
  }
  const throughs = s.messaging.readThrough(moved.map(([c]) => c));
  const facts: Omit<ChatChangedFact, "at">[] = [];
  const rows = moved.map(([chat, print]) => {
    const t = readThroughFactOf(s.name, throughs.get(chat));
    const was = stored.get(chat);
    const through = JSON.stringify([t, throughs.get(chat)?.unread ?? null]);
    if (was) {
      const isReceipt = was.through !== through;
      facts.push({
        changes: [isReceipt ? "receipt" : "edit"],
        chat: chatRefOf(s.name, chat),
        source: s.name,
        ...(isReceipt ? { readThrough: t } : {}),
      });
    }
    return { chat, value: JSON.stringify({ print, through }) };
  });
  recordChatChanges(db, deps, facts, () => {
    for (const r of rows) {
      db.query("insert or replace into in_place values (?, ?, ?)").run(
        s.name,
        r.chat,
        r.value
      );
    }
  });
  return arrived;
}

/** Each messaging source's network reach now; a source whose reach moved gets one `networkReach` fact. */
export async function reachPass(db: Database, deps: ChatSyncDeps) {
  const moved = recordNetworkReaches(db, await deps.reaches());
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
/** How often an in-place store's files are stat'ed, and the fallback beside it. */
const IN_PLACE_STAT_MS = 500;
const IN_PLACE_FALLBACK_MS = 5000;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Starts every producer; returns its stop. The `/sync` loop, the archive's stamps, each in-place store's stat trigger,
 * the typing lapse, network reach and the search index each run on their own, none awaited by another.
 */
export function startChatSync(deps: ChatSyncDeps = chatSyncDepsNow()) {
  const db = openChatChanges(deps.path);
  let isStopped = false;
  const failed = (step: string) => (e: unknown) =>
    log("run.error", { ...errorOf(e), step });

  // The search index: sliced, yielding between slices so a `/sync` answer is never held behind a build.
  let isIndexing = false;
  let isIndexAgain = false;
  const indexSoon = () => {
    if (isIndexing) {
      isIndexAgain = true;
      return;
    }
    isIndexing = true;
    isIndexAgain = false;
    const slice = () => {
      if (isStopped) {
        isIndexing = false;
        return;
      }
      try {
        if (!deps.index().isDone) {
          setTimeout(slice, 0);
          return;
        }
      } catch (e) {
        failed("chat-sync.index")(e);
      }
      isIndexing = false;
      if (isIndexAgain) {
        indexSoon();
      }
    };
    setTimeout(slice, 0);
  };

  // The `/sync` loop.
  const joined = new Set<string>();
  (async () => {
    let isFailing = false;
    while (!isStopped) {
      try {
        // biome-ignore lint/performance/noAwaitInLoops: one long poll at a time, each resuming from the last
        const answer = await deps.sync(cursorOf(db, MATRIX_SYNC));
        if (isStopped) {
          return;
        }
        if (!answer) {
          await sleep(SYNC_RETRY_MS);
          continue;
        }
        applySyncAnswer(db, deps, answer);
        joinInvitedPortals(deps, joined);
        isFailing = false;
      } catch (e) {
        if (!isFailing) {
          failed("chat-sync.sync")(e);
        }
        isFailing = true;
        await sleep(SYNC_RETRY_MS);
      }
    }
  })();

  const suggestions = deps.suggestions();
  const changed = () => {
    suggestions.arrived(changedPass(db, deps, deps.sources()));
    indexSoon();
  };
  const stops = [
    ...foldersOf([MESSAGES_ARRIVED, CHATS_CHANGED]).map((f) =>
      onFileChange({
        debounceMs: 50,
        fallbackMs: MIN,
        job: "chat-sync.changed",
        ...f,
        run: changed,
      })
    ),
    // ponytail: the in-place stores are those on at start; a source turned on later is read at the next restart.
    ...deps.sources().flatMap((s) =>
      s.messaging.inPlace
        ? foldersOf(s.messaging.inPlaceFiles ?? []).map((f) =>
            onFileChange({
              debounceMs: 50,
              fallbackMs: IN_PLACE_FALLBACK_MS,
              job: "chat-sync.in-place",
              ...f,
              run: () => {
                suggestions.arrived(inPlacePass(db, deps, s));
                indexSoon();
              },
              statEveryMs: IN_PLACE_STAT_MS,
            })
          )
        : []
    ),
  ];
  const typing = setInterval(() => {
    try {
      expireTyping(db, deps);
    } catch (e) {
      failed("chat-sync.typing")(e);
    }
  }, TYPING_EVERY_MS);
  const imessageTyping = new Map<string, boolean>();
  let isReadingTyping = false;
  const readTyping = setInterval(() => {
    if (isReadingTyping) {
      return;
    }
    isReadingTyping = true;
    imessageTypingPass(db, deps, imessageTyping)
      .catch(failed("chat-sync.imessage-typing"))
      .finally(() => {
        isReadingTyping = false;
      });
  }, IMESSAGE_TYPING_EVERY_MS);
  let isReaching = false;
  const reach = () => {
    if (isReaching) {
      return;
    }
    isReaching = true;
    reachPass(db, deps)
      .catch(failed("chat-sync.reach"))
      .finally(() => {
        isReaching = false;
      });
  };
  const reaches = setInterval(reach, REACH_EVERY_MS);
  reach();
  indexSoon();
  return () => {
    isStopped = true;
    suggestions.stop();
    clearInterval(typing);
    clearInterval(readTyping);
    clearInterval(reaches);
    for (const s of stops) {
      s();
    }
  };
}

const USAGE =
  "usage: bun life chat-sync [join-proof [<room>] [--pass | --fail <why>] | double-puppet <network> [--remove]]";

/** The gate changed by hand: recorded, then the bridges healed at once so their configs follow it. */
async function recordAndHeal(c: PortalJoinChange) {
  console.log(JSON.stringify(recordPortalJoinProof(c)));
  await healBridges();
  return 0;
}

/** `join-proof`'s arguments: a room, `--pass`, `--fail <why>`, in any order; none for a `--fail` with no why or nothing asked. */
export function parseJoinProofArgs(rest: readonly string[]) {
  const failAt = rest.indexOf("--fail");
  const why = failAt >= 0 ? rest[failAt + 1] : undefined;
  const room = rest.find(
    (a, i) => !(a.startsWith("--") || (failAt >= 0 && i === failAt + 1))
  );
  const isPass = rest.includes("--pass");
  if ((failAt >= 0 && !why) || !(room || isPass || why)) {
    return;
  }
  return { isPass, room, why };
}

/**
 * `bun life chat-sync`: runs it (kept running by the app). `join-proof <room>` joins that one room as him and records it;
 * `--pass` or `--fail <why>` records the proof's outcome. `double-puppet <network> [--remove]` widens or narrows the
 * networks double puppeting is on for.
 */
export async function chatSyncCommand(args: string[]) {
  const [verb, ...rest] = args;
  if (!verb) {
    startChatSync();
    return await new Promise<number>(() => undefined);
  }
  if (verb === "join-proof") {
    const parsed = parseJoinProofArgs(rest);
    if (!parsed) {
      console.error(USAGE);
      return 2;
    }
    const { isPass, room, why } = parsed;
    if (room) {
      const at = account();
      if (!at) {
        console.error("No homeserver account: set up the bridges first.");
        return 1;
      }
      await joinRoom(room, at);
      console.log(
        JSON.stringify(recordPortalJoinProof({ kind: "proof-room", room }))
      );
    }
    if (isPass) {
      return await recordAndHeal({ at: clock().toISOString(), kind: "pass" });
    }
    if (why) {
      return await recordAndHeal({ kind: "fail", why });
    }
    return 0;
  }
  const network = SourceName.safeParse(rest[0]);
  if (verb === "double-puppet" && network.success) {
    return await recordAndHeal({
      kind: "double-puppet",
      network: network.data,
      on: !rest.includes("--remove"),
    });
  }
  console.error(USAGE);
  return 2;
}
