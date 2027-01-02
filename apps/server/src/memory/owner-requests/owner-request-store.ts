import type { Database } from "bun:sqlite";

import type { z } from "zod";

import { HOUR } from "../../core/clock";
import { refKeyOf } from "../corrections/deletions";
import { syncLogInDb, withMemoryStore } from "../index/memory-store";
import { lifeRefsOf } from "../refs/refs";
import { INDEX, OWNER_REQUESTS } from "../store/memory-paths";
import { readProjectionStamp } from "../store/projection";

// Incremental owner request store inside `LIFE_STATE_DIR/memory/index.sqlite` (`owner_request_lines`, `owner_request_cards`,
// `owner_request_refs`, `owner_request_acts`): raw lines stored as stored; each card's own state is the one card fold's result
// (`SubmittedRequestFold.cardOf`), stored, never a second rule; cross-card settlement and deletions run in JS.

/** One act his answer did outside Life, as the card fold reads it. */
export interface CardAct {
  act: "added" | "sent";
  at: string;
}

/** How the index reads the log: its line schema, and the one card fold over a card's own lines. */
export interface SubmittedRequestFold<T> {
  /** One card's lines, in order, folded: whether it is settled on its own lines, and its acts outside Life. */
  cardOf: (rows: readonly T[]) => { acts: CardAct[]; isSettled: boolean };
  /** A chat's canonical key (`chatKeyOf`): applied at read, so a mapping learned later still joins the closure. */
  chatKeyOf: (channel: string, chat: string) => string;
  schema: z.ZodType<T>;
}

/** Raw shape read from `requests-for-owner.jsonl` for structural indexing (full `SubmittedRequestEvent` validation runs in `agent-question-state`). */
type RawSubmittedRequestEvent = Partial<
  Record<
    | "contests"
    | "context"
    | "id"
    | "kind"
    | "matter"
    | "merges"
    | "origin"
    | "subject",
    string
  >
> & {
  draft?: { channel?: string; chat?: string };
};

function indexAskedCard(
  row: RawSubmittedRequestEvent,
  seq: number,
  putCard: ReturnType<Database["prepare"]>,
  insRef: ReturnType<Database["prepare"]>
) {
  const id = row.id as string;
  const d = row.draft;
  const channel =
    d !== undefined && typeof d.chat === "string" && d.chat !== ""
      ? (d.channel ?? null)
      : null;
  putCard.run(
    id,
    seq,
    row.origin === "typed" ? 1 : 0,
    row.subject ?? null,
    row.matter ?? null,
    channel,
    typeof channel === "string" && channel !== "" ? (d?.chat ?? null) : null,
    row.contests ?? null,
    row.merges ?? null
  );
  for (const ref of [
    ...(typeof row.subject === "string" && row.subject !== ""
      ? [row.subject]
      : []),
    ...lifeRefsOf(row.context ?? ""),
  ]) {
    insRef.run(id, refKeyOf(ref));
  }
}

function applySubmittedRequestRows<T>(
  db: Database,
  rows: readonly T[],
  fold: SubmittedRequestFold<T>
) {
  const insLine = db.prepare(
    "insert into owner_request_lines (id, kind, raw_json) values (?, ?, ?) returning seq"
  );
  const putCard = db.prepare(
    "insert into owner_request_cards (id, first_seq, is_settled, is_typed, subject, matter, channel, chat, contests, merges) values (?, ?, 0, ?, ?, ?, ?, ?, ?, ?)"
  );
  const insRef = db.prepare(
    "insert or ignore into owner_request_refs values (?, ?)"
  );
  // Each touched card's lines in this batch, whole when it was asked in it (a rebuild re-parses nothing).
  const touched = new Map<string, { isWhole: boolean; rows: T[] }>();
  for (const raw of rows) {
    const row = raw as unknown as RawSubmittedRequestEvent;
    if (
      typeof row.id !== "string" ||
      row.id === "" ||
      typeof row.kind !== "string" ||
      row.kind === ""
    ) {
      continue;
    }
    const { seq } = insLine.get(row.id, row.kind, JSON.stringify(row)) as {
      seq: number;
    };
    if (row.kind === "asked") {
      indexAskedCard(row, seq, putCard, insRef);
    }
    const batch = touched.get(row.id) ?? {
      isWhole: row.kind === "asked",
      rows: [],
    };
    batch.rows.push(raw);
    touched.set(row.id, batch);
  }
  refoldCards(db, touched, fold);
}

