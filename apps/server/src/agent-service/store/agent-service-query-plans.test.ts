import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import {
  actTurnsOf,
  agentChangesOf,
  agentWakesSince,
  droppedEventsSince,
  isEventHandedToAssignment,
  isEventHandedToTurn,
  newestChatEventPayloadsOf,
  seenEventIdsOf,
  sentBackCardIdsOf,
} from "../../agent-service-reads/agent-reads";
// biome-ignore lint/performance/noNamespaceImport: exercise the parameterized read-only store exports.
import * as reads from "../../agent-service-reads/agent-service-read";
import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
// biome-ignore lint/performance/noNamespaceImport: exercise the parameterized read-only store exports.
import * as turns from "../../agent-service-reads/agent-service-turn-reads";
import {
  openAssignmentAgentsOf,
  ownedRequestsOf,
  requestAssignmentsOf,
} from "../../agent-service-reads/owner-request-assignment-reads";
// biome-ignore lint/performance/noNamespaceImport: exercise the parameterized read-only store exports.
import * as threads from "../../agent-service-reads/thread-reads";
import { MIN } from "../../core/clock";
import {
  explainedOf,
  queryProblemsOf,
  queryReads,
} from "../../test-data/query-plan-fixture";
import { messageOf } from "../main-session/main-session-prompt";
import { closeTurn } from "./turn-writes";

/** The one named exemption: `undeletedThreadEntriesOf` is the deletion preview's read (rare, never a tick's nor an ask's). */
const BASELINE: Record<string, number> = {
  "undeletedThreadEntriesOf: SCAN thread_entry": 1,
};

/** The agent service tables whose scan (or a correlated subquery over any) is a plan problem. */
const TABLES = [
  "event",
  "turn",
  "turn_input",
  "thread_entry",
  "assignment",
  "decision_owner",
  "main_question",
  "life_work_handoff",
  "life_work_follow",
  "session",
];

/** An in-memory agent service with its schema. */
const schemaDb = (): Database => {
  const db = new Database(":memory:");
  db.run(SCHEMA);
  return db;
};

/** Every parameterized agent service read, each recorded by `read` under its name. */
const readEveryAgentServiceRead = (
  db: Database,
  read: ReturnType<typeof queryReads>["read"]
): void => {
  read("activeAgents", () => reads.activeAgents(db));
  read("agentOf", () => reads.agentOf(db, "agent"));
  read("assignmentOf", () => reads.assignmentOf(db, "assignment"));
  read("openAssignments", () => reads.openAssignments(db));
  read("currentAssignmentOf", () => reads.currentAssignmentOf(db, "agent"));
  read("openAssignmentsOf", () => reads.openAssignmentsOf(db, "agent"));
  read("lastTurns", () => reads.lastTurns(db, "agent"));
  read("lastSweptEnd", () => reads.lastSweptEnd(db, "agent"));
  read("turnOf", () => reads.turnOf(db, 1));
  read("openTurn", () => reads.openTurn(db, "agent"));
  read("queuedEvents", () => reads.queuedEvents(db, "assignment"));
  read("selectQueuedEvents", () => reads.selectQueuedEvents(db, "assignment"));
  read("requestAssignmentsOf", () =>
    requestAssignmentsOf(db, [{ agent: "agent", id: "dec_1" }])
  );
  read("openAssignmentAgentsOf", () =>
    openAssignmentAgentsOf(db, ["assignment"])
  );
  read(isEventHandedToTurn.name, () => isEventHandedToTurn(db, "evt_1"));
  read("agentWakesSince", () => agentWakesSince(db, "2026-12-01"));
  read("droppedEventsSince", () =>
    droppedEventsSince(db, "assignment", "2026-12-01")
  );
  read(seenEventIdsOf.name, () => seenEventIdsOf(db, ["evt_1"]));
  read("isEventHandedToAssignment", () =>
    isEventHandedToAssignment(db, "evt_1", "assignment")
  );
  read("hasPendingEventMatching", () =>
    threads.hasPendingEventMatching(db, "evt_1", "evt_1.*")
  );
  read("reactedThreadEntriesSince", () =>
    threads.reactedThreadEntriesSince(db, 0)
  );
  read("lastTurnsOf", () => reads.lastTurnsOf(db, ["assignment"], LAST_TURNS));
  read("ownedRequestsOf", () => ownedRequestsOf(db, ["assignment"]));
  read(sentBackCardIdsOf.name, () =>
    sentBackCardIdsOf(db, ["assignment"], "decision.sent_back")
  );
  read("spendStampOf", () => turns.spendStampOf(db, "assignment"));
  read("complaintsAtWork", () => reads.complaintsAtWork(db));
  read(newestChatEventPayloadsOf.name, () =>
    newestChatEventPayloadsOf(db, "assignment", NEWEST_PAYLOADS)
  );
  read("heldByAgents", () => reads.heldByAgents(db));
  read("readOpenAutomaticAssignmentsForActiveAgents", () =>
    reads.readOpenAutomaticAssignmentsForActiveAgents(db)
  );
  read("readAutomaticAssignmentsSince", () =>
    reads.readAutomaticAssignmentsSince(db, "2026-12-01")
  );
  read("openAssignmentOfMatter", () =>
    reads.openAssignmentOfMatter(db, "matter")
  );
  read("heldStampOf", () => reads.heldStampOf(db));
  read("standingAgents", () => reads.standingAgents(db));
  read("tokensSince", () => turns.tokensSince(db, "2026-12-01"));
  read("turnsEndedIn", () =>
    turns.turnsEndedIn(db, "2026-12-01", "2026-12-02")
  );
  read("sessionTurnsOf", () => turns.sessionTurnsOf(db, ["agent"]));
  read("assignmentSpendOf", () => turns.assignmentSpendOf(db, "assignment"));
  read("matterDirectTurnsOf", () => turns.matterDirectTurnsOf(db, "matter"));
  read("estimateOf", () => turns.estimateOf(db, "lookup"));
  read("threadEntriesAskedIn", () =>
    threads.threadEntriesAskedIn(db, "2026-12-01", "2026-12-02")
  );
  read("hasThreadEntryBefore", () =>
    threads.hasThreadEntryBefore(db, "2026-12-01")
  );
  read("handedWorkOfEntry", () => threads.handedWorkOfEntry(db, 1));
  read("threadEntryOf", () => threads.threadEntryOf(db, 1));
  read("undeletedThreadEntriesOf", () => threads.undeletedThreadEntriesOf(db));
  read("latestAskedAtOf", () => threads.latestAskedAtOf(db));
  read(threads.toldOnMatterOf.name, () => threads.toldOnMatterOf(db, "matter"));
  read("actTurnsOf", () =>
    actTurnsOf(db, [{ at: "2026-12-01T00:00:00.000Z", session: "s1" }])
  );
  read("agentChangesOf", () => agentChangesOf(db, ["entry_0123456789ab"]));
};

