import type { Changes, Database, SQLQueryBindings } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import {
  AGENT_SERVICE_RUN,
  readCursor,
} from "../../agent-service-reads/agent-service-read";
import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import {
  isOldShape,
  NOT_MIGRATED,
  STORE_VERSION,
  storeVersionOf,
} from "../../agent-service-reads/agent-service-shape";
import {
  keptFileOwnerCursorOf,
  readKeptFileOwners,
} from "../../agent-service-reads/ask-files";
import {
  meaningSinceCursorOf,
  parseMeaningSinceMap,
} from "../../agent-service-reads/meaning-wait-reads";
import { clock } from "../../core/clock";
import type { Embedder } from "../../core/embedder";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { openWritable } from "../../core/sqlite";
import type { EventChannel } from "../../events/event-channels";
import type { ListenedSource } from "../../events/events";
import type { RunningMatter } from "../../memory/needs-owner/matter-list";
import { meaningKeyOf } from "../../memory/observer/meaning-waits";
import type { AgentWait, EventFilter } from "../../records/registered-agent";
import type { LatestMessages } from "../../wire/latest-messages-wire";
import type { ChatPluginReader, Runtime } from "../contracts/contract";

// The agent service's store opener, transaction guard (`writing` / `runWrite`), cursor primitives, and wait/report-line writes.
// The connection `openAgentServiceStore` hands out is query-only (`pragma query_only`): a write anywhere but inside `writing` throws
// "attempt to write a readonly database", so no caller holds a writable handle.
// Domain-specific store writes live in `agent-event-writes.ts`, `assignment-store-writes.ts`, `agent-session-writes.ts`, `turn-writes.ts`, and `thread-writes.ts`.

/** The agent service: its store, the runtimes it drives by name, and the message sources it polls (all that are on, unless a test gives its own). */
export interface AgentService {
  /** The event channels the agent service reads; none given: `EVENT_CHANNELS`. */
  channels?: EventChannel[];
  /** Host-injected reader for the enabled chat plugin and its key (`host/commands/plugin-chat-host.ts`). */
  chatPlugins?: ChatPluginReader;
  /** What works on the owner's computer as a full turn starts (`computer-now.ts`), for its message; none given: nothing said. */
  computerNow?: () => Promise<string | undefined>;
  db: Database;
  /** The wide net's embedder (`close-over-matter-assignments.ts`); none given: voice's (`embedderNow`), null: none. */
  embedder?: Embedder | null;
  /**
   * The embedded T3's runtimes (`T3_RUNTIMES`): one for any instance id, refused from T3's live catalog, and the
   * owner's choices written from it. None given (a test): `runtimes` alone.
   */
  instances?: {
    refreshChoices: () => Promise<unknown>;
    runtime: (instanceId: string) => Runtime;
    tidyThreads: (db: Database) => Promise<void>;
  };
  /** The running matters the main session is told of; none given: the gateway's (`callRunningMatters`). */
  runningMatters?: () => Promise<{ matters: RunningMatter[] }>;
  /** His situation the main session is told of; none given: the gateway's (`callOwnerSituation`). */
  ownerSituation?: () => Promise<{ built: string; text: string }>;
  /** His latest chat messages the main session is told of; none given: the gateway's (`callLatestMessages`). */
  latestMessages?: (
    known?: Readonly<Record<string, string>>
  ) => Promise<LatestMessages>;
  /** Runtimes by instance id that answer before `instances` (a test's fakes). */
  runtimes: Record<string, Runtime>;
  sources?: ListenedSource[];
}

/** Group synchronous store calls atomically without lifting query-only protection between writes. */
export const runAgentServiceTransaction = <T>(db: Database, fn: () => T): T =>
  db.transaction(fn)();

const writeDepths = new WeakMap<Database, number>();

/**
 * Runs `fn`, the store's write, in one transaction with `db`'s query-only flag off (re-entrant: inside another write or
 * a caller's transaction it is a savepoint, the flag off until the outermost ends), then puts the flag back as it was.
 * `fn` must be synchronous: a returned promise throws before the commit, so no other code runs while the flag is off.
 */
export const writing = <T>(db: Database, fn: () => T): T => {
  const depth = writeDepths.get(db) ?? 0;
  const wasQueryOnly =
    depth === 0 && db.query("pragma query_only").values()[0]?.[0] === 1;
  writeDepths.set(db, depth + 1);
  db.run("pragma query_only = 0");
  try {
    return runAgentServiceTransaction(db, () => {
      const out = fn();
      if (out instanceof Promise) {
        out.catch((error: unknown) =>
          log("agent-service.runtime", {
            ...errorOf(error),
            ok: false,
            what: "write",
          })
        );
        throw new Error("a store write runs synchronously");
      }
      return out;
    });
  } finally {
    writeDepths.set(db, depth);
    if (wasQueryOnly) {
      db.run("pragma query_only = 1");
    }
  }
};

/** One store statement, written through `writing`. */
export const runWrite = (
  db: Database,
  sql: string,
  ...bindings: SQLQueryBindings[][]
): Changes => writing(db, () => db.run(sql, ...bindings));

/**
 * Checkpoints WAL and switches the store to rollback-journal mode outside a transaction so no `-wal`/`-shm` side
 * files remain on a staged restore copy, then restores `pragma query_only` to its prior state.
 */