/** Each touched card's own lines folded once by the one card fold: its settled bit and its acts rows replaced. */
function refoldCards<T>(
  db: Database,
  touched: ReadonlyMap<string, { isWhole: boolean; rows: T[] }>,
  fold: SubmittedRequestFold<T>
) {
  const linesOf = db.prepare<{ raw_json: string }, [string]>(
    "select raw_json from owner_request_lines where id = ? order by seq"
  );
  const setSettled = db.prepare(
    "update owner_request_cards set is_settled = ? where id = ?"
  );
  const dropActs = db.prepare("delete from owner_request_acts where card = ?");
  const putAct = db.prepare("insert into owner_request_acts values (?, ?, ?)");
  for (const [id, batch] of touched) {
    const { acts, isSettled } = fold.cardOf(
      batch.isWhole
        ? batch.rows
        : linesOf.all(id).map((r) => JSON.parse(r.raw_json) as T)
    );
    setSettled.run(isSettled ? 1 : 0, id);
    dropActs.run(id);
    for (const a of acts) {
      putAct.run(id, a.act, a.at);
    }
  }
}

function syncSubmittedRequestsInDb<T>(
  db: Database,
  fold: SubmittedRequestFold<T>,
  file: string
): boolean {
  return syncLogInDb(db, file, fold.schema, {
    epochKey: "owner_requests_epoch",
    onReset: () => {
      db.run(
        "delete from owner_request_lines; delete from owner_request_cards; delete from owner_request_refs; delete from owner_request_acts;"
      );
    },
    onRows: (rows) => applySubmittedRequestRows(db, rows, fold),
  });
}

interface CardMeta {
  channel: string | null;
  chat: string | null;
  contests: string | null;
  first_seq: number;
  id: string;
  is_settled: number;
  matter: string | null;
  merges: string | null;
  subject: string | null;
}

const CARD_META_COLS =
  "id, first_seq, is_settled, subject, matter, channel, chat, contests, merges";

/** Adds `rows` to `byId`; whether any was new. */
function addCards(rows: readonly CardMeta[], byId: Map<string, CardMeta>) {
  let grew = false;
  for (const c of rows) {
    if (!byId.has(c.id)) {
      byId.set(c.id, c);
      grew = true;
    }
  }
  return grew;
}

function expandByColumn(
  db: Database,
  column: "contests" | "id" | "matter" | "merges" | "subject",
  keys: readonly string[],
  seen: Set<string>,
  byId: Map<string, CardMeta>
): boolean {
  const fresh = keys.filter((k) => !seen.has(k));
  if (fresh.length === 0) {
    return false;
  }
  for (const k of fresh) {
    seen.add(k);
  }
  return addCards(
    db
      .query<CardMeta, [string]>(
        `select ${CARD_META_COLS} from owner_request_cards where ${column} in (select value from json_each(?))`
      )
      .all(JSON.stringify(fresh)),
    byId
  );
}

/**
 * The cards in the same chat as `byId`'s, by the canonical key (`fold.chatKeyOf`) applied at read: each new seed
 * channel's distinct raw chats (index `(channel, chat)`) whose key equals a seed's, then their cards.
 * ponytail: O(distinct chats of a channel) per closure read after a change; a (rule stamp → key) column if that grows.
 */