describe("architecture-query-plan-ratchet", () => {
  it("agent service queries run on the in-memory schema", () => {
    const db = schemaDb();
    try {
      const { read, queries } = queryReads();
      readEveryAgentServiceRead(db, read);
      expect(queryProblemsOf(queries, TABLES)).toStrictEqual(BASELINE);
    } finally {
      db.close();
    }
  });

  it("an Ask Life prompt build over a large thread reads no agent service table whole", () => {
    const db = schemaDb();
    try {
      seedThread(db);
      const queries = explainedOf(
        () => messageOf(db, { words: "This ask" }, THREAD_ENTRIES),
        "messageOf"
      );
      expect(queryProblemsOf(queries, TABLES)).toStrictEqual({});
    } finally {
      db.close();
    }
  });

  it("rejecting fixture: an unindexed read of event payloads is reported", () => {
    const db = schemaDb();
    try {
      const { read, queries } = queryReads();
      read("payloadLike", () =>
        db.query("select * from event where payload like ?").all("%x%")
      );
      expect(queryProblemsOf(queries, TABLES)).toStrictEqual({
        "payloadLike: SCAN event": 1,
      });
    } finally {
      db.close();
    }
  });
});

const LAST_TURNS = 20;
const NEWEST_PAYLOADS = 5;
const THREAD_ENTRIES = 500;
const UNWORDED_EVERY = 3;
const REACTED_EVERY = 7;
const START_MS = Date.parse("2026-11-01T00:00:00.000Z");
const atMinute = (i: number): string =>
  new Date(START_MS + i * MIN).toISOString();

/** A thread of 500 entries, every third with no words, every seventh reacted. */
const seedThread = (db: Database): void => {
  for (let i = 0; i < THREAD_ENTRIES; i += 1) {
    db.run(
      "insert into thread_entry (asked_at, words, answer, reactions) values (?, nullif(?, ''), 'ok', ?)",
      [
        atMinute(i),
        i % UNWORDED_EVERY === 0 ? "" : `ask ${i}`,
        i % REACTED_EVERY === 0
          ? JSON.stringify([{ at: atMinute(i), by: "owner", with: "ok" }])
          : "[]",
      ]
    );
  }
};

