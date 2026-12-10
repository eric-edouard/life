import type { Database } from "bun:sqlite";
import type { z } from "zod";
import { readProjectionStamp } from "../../core/projection";
import { refusalOfWords } from "../../core/refused";
import { refKeyOf } from "../corrections/deletions";
import {
  INDEX_PATH,
  syncLogInDb,
  withMemoryStore,
} from "../index/memory-store";
import { lifeRefsOf } from "../refs/refs";
import { DECISIONS } from "../store/memory-paths";

// Incremental decisions store inside `derived/memory/index.sqlite` (`decision_lines`, `decision_cards`,
// `decision_refs`): raw lines stored as stored; card state, cross-card settlement and deletions run in JS.

/** Raw shape read from `decisions.jsonl` for structural indexing (full `Stored` validation runs in `agent-question-state`). */
export interface RawDecisionLine {
  at?: string;
  contests?: string;
  context?: string;
  draft?: { channel?: string; chat?: string; source?: string };
  id?: string;
  kind?: string;
  matter?: string;
  merges?: string;
  options?: readonly unknown[];
  origin?: string;
  outcome?: string;
  schemaVersion?: number;
  state?: string;
  subject?: string;
}

function isActOption(o: unknown): boolean {
  if (!o || typeof o !== "object") {
    return false;
  }
  const r = o as Record<string, unknown>;
  return Boolean(r.outgoing || r.ends || r.adds || r.runs || r.looks);
}

function decisionHasAct(line: RawDecisionLine): number {
  if (line.draft) {
    return 1;
  }
  return line.options?.some(isActOption) ? 1 : 0;
}

function decisionChatKeyOf(line: RawDecisionLine): string | null {
  const d = line.draft;
  const channel = d?.channel ?? d?.source;
  if (!(d?.chat && channel)) {
    return null;
  }
  return `${channel}|${d.chat}`;
}

/** Syncs `memory/decisions.jsonl` into `decision_lines`, `decision_cards`, and `decision_refs`. */
function nextSettledOf(
  row: RawDecisionLine,
  prevSettled: number,
  hasAct: number
): number {
  const isNotSent =
    typeof row.outcome === "string" &&
    refusalOfWords(row.outcome) === "not_sent";
  if (
    row.kind === "withdrawn" ||
    (row.kind === "done-seen" && row.state === "seen") ||
    row.kind === "sent" ||
    row.kind === "ended" ||
    row.kind === "added" ||
    row.kind === "ran" ||
    (row.kind === "answered" && hasAct === 0) ||
    (row.kind === "send-failed" &&
      typeof row.outcome === "string" &&
      !isNotSent)
  ) {
    return 1;
  }
  if (
    row.kind === "answer-withdrawn" ||
    (row.kind === "done-seen" && row.state === "not_found") ||
    (row.kind === "send-failed" && isNotSent)
  ) {
    return 0;
  }
  return prevSettled;
}

function indexAskedCard(
  row: RawDecisionLine,
  seq: number,
  putCard: ReturnType<Database["prepare"]>,
  insRef: ReturnType<Database["prepare"]>
) {
  const id = row.id as string;
  putCard.run(
    id,
    seq,
    0,
    decisionHasAct(row),
    row.origin === "typed" ? 1 : 0,
    row.subject ?? null,
    row.matter ?? null,
    decisionChatKeyOf(row),
    row.contests ?? null,
    row.merges ?? null,
    seq
  );
  if (row.subject) {
    insRef.run(id, refKeyOf(row.subject));
  }
  if (row.context) {
    for (const ref of lifeRefsOf(row.context)) {
      insRef.run(id, refKeyOf(ref));
    }
  }
}