function expandBySameChat<T>(
  db: Database,
  fold: SubmittedRequestFold<T>,
  seen: Set<string>,
  byId: Map<string, CardMeta>
): boolean {
  const keys = new Map<string, Set<string>>();
  for (const c of byId.values()) {
    if (
      typeof c.channel === "string" &&
      c.channel !== "" &&
      typeof c.chat === "string" &&
      c.chat !== ""
    ) {
      const key = fold.chatKeyOf(c.channel, c.chat);
      if (!seen.has(key)) {
        seen.add(key);
        keys.set(c.channel, (keys.get(c.channel) ?? new Set()).add(key));
      }
    }
  }
  let grew = false;
  for (const [channel, wanted] of keys) {
    const chats = db
      .query<{ chat: string }, [string]>(
        "select distinct chat from owner_request_cards where channel = ?"
      )
      .all(channel)
      .map((r) => r.chat)
      .filter((chat) => wanted.has(fold.chatKeyOf(channel, chat)));
    // Its unsettled cards, and the settled ones with a line since the oldest of those was asked (a send ahead, a later
    // card taking its place): never the chat's older history, which no unsettled card's read depends on.
    const rows = db
      .query<CardMeta, [string, string]>(
        `select ${CARD_META_COLS} from owner_request_cards c where channel = ?1 and chat in (select value from json_each(?2))
         and (is_settled = 0 or (select max(seq) from owner_request_lines l where l.id = c.id) >= (
           select min(first_seq) from owner_request_cards where channel = ?1 and chat in (select value from json_each(?2)) and is_settled = 0))`
      )
      .all(channel, JSON.stringify(chats));
    grew = addCards(rows, byId) || grew;
  }
  return grew;
}

function expandSubmittedRequestClosure<T>(
  db: Database,
  fold: SubmittedRequestFold<T>,
  byId: Map<string, CardMeta>,
  mergedMattersFor?: (matter: string) => readonly string[]
) {
  const seen = {
    chats: new Set<string>(),
    contests: new Set<string>(),
    ids: new Set<string>(byId.keys()),
    matters: new Set<string>(),
    mergers: new Set<string>(),
    subjects: new Set<string>(),
  };
  for (let pass = 0; pass < 8; pass += 1) {
    const cards = [...byId.values()];
    const subjects = cards
      .filter((c) => c.is_settled === 0 && c.subject !== null)
      .map((c) => c.subject as string);
    const matters = cards
      .filter((c) => c.is_settled === 0 && c.matter !== null)
      .flatMap((c) =>
        mergedMattersFor
          ? mergedMattersFor(c.matter as string)
          : [c.matter as string]
      );
    const contestTargets = cards
      .map((c) => c.contests)
      .filter((id): id is string => id !== null);
    const allIds = [...byId.keys()];
    const grew = [
      expandBySameChat(db, fold, seen.chats, byId),
      expandByColumn(db, "subject", subjects, seen.subjects, byId),
      expandByColumn(db, "matter", matters, seen.matters, byId),
      expandByColumn(db, "id", contestTargets, seen.ids, byId),
      expandByColumn(db, "contests", allIds, seen.contests, byId),
      expandByColumn(db, "merges", allIds, seen.mergers, byId),
    ].some(Boolean);
    if (!grew) {
      break;
    }
  }
}

/**
 * Expands `seedIds` to the closed cross-card neighborhood needed for exact `submitted-requests.ts` parity
 * (same-chat send-ahead & contest, `contests`/`merges` chains, and later same-matter/subject/chat supersession),
 * then returns all `owner_request_lines` for those cards in `seq` order.
 */
export function readRequestClosureEvents<T>(
  seedIds: readonly string[],
  fold: SubmittedRequestFold<T>,
  mergedMattersFor?: (matter: string) => readonly string[],
  file = OWNER_REQUESTS,
  indexPath = INDEX
): { orderedIds: string[]; rows: T[] } {
  if (seedIds.length === 0) {
    return { orderedIds: [], rows: [] };
  }
  return withMemoryStore((db) => {
    syncSubmittedRequestsInDb(db, fold, file);
    const byId = new Map<string, CardMeta>();
    expandByColumn(db, "id", seedIds, new Set<string>(), byId);
    if (byId.size === 0) {
      return { orderedIds: [], rows: [] };
    }
    const needClosure = [...byId.values()].some(
      (c) => c.is_settled === 0 || c.contests !== null
    );
    if (needClosure) {
      expandSubmittedRequestClosure(db, fold, byId, mergedMattersFor);
    }
    const orderedIds = [...byId.values()]
      .sort((a, b) => a.first_seq - b.first_seq)
      .map((c) => c.id);
    const rows = db
      .query<{ raw_json: string }, [string]>(
        "select raw_json from owner_request_lines where id in (select value from json_each(?)) order by seq"
      )
      .all(JSON.stringify(orderedIds))
      .map((r) => JSON.parse(r.raw_json) as T);
    return { orderedIds, rows };
  }, indexPath);
}