/** A seeded pseudo-random source: `chance()` in [0, 1), `pick` one of a list. */
interface Seeded {
  chance: () => number;
  pick: <T>(list: readonly [T, ...T[]]) => T;
}
const LCG_MULTIPLIER = 1_103_515_245;
const LCG_INCREMENT = 12_345;
const LCG_MODULUS = 2_147_483_648;
const seededOf = (seed: number): Seeded => {
  let x = seed;
  const chance = (): number => {
    x = (x * LCG_MULTIPLIER + LCG_INCREMENT) % LCG_MODULUS;
    return x / LCG_MODULUS;
  };
  return {
    chance,
    pick: <T>(list: readonly [T, ...T[]]): T =>
      list[Math.floor(chance() * list.length)] ?? list[0],
  };
};

const AGENTS = 8;
const ASSIGNMENTS = 30;
const TURNS = 200;
const EVENTS = 300;
const EVENT_IDS = 120;
const HANDED = 40;
const HANDED_ENTRIES = 10;
const MATTERS = 5;
const HALF = 0.5;
const MOSTLY = 0.8;
const INPUT_CHANCE = 0.6;
const CONSUMED_BELOW = 0.4;
const CLOSED_LATER = 100;
const TURN_MINUTES = 50;
const HANDED_SPACING = 3;
const idsOf = (prefix: string, n: number): [string, ...string[]] => [
  `${prefix}0`,
  ...Array.from({ length: n - 1 }, (_, i) => `${prefix}${i + 1}`),
];

/** Agents in every status; the first two are the caretakers, one ended and one active (one active caretaker at most). */
const seedAgents = (
  db: Database,
  r: Seeded,
  agents: readonly string[]
): void => {
  for (const [i, id] of agents.entries()) {
    const status = i === 0 ? "ended" : "active";
    db.run(
      "insert into agent (id, brief, runtime, folder, status, created_at, role) values (?, 'b', 'fake', '/', ?, ?, nullif(?, ''))",
      [
        id,
        i < 2 ? status : r.pick(["active", "stopped", "ended"]),
        atMinute(i),
        i < 2 ? "caretaker" : "",
      ]
    );
  }
};

const seedAssignments = (
  db: Database,
  r: Seeded,
  agents: [string, ...string[]],
  assignments: readonly string[]
): void => {
  for (const [i, id] of assignments.entries()) {
    db.run(
      "insert into assignment (id, agent_id, opened_at, opened_by, wait_until, notes_path, closed_at, matter_id) values (?, ?, ?, ?, ?, '/n', nullif(?, ''), nullif(?, ''))",
      [
        id,
        r.pick(agents),
        atMinute(i),
        r.pick(["desk", "owner"]),
        atMinute(i),
        r.chance() < HALF ? "" : atMinute(i + CLOSED_LATER),
        r.chance() < HALF ? "" : `mat_${i % MATTERS}`,
      ]
    );
  }
};

const seedTurns = (
  db: Database,
  r: Seeded,
  agents: [string, ...string[]],
  assignments: [string, ...string[]]
): void => {
  for (let i = 0; i < TURNS; i += 1) {
    const s = r.pick(assignments);
    const isBegun = r.chance() < MOSTLY;
    db.run(
      "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at) values (?, ?, ?, ?, nullif(?, ''), nullif(?, ''))",
      [
        r.pick(agents),
        s,
        r.pick(["event", "answer", "compaction"]),
        atMinute(i),
        isBegun ? atMinute(i) : "",
        isBegun && r.chance() < MOSTLY
          ? atMinute(i + Math.floor(r.chance() * TURN_MINUTES))
          : "",
      ]
    );
  }
};

const seedEvents = (
  db: Database,
  r: Seeded,
  assignments: [string, ...string[]]
): void => {
  for (let i = 0; i < EVENTS; i += 1) {
    const s = r.pick(assignments);
    const state = r.chance();
    db.run(
      "insert or ignore into event (assignment_id, event_id, name, payload, received_at, consumed_at, dropped_at) values (?, ?, ?, '{}', ?, nullif(?, ''), nullif(?, ''))",
      [
        s,
        `evt@${i % EVENT_IDS}`,
        r.pick(["complaint.received", "message.received"]),
        atMinute(i),
        state < CONSUMED_BELOW ? atMinute(i + 1) : "",
        state > MOSTLY ? atMinute(i + 1) : "",
      ]
    );
  }
};