export function checkpointToRollbackJournal(db: Database): void {
  if ((writeDepths.get(db) ?? 0) > 0) {
    throw new Error("cannot switch journal mode inside a store write");
  }
  const wasQueryOnly = db.query("pragma query_only").values()[0]?.[0] === 1;
  if (wasQueryOnly) {
    db.run("pragma query_only = 0");
  }
  try {
    db.run("pragma wal_checkpoint(TRUNCATE)");
    db.run("pragma journal_mode = delete");
  } finally {
    if (wasQueryOnly) {
      db.run("pragma query_only = 1");
    }
  }
}

const HANDOFF_TRIGGERS = `
  create trigger if not exists finish_project_handoff after update of closed_at on assignment
    when old.closed_at is null and new.closed_at is not null begin
    update handed_work set ended_at = new.closed_at
      where assignment_id = new.id and kind = 'project' and ended_at is null;
  end;
  create trigger if not exists finish_turn_handoff after update of ended_at on turn
    when new.ended_at is not null and new.${AGENT_SERVICE_RUN} begin
    update handed_work set ended_at = new.ended_at
      where assignment_id = new.assignment_id and kind <> 'project' and handed_at <= new.started_at
        and (ended_at is null or ended_at > new.ended_at);
  end;
`;

/**
 * Opens the agent service's store, query-only (`writing` writes it). A store with no table is made from `SCHEMA` and stamped
 * `STORE_VERSION`; one of an old shape is refused, never migrated here (the helper's store steps run first). Each commit
 * is synced to disk (`synchronous = full`): a card's owner row must survive a crash of the Mac before its card is written.
 */
export function openAgentServiceStore(path = AGENT_SERVICE_STORE) {
  mkdirSync(dirname(path), { recursive: true });
  const db = openWritable(path, 5000, { strict: true });
  db.run("pragma synchronous = full");
  if (
    db
      .query("select 1 from sqlite_master where type = 'table' limit 1")
      .get() !== null
  ) {
    if (isOldShape(db, true) || storeVersionOf(db) !== STORE_VERSION) {
      db.close();
      throw new Error(NOT_MIGRATED);
    }
  } else {
    db.transaction(() => {
      db.run(SCHEMA + HANDOFF_TRIGGERS);
      db.run(`pragma user_version = ${STORE_VERSION}`);
    }).immediate();
  }
  db.run("pragma query_only = 1");
  return db;
}

/** Opens the agent service's store for one call and closes it after, for callers outside the store. */
export const withAgentServiceStore = <T>(fn: (db: Database) => T): T => {
  const db = openAgentServiceStore();
  try {
    return fn(db);
  } finally {
    db.close();
  }
};

export const saveCursor = (db: Database, name: string, value: string | null) =>
  value === null
    ? runWrite(db, "delete from cursor where name = ?", [name])
    : runWrite(
        db,
        "insert into cursor (name, value) values (?, ?) on conflict (name) do update set value = excluded.value",
        [name, value]
      );

/** Records that `agent` (and optional `assignment`) kept private file `id`, so only authorized owners may attach it to a request. */
export function recordKeptFileOwner(
  db: Database,
  id: string,
  owner: { agent: string; assignment?: string }
) {
  const existing = readKeptFileOwners(db, id);
  const already = existing.some(
    (o) => o.agent === owner.agent && o.assignment === owner.assignment
  );
  if (already) {
    return;
  }
  const next = [...existing, { ...owner, at: clock().toISOString() }];
  saveCursor(db, keptFileOwnerCursorOf(id), JSON.stringify({ owners: next }));
}

/** Keeps each unchanged meaning's `since` unless `at` is earlier, stamps `at` for newly added meanings, and deletes the cursor when none remain. */
export function saveMeaningSince(
  db: Database,
  cursor: string,
  filters: readonly EventFilter[],
  at: Date
): void {
  const meanings = [
    ...new Set(
      filters.flatMap((f) => (f.meaning === undefined ? [] : [f.meaning]))
    ),
  ];
  if (meanings.length === 0) {
    saveCursor(db, cursor, null);
    return;
  }
  const prev = parseMeaningSinceMap(readCursor(db, cursor));
  const iso = at.toISOString();
  const next: Record<string, string> = {};
  for (const m of meanings) {
    const k = meaningKeyOf(m);
    const kept = prev[k];
    next[k] =
      kept !== undefined && Date.parse(kept) <= at.getTime() ? kept : iso;
  }
  if (!Bun.deepEquals(prev, next)) {
    saveCursor(db, cursor, JSON.stringify(next));
  }
}

/** Writes assignment `id`'s wait: one its agent set, or the default one. Keeps each unchanged meaning's `since`. */
export const writeWait = (
  db: Database,
  id: string,
  w: AgentWait,
  isDefault: boolean
) =>
  writing(db, () => {
    const res = runWrite(
      db,
      "update assignment set wait_events = ?, wait_until = ?, wait_reason = ?, wait_is_default = ? where id = ? and closed_at is null",
      [JSON.stringify(w.events), w.until, w.reason, isDefault ? 1 : 0, id]
    );
    if (res.changes > 0) {
      saveMeaningSince(db, meaningSinceCursorOf(id), w.events, clock());
    }
    return res;
  });

/** Posts a line for the report (`life agent-service report-line`): one per source per day, a second that day replacing it. */
export const postReportLine = (
  db: Database,
  r: { day: string; line: string; link?: string; source: string }
) =>
  runWrite(
    db,
    "insert into report_line (source, day, line, link, posted_at) values (?, ?, ?, ?, ?) on conflict (source, day) do update set line = excluded.line, link = excluded.link, posted_at = excluded.posted_at",
    [r.source, r.day, r.line, r.link ?? null, clock().toISOString()]
  );