/** Returns IDs of unsettled (potentially open/waiting/in-flight) request cards from `index.sqlite`. */
export function readUnsettledRequestIds<T>(
  fold: SubmittedRequestFold<T>,
  file = OWNER_REQUESTS,
  indexPath = INDEX
): string[] {
  return withMemoryStore((db) => {
    syncSubmittedRequestsInDb(db, fold, file);
    return db
      .query<{ id: string }, []>(
        "select id from owner_request_cards where is_settled = 0 order by first_seq"
      )
      .all()
      .map((r) => r.id);
  }, indexPath);
}

/** Returns IDs of request cards matching any ref in `refs` (by id, subject, matter, or `owner_request_refs` context links). */
export function readSubmittedRequestIdsForRefs<T>(
  refs: readonly string[],
  fold: SubmittedRequestFold<T>,
  file = OWNER_REQUESTS,
  indexPath = INDEX
): string[] {
  if (refs.length === 0) {
    return [];
  }
  return withMemoryStore((db) => {
    syncSubmittedRequestsInDb(db, fold, file);
    const keys = [...new Set(refs.map(refKeyOf))];
    const rawJson = JSON.stringify([...new Set(refs)]);
    const keyJson = JSON.stringify(keys);
    const byCard = db
      .query<{ id: string }, [string]>(
        "select id from owner_request_cards where id in (select value from json_each(?))"
      )
      .all(rawJson);
    const bySubj = db
      .query<{ id: string }, [string]>(
        "select id from owner_request_cards where subject in (select value from json_each(?))"
      )
      .all(rawJson);
    const byMatter = db
      .query<{ id: string }, [string]>(
        "select id from owner_request_cards where matter in (select value from json_each(?))"
      )
      .all(rawJson);
    const byRef = db
      .query<{ card: string }, [string]>(
        "select distinct card from owner_request_refs where ref in (select value from json_each(?))"
      )
      .all(keyJson);
    return [
      ...new Set([
        ...byCard.map((r) => r.id),
        ...bySubj.map((r) => r.id),
        ...byMatter.map((r) => r.id),
        ...byRef.map((r) => r.card),
      ]),
    ];
  }, indexPath);
}

/**
 * The `delivered` lines as stored, in order, of each card still open at `from` or with any line since: a card settled or
 * lapsed before `from` has none since, so a hold of any length that lasted past it is here and an old lapsed card is not. Read back from the newest line, each
 * stamped as it is appended, so an hour of slack covers writers that raced.
 */
export function readDeliveredLinesSince<T>(
  from: Date,
  fold: SubmittedRequestFold<T>,
  file = OWNER_REQUESTS,
  indexPath = INDEX
): string[] {
  return withMemoryStore((db) => {
    syncSubmittedRequestsInDb(db, fold, file);
    const ids = new Set(
      db
        .query<{ id: string }, [number]>(
          "select c.id from owner_request_cards c join owner_request_lines l on l.seq = c.first_seq where c.is_settled = 0 and unixepoch(json_extract(l.raw_json, '$.deadline')) >= ?"
        )
        .all(Math.floor(from.getTime() / 1000))
        .map((r) => r.id)
    );
    for (const row of db
      .query<{ at: string; id: string }, []>(
        "select id, json_extract(raw_json, '$.at') as at from owner_request_lines order by seq desc"
      )
      .iterate()) {
      const at = Date.parse(row.at);
      if (at < from.getTime() - HOUR) {
        break;
      }
      if (at >= from.getTime()) {
        ids.add(row.id);
      }
    }
    return db
      .query<{ raw_json: string }, [string]>(
        "select raw_json from owner_request_lines where kind = 'delivered' and id in (select value from json_each(?)) order by seq"
      )
      .all(JSON.stringify([...ids]))
      .map((r) => r.raw_json);
  }, indexPath);
}