/** Turn inputs handing most events to random turns, and handed work of every kind. */
const seedHanding = (
  db: Database,
  r: Seeded,
  assignments: [string, ...string[]]
): void => {
  const turnIds = db
    .query<{ id: number }, []>("select id from turn")
    .all()
    .map((t) => t.id);
  const events = db
    .query<{ eventId: string; receivedAt: string }, []>(
      "select event_id as eventId, received_at as receivedAt from event"
    )
    .all();
  for (const e of events) {
    if (r.chance() < INPUT_CHANCE) {
      db.run(
        "insert or ignore into turn_input (turn_id, source, ref, handed_at) values (?, 'event', ?, ?)",
        [
          turnIds[Math.floor(r.chance() * turnIds.length)] ?? 0,
          `${e.eventId}@${e.receivedAt}`,
          e.receivedAt,
        ]
      );
    }
  }
  for (let i = 0; i < HANDED; i += 1) {
    db.run(
      "insert or ignore into handed_work (entry_id, assignment_id, kind, handed_at) values (?, ?, ?, ?)",
      [
        i % HANDED_ENTRIES,
        r.pick(assignments),
        r.pick(["lookup", "project", "reply"]),
        atMinute(i * HANDED_SPACING),
      ]
    );
  }
};

/** A seeded made-up agent service (`seed` picks it): agents in every status, assignments open and closed, turns of several agents, events in every state, handed work of every kind. */
const randomAgentService = (seed: number): Database => {
  const r = seededOf(seed);
  const db = schemaDb();
  const agents = idsOf("agt_", AGENTS);
  const assignments = idsOf("asg_", ASSIGNMENTS);
  seedAgents(db, r, agents);
  seedAssignments(db, r, agents, assignments);
  seedTurns(db, r, agents, assignments);
  seedEvents(db, r, assignments);
  seedHanding(db, r, assignments);
  return db;
};

const DAY_MS = 86_400_000;

/** The queries as they were before B-DESK rewrote them, each its reference. */
const OLD_HANDED_END = `(case when h.kind = 'project' then (select s.closed_at from assignment s where s.id = h.assignment_id) else (select min(t.ended_at) from turn t where t.assignment_id = h.assignment_id and t.started_at >= h.handed_at and t.ended_at is not null and ${reads.AGENT_SERVICE_RUN}) end)`;
const OLD = {
  complaintsAtWork:
    "select e.event_id as ask, e.received_at as since, e.assignment, (select count(*) from event x where x.assignment_id = e.assignment and x.name = 'complaint.received') = 1 as alone from (select e.*, s.closed_at, s.id as assignment from event e join assignment s on s.id = e.assignment_id join agent a on a.id = s.agent_id where a.role = 'caretaker' and e.name = 'complaint.received' and s.closed_at is null and e.dropped_at is null) e order by e.received_at, e.event_id",
  estimateOf: `select (julianday(${OLD_HANDED_END}) - julianday(h.handed_at)) * ${DAY_MS} as ms from handed_work h where h.kind = ? order by h.handed_at desc limit 20`,
  readOpenAutomaticAssignmentsForActiveAgents:
    "select s.*, (select min(t.begun_at) from turn t where t.assignment_id = s.id and t.id > (select coalesce(max(o.id), 0) from turn o where o.assignment_id = s.id and o.agent_id <> s.agent_id)) as first_begun_at from assignment s join agent a on a.id = s.agent_id where s.opened_by = 'desk' and s.closed_at is null and a.status = 'active'",
  handedWorkOfEntry: `select h.kind, h.handed_at, h.assignment_id, (select s.matter_id from assignment s where s.id = h.assignment_id) as matter, ${OLD_HANDED_END} is null as running from handed_work h where h.entry_id = ? order by h.handed_at`,
  turnInputCleanup:
    "delete from turn_input where source = 'event' and turn_id in (select id from turn where assignment_id = ?1) and ref in (select e.event_id || '@' || e.received_at from event e where e.assignment_id = ?1 and (e.consumed_at is not null or e.dropped_at is not null))",
};

const ESTIMATE_KINDS = ["lookup", "project", "reply"] as const;
const SAMPLE_ASSIGNMENTS = ["asg_0", "asg_1", "asg_2", "asg_3"];
const SEED_COUNT = 5;
const CLEANUP_SEED_BASE = 11;
const SEEDS = Array.from({ length: SEED_COUNT }, (_, i) => i + 1);
const CLEANUP_SEEDS = SEEDS.map((i) => CLEANUP_SEED_BASE + i);
const MAX_HANDED = 3;

const byId = <T extends { id: string }>(rows: T[]): T[] =>
  rows.toSorted((a, b) => a.id.localeCompare(b.id));