function applyDecisionRows(
  db: Database,
  rows: readonly unknown[],
  version: number
) {
  const insLine = db.prepare(
    "insert into decision_lines (id, kind, raw_json) values (?, ?, ?) returning seq"
  );
  const getCard = db.prepare(
    "select id, first_seq, is_settled_raw, has_act, is_typed, subject, matter, chat_key, contests, merges, latest_seq from decision_cards where id = ?"
  );
  const putCard = db.prepare(
    "insert or replace into decision_cards values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  );
  const insRef = db.prepare(
    "insert or ignore into decision_refs values (?, ?)"
  );
  for (const raw of rows) {
    const row = raw as unknown as RawDecisionLine;
    if (row.schemaVersion !== version || !row.id || !row.kind) {
      continue;
    }
    const { seq } = insLine.get(row.id, row.kind, JSON.stringify(row)) as {
      seq: number;
    };
    if (row.kind === "asked") {
      indexAskedCard(row, seq, putCard, insRef);
      continue;
    }
    const card = getCard.get(row.id) as {
      chat_key: string | null;
      contests: string | null;
      first_seq: number;
      has_act: number;
      id: string;
      is_settled_raw: number;
      is_typed: number;
      latest_seq: number;
      matter: string | null;
      merges: string | null;
      subject: string | null;
    } | null;
    if (!card) {
      continue;
    }
    const settled = nextSettledOf(row, card.is_settled_raw, card.has_act);
    putCard.run(
      card.id,
      card.first_seq,
      settled,
      card.has_act,
      card.is_typed,
      card.subject,
      card.matter,
      card.chat_key,
      card.contests,
      card.merges,
      seq
    );
  }
}

export function syncDecisionsInDb<T>(
  db: Database,
  schema: z.ZodType<T>,
  version: number,
  file = DECISIONS
): boolean {
  return syncLogInDb(db, file, schema, {
    epochKey: "decisions_epoch",
    onReset: () => {
      db.run(
        "delete from decision_lines; delete from decision_cards; delete from decision_refs;"
      );
    },
    onRows: (rows) => applyDecisionRows(db, rows, version),
  });
}

interface CardMeta {
  chat_key: string | null;
  contests: string | null;
  first_seq: number;
  id: string;
  is_settled_raw: number;
  matter: string | null;
  merges: string | null;
  subject: string | null;
}

const CARD_META_COLS =
  "id, first_seq, is_settled_raw, subject, matter, chat_key, contests, merges";

function expandByColumn(
  db: Database,
  column: "chat_key" | "contests" | "id" | "matter" | "merges" | "subject",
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
  const rows = db
    .query<CardMeta, [string]>(
      `select ${CARD_META_COLS} from decision_cards where ${column} in (select value from json_each(?))`
    )
    .all(JSON.stringify(fresh));
  let grew = false;
  for (const c of rows) {
    if (!byId.has(c.id)) {
      byId.set(c.id, c);
      grew = true;
    }
  }
  return grew;
}

function expandDecisionClosure(
  db: Database,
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
    const chats = cards
      .map((c) => c.chat_key)
      .filter((k): k is string => k !== null);
    const subjects = cards
      .filter((c) => c.is_settled_raw === 0 && c.subject !== null)
      .map((c) => c.subject as string);
    const matters = cards
      .filter((c) => c.is_settled_raw === 0 && c.matter !== null)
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
      expandByColumn(db, "chat_key", chats, seen.chats, byId),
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
 * Expands `seedIds` to the closed cross-card neighborhood needed for exact `agent-questions.ts` parity
 * (same-chat send-ahead & contest, `contests`/`merges` chains, and later same-matter/subject/chat supersession),
 * then returns all `decision_lines` for those cards in `seq` order.
 */
export function readDecisionClosureLines<T>(
  seedIds: readonly string[],
  schema: z.ZodType<T>,
  version: number,
  mergedMattersFor?: (matter: string) => readonly string[],
  file = DECISIONS,
  indexPath = INDEX_PATH
): { orderedIds: string[]; rows: T[] } {
  if (seedIds.length === 0) {
    return { orderedIds: [], rows: [] };
  }
  return withMemoryStore((db) => {
    syncDecisionsInDb(db, schema, version, file);
    const byId = new Map<string, CardMeta>();
    expandByColumn(db, "id", seedIds, new Set<string>(), byId);
    if (byId.size === 0) {
      return { orderedIds: [], rows: [] };
    }
    const needClosure = [...byId.values()].some(
      (c) => c.is_settled_raw === 0 || c.contests !== null
    );
    if (needClosure) {
      expandDecisionClosure(db, byId, mergedMattersFor);
    }
    const orderedIds = [...byId.values()]
      .sort((a, b) => a.first_seq - b.first_seq)
      .map((c) => c.id);
    const rows = db
      .query<{ raw_json: string }, [string]>(
        "select raw_json from decision_lines where id in (select value from json_each(?)) order by seq"
      )
      .all(JSON.stringify(orderedIds))
      .map((r) => JSON.parse(r.raw_json) as T);
    return { orderedIds, rows };
  }, indexPath);
}

/** Returns IDs of unsettled (potentially open/waiting/in-flight) decision cards from `index.sqlite`. */
export function readUnsettledDecisionIds<T>(
  schema: z.ZodType<T>,
  version: number,
  file = DECISIONS,
  indexPath = INDEX_PATH
): string[] {
  return withMemoryStore((db) => {
    syncDecisionsInDb(db, schema, version, file);
    return db
      .query<{ id: string }, []>(
        "select id from decision_cards where is_settled_raw = 0 order by first_seq"
      )
      .all()
      .map((r) => r.id);
  }, indexPath);
}

/** Returns IDs of decision cards matching any ref in `refs` (by id, subject, or `decision_refs` context links). */
export function readDecisionIdsForRefs<T>(
  refs: readonly string[],
  schema: z.ZodType<T>,
  version: number,
  file = DECISIONS,
  indexPath = INDEX_PATH
): string[] {
  if (refs.length === 0) {
    return [];
  }
  return withMemoryStore((db) => {
    syncDecisionsInDb(db, schema, version, file);
    const keys = [...new Set(refs.map(refKeyOf))];
    const rawJson = JSON.stringify([...new Set(refs)]);
    const keyJson = JSON.stringify(keys);
    const byCard = db
      .query<{ id: string }, [string]>(
        "select id from decision_cards where id in (select value from json_each(?))"
      )
      .all(rawJson);
    const bySubj = db
      .query<{ id: string }, [string]>(
        "select id from decision_cards where subject in (select value from json_each(?))"
      )
      .all(rawJson);
    const byRef = db
      .query<{ card: string }, [string]>(
        "select distinct card from decision_refs where ref in (select value from json_each(?))"
      )
      .all(keyJson);
    return [
      ...new Set([
        ...byCard.map((r) => r.id),
        ...bySubj.map((r) => r.id),
        ...byRef.map((r) => r.card),
      ]),
    ];
  }, indexPath);
}

/** Reads `decision_lines` strictly past `afterSeq` (`seq > afterSeq`) for incremental in-process folds (1 append parses 1 row). */
export function readDecisionLinesSinceSeq<T>(
  afterSeq: number,
  expectedEpoch: string,
  schema: z.ZodType<T>,
  version: number,
  file = DECISIONS,
  indexPath = INDEX_PATH
): { epoch: string; lastSeq: number; reset: boolean; rows: T[] } {
  return withMemoryStore((db) => {
    syncDecisionsInDb(db, schema, version, file);
    const epoch = `${readProjectionStamp(db, "db_id") ?? "0"}:${readProjectionStamp(db, "decisions_epoch") ?? "0"}`;
    const reset = epoch !== expectedEpoch;
    const fromSeq = reset ? 0 : afterSeq;
    const rows = db
      .query<{ raw_json: string; seq: number }, [number]>(
        "select seq, raw_json from decision_lines where seq > ? order by seq"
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