/**
 * The agents' cards with a line of one of `kinds` at or after `from`, newest line first, his typed cards left out.
 * Reads back from the end and stops an hour past `from`: appends are not strictly in time order.
 */
export function readAgentCardIdsTouchedSince<T>(
  from: Date,
  kinds: ReadonlySet<string>,
  fold: SubmittedRequestFold<T>,
  file = OWNER_REQUESTS,
  indexPath = INDEX
): string[] {
  return withMemoryStore((db) => {
    syncSubmittedRequestsInDb(db, fold, file);
    const typed = db.query<{ id: string }, [string]>(
      "select id from owner_request_lines where id = ? and kind = 'asked' and json_extract(raw_json, '$.origin') = 'typed'"
    );
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const row of db
      .query<{ at: string; id: string; kind: string }, []>(
        "select id, kind, json_extract(raw_json, '$.at') as at from owner_request_lines order by seq desc"
      )
      .iterate()) {
      const at = Date.parse(row.at);
      if (at < from.getTime() - HOUR) {
        break;
      }
      if (at < from.getTime() || !kinds.has(row.kind) || seen.has(row.id)) {
        continue;
      }
      seen.add(row.id);
      if (typed.get(row.id) === null) {
        ids.push(row.id);
      }
    }
    return ids;
  }, indexPath);
}

/** Reads `owner_request_lines` strictly past `afterSeq` (`seq > afterSeq`) for incremental in-process folds (1 append parses 1 row). */
export function readSubmittedRequestEventsSinceSeq<T>(
  afterSeq: number,
  expectedEpoch: string,
  fold: SubmittedRequestFold<T>,
  file = OWNER_REQUESTS,
  indexPath = INDEX
): { epoch: string; lastSeq: number; reset: boolean; rows: T[] } {
  return withMemoryStore((db) => {
    syncSubmittedRequestsInDb(db, fold, file);
    const epoch = `${readProjectionStamp(db, "db_id") ?? "0"}:${readProjectionStamp(db, "owner_requests_epoch") ?? "0"}`;
    const reset = epoch !== expectedEpoch;
    const fromSeq = reset ? 0 : afterSeq;
    const rows = db
      .query<{ raw_json: string; seq: number }, [number]>(
        "select seq, raw_json from owner_request_lines where seq > ? order by seq"
      )
      .all(fromSeq);
    const lastSeq = rows.at(-1)?.seq ?? fromSeq;
    return {
      epoch,
      lastSeq,
      reset,
      rows: rows.map((r) => JSON.parse(r.raw_json) as T),
    };
  }, indexPath);
}

/** One row of `owner_request_acts`: a card and one act it did, at its instant. */
export type CardActRow = CardAct & { card: string };

/**
 * Up to `limit` act rows strictly before the row `after` (by `(at, card, act)`, tie-safe), else strictly before the
 * instant `before`, newest first: `readCardActs`' internal batches.
 */
export function readCardActRows<T>(
  q: {
    after?: CardActRow;
    before?: string;
    limit: number;
  },
  fold: SubmittedRequestFold<T>,
  file = OWNER_REQUESTS,
  indexPath = INDEX
): CardActRow[] {
  return withMemoryStore((db) => {
    syncSubmittedRequestsInDb(db, fold, file);
    const cols = "select card, act, at from owner_request_acts";
    const order = "order by at desc, card desc, act desc limit ?";
    if (q.after) {
      return db
        .query<CardActRow, [string, string, string, number]>(
          `${cols} where (at, card, act) < (?, ?, ?) ${order}`
        )
        .all(q.after.at, q.after.card, q.after.act, q.limit);
    }
    return db
      .query<CardActRow, [string, number]>(`${cols} where at < ? ${order}`)
      .all(q.before ?? "\uFFFF", q.limit);
  }, indexPath);
}