const sortedMsOf = (db: Database, sql: string, kind: string): number[] =>
  db
    .query<{ ms: number | null }, [string]>(sql)
    .all(kind)
    .flatMap((r) => (r.ms === null ? [] : [r.ms]))
    .sort((a, b) => a - b);

const NEW_ESTIMATE = `select (julianday(${turns.HANDED_END}) - julianday(h.handed_at)) * ${DAY_MS} as ms from (select * from handed_work where kind = ? order by handed_at desc limit ${LAST_TURNS}) h ${turns.HANDED_END_JOINS} group by h.entry_id, h.assignment_id`;

/** Each rewritten read's answer over `db` (`now`) beside the old query's (`old`). */
const readPairsOf = (db: Database): { now: unknown[]; old: unknown[] } => ({
  now: [
    byId(reads.readOpenAutomaticAssignmentsForActiveAgents(db)),
    reads.complaintsAtWork(db),
    ...ESTIMATE_KINDS.map((kind) => sortedMsOf(db, NEW_ESTIMATE, kind)),
    ...Array.from({ length: HANDED_ENTRIES }, (_, entry) =>
      threads.handedWorkOfEntry(db, entry)
    ),
    ...SAMPLE_ASSIGNMENTS.map((s) =>
      [...reads.lastTurnsOf(db, [s], LAST_TURNS).values()].flat()
    ),
  ],
  old: [
    byId(
      db
        .query<
          ReturnType<
            typeof reads.readOpenAutomaticAssignmentsForActiveAgents
          >[number],
          []
        >(OLD.readOpenAutomaticAssignmentsForActiveAgents)
        .all()
    ),
    db
      .query<ReturnType<typeof reads.complaintsAtWork>[number], []>(
        OLD.complaintsAtWork
      )
      .all(),
    ...ESTIMATE_KINDS.map((kind) => sortedMsOf(db, OLD.estimateOf, kind)),
    ...Array.from({ length: HANDED_ENTRIES }, (_, entry) =>
      db.query(OLD.handedWorkOfEntry).all(entry)
    ),
    ...SAMPLE_ASSIGNMENTS.map((s) => reads.lastTurns(db, s, LAST_TURNS)),
  ],
});

const turnInputsOf = (db: Database): unknown[] =>
  db.query("select * from turn_input order by turn_id, ref").all();

/** One assignment's settle on `now` (a made-up turn closed by `closeTurn`) and the old cleanup on `old`. */
const settleBoth = (old: Database, now: Database, s: string): void => {
  old.run(OLD.turnInputCleanup, [s]);
  // A turn already closed settles nothing more but its cleanup: an open one is closed by a made-up end.
  const turn =
    now
      .query<{ id: number }, [string]>(
        "insert into turn (agent_id, assignment_id, cause, started_at) values ('agt_x', ?, 'event', '2026-11-01T00:00:00.000Z') returning id"
      )
      .get(s)?.id ?? 0;
  old.run(
    "insert into turn (id, agent_id, assignment_id, cause, started_at, ended_at, outcome) values (?, 'agt_x', ?, 'event', '2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'cut')",
    [turn, s]
  );
  closeTurn(now, {
    assignmentId: s,
    at: "2026-12-01T00:00:00.000Z",
    maxHanded: MAX_HANDED,
    outcome: "waited",
    refusedBeforeIso: null,
    session: null,
    turnId: turn,
    usage: undefined,
  });
  // The new close consumed its own (none handed) and cleaned: the old one only cleaned.
  now.run("update turn set outcome = 'cut' where id = ?", [turn]);
};

/** Turn inputs left after every sample assignment settles, the new way (`now`) and the old (`old`), on agent service `seed`. */
const cleanupPairOf = (seed: number): { now: unknown[]; old: unknown[] } => {
  const [old, now] = [randomAgentService(seed), randomAgentService(seed)];
  try {
    for (const s of [...SAMPLE_ASSIGNMENTS, "asg_4"]) {
      settleBoth(old, now, s);
    }
    return { now: turnInputsOf(now), old: turnInputsOf(old) };
  } finally {
    old.close();
    now.close();
  }
};

describe("desk-tick-budget-history-flat", () => {
  it("every rewritten tick read returns what the old one did, on synthetic agent service stores", () => {
    for (const seed of SEEDS) {
      const db = randomAgentService(seed);
      try {
        const { now, old } = readPairsOf(db);
        expect(now).toStrictEqual(old);
      } finally {
        db.close();
      }
    }
  });

  it("the settle's turn_input cleanup removes exactly what the old one did", () => {
    for (const seed of CLEANUP_SEEDS) {
      const { now, old } = cleanupPairOf(seed);
      expect(now).toStrictEqual(old);
    }
  });
});
