import type { Database } from "bun:sqlite";
import { describe, expect, it, spyOn } from "bun:test";
import { appendFile, rm } from "node:fs/promises";
import { clock, HOUR, iso } from "../core/clock";
import { submitOwnerRequest } from "../memory/owner-requests/submit-owner-request";
import { DECISIONS } from "../memory/owner-requests/submitted-request-events";
// biome-ignore lint/performance/noNamespaceImport: the gate's model call is stubbed
import * as run from "../memory/runs/run";
import type { ExplainedQuery } from "../test-data/query-plan-fixture";
import { explainedOf, queryProblemsOf } from "../test-data/query-plan-fixture";
import { countReads } from "../test-data/read-counter";
import { tick } from "./agent-service-cycle";
import { register } from "./assignments/assignment-writes";
// biome-ignore lint/performance/noNamespaceImport: a test counts the tick's card snapshots
import * as decisionAsks from "./owner-requests/owner-request-asks";
import { queue, recordRequestAssignment } from "./store/agent-service-writes";
import type { TestAgentService } from "./test-support/test-agent-service";
import { asgOf, seeding, setup } from "./test-support/test-agent-service";
import { STARTS_PER_TICK } from "./wakes/wake-rule";

// Regression case: desk-tick-budget-history-flat. One poll tick runs the same statements over a small agent service and one with
// 100 times its history (closed assignments, consumed events, settled turns and cards, thread entries): history never
// costs a tick a query, no tick read scans an agent service table, and an unchanged tick builds no card snapshot.

/** The most statements one poll tick runs with three agents at work, two cards to gate and five events queued. */
const TICK_QUERY_BUDGET = 300;
/** The agent service tables a tick reads; a scan of one (or a correlated subquery) is a plan problem. */
const TICK_TABLES = [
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

/**
 * Tick statements flagged here whose files this suite's change does not own, each to its owner: the moves' anti-joins
 * (`agent-service-reads/move-read.ts`, `agent-service/moves/agent-moves.ts`: a correlated `not exists`) and the thread deletions' writes
 * by `entry` (`agent-service/store/thread-writes.ts`: no index on `main_question.entry`, `life_work_follow.entry`).
 */
const OWNED_ELSEWHERE = [
  "select m.* from move m join agent_change c",
  "select m.agent_id, m.to_agent from move m",
  "delete from main_question where entry = ?",
  "update life_work_follow set what = ''",
];

const SMALL_HISTORY = 10;
const HISTORY_SCALE = 100;
const EVENTS_PER_ASSIGNMENT = 5;
const CARDS_PER_ASSIGNMENT = 2;
const LIVE_AGENTS = 3;
const LIVE_CARDS = 2;
const DEADLINE_HOURS = 48;
const ID_DIGITS = 12;
const SLOW_TEST_MS = 30_000;
const KEPT_EVENTS_HISTORY = 200;
const KEPT_EVENTS_TICKS = 50;

const AGENT = "agt_0d0000000000";
const idOf = (prefix: string, i: number): string =>
  `${prefix}${String(i).padStart(ID_DIGITS, "0")}`;
const deadlineOf = (): string => iso(clock().getTime() + DEADLINE_HOURS * HOUR);
const OPTIONS = [
  { id: "yes", label: "Yes" },
  { id: "no", label: "No" },
];

/** A settled card's two lines: asked by `agent`, then withdrawn. */
const settledCardLinesOf = (
  agent: string,
  card: string,
  at: string
): string[] => [
  JSON.stringify({
    agent,
    ask: "Old ask",
    asker: "desk",
    at,
    context: "Made-up card.",
    deadline: deadlineOf(),
    id: card,
    kind: "asked",
    links: [],
    options: OPTIONS,
    question: "Old question?",
    recommended: "yes",
    schemaVersion: 3,
    title: "Old card",
  }).replace('"links":[]', '"links":[],"onSilence":null'),
  JSON.stringify({
    at,
    id: card,
    kind: "withdrawn",
    schemaVersion: 3,
    why: "old",
  }),
];

/** One closed assignment `i`'s events, ended turns and thread entries. */
const seedWork = (db: Database, agent: string, i: number, at: string): void => {
  const s = idOf("asg_", i);
  for (let j = 0; j < EVENTS_PER_ASSIGNMENT; j += 1) {
    seeding(db).run(
      "insert into event (assignment_id, event_id, name, payload, received_at, consumed_at) values (?, ?, 'message.received', '{}', ?, ?)",
      [s, `evt_${i}_${j}`, at, at]
    );
    const turn = seeding(db).run(
      "insert into turn (agent_id, assignment_id, session, cause, started_at, begun_at, ended_at, outcome, model, cost_usd) values (?, ?, ?, 'event', ?, ?, ?, 'waited', 'fake', 0.01)",
      [agent, s, `ses_${i}`, at, at, at]
    ).lastInsertRowid;
    seeding(db).run(
      "insert into thread_entry (asked_at, words, answer, turn_id, reactions) values (?, 'hi', 'ok', ?, ?)",
      [at, turn, j === 0 ? `[{"at":"${at}","by":"owner","with":"ok"}]` : "[]"]
    );
  }
};

/** One closed assignment `i` of an ended agent with its whole history; returns its settled cards' lines. */
const seedClosed = (db: Database, i: number, at: string): string[] => {
  const agent = i === 0 ? AGENT : idOf("agt_", i);
  const s = idOf("asg_", i);
  seeding(db).run(
    "insert into agent (id, brief, runtime, folder, status, created_at, ended_at) values (?, 'old', 'fake', '/', 'ended', ?, ?)",
    [agent, at, at]
  );
  seeding(db).run(
    "insert into assignment (id, agent_id, opened_at, opened_by, wait_until, notes_path, closed_at, outcome) values (?, ?, ?, 'desk', ?, '/n', ?, 'done')",
    [s, agent, at, at, at]
  );
  seedWork(db, agent, i, at);
  seeding(db).run(
    "insert into handed_work (entry_id, assignment_id, kind, handed_at) values (?, ?, 'lookup', ?)",
    [i + 1, s, at]
  );
  seeding(db).run(
    "insert into life_work_follow (id, what, entry, asked_at, told_at) values (?, 'x', ?, ?, ?)",
    [`lwf_${i}`, i + 1, at, at]
  );
  seeding(db).run(
    "insert into life_work_handoff (key, thread, handed_at) values (?, 't', ?)",
    [`lwh_${i}`, at]
  );
  return Array.from({ length: CARDS_PER_ASSIGNMENT }, (_, j) => {
    const card = `dec_${String(i * CARDS_PER_ASSIGNMENT + j).padStart(ID_DIGITS, "0")}`;
    recordRequestAssignment(db, card, s);
    return settledCardLinesOf(agent, card, at);
  }).flat();
};

/** `n` closed assignments of ended agents, each with consumed events, ended turns, settled cards and thread entries. */
const seedHistory = async (
  { agentService }: TestAgentService,
  n: number
): Promise<void> => {
  const at = clock().toISOString();
  const lines = agentService.db.transaction(() =>
    Array.from({ length: n }, (_, i) =>
      seedClosed(agentService.db, i, at)
    ).flat()
  )();
  await appendFile(DECISIONS, `${lines.join("\n")}\n`);
};

/** A fresh test agent service with an empty card log. */
const freshAgentService = async (): Promise<TestAgentService> => {
  await rm(DECISIONS, { force: true });
  return setup();
};

/** The same live work on any agent service: three agents, five queued events, two cards to gate. */
const seedLive = async (t: TestAgentService): Promise<void> => {
  const { agentService } = t;
  const live = Array.from({ length: LIVE_AGENTS }, () =>
    register(agentService, { brief: "live", folder: "/", runtime: "fake" })
  );
  queue(
    agentService.db,
    "message.received",
    Array.from({ length: EVENTS_PER_ASSIGNMENT }, (_, j) => ({
      assignment: asgOf(agentService, live[j % LIVE_AGENTS] ?? ""),
      eventId: `evt_live_${j}`,
      payload: {},
    }))
  );
  for (const [i, agent] of live.slice(0, LIVE_CARDS).entries()) {
    // biome-ignore lint/performance/noAwaitInLoops: one append at a time
    const card = await submitOwnerRequest("desk", {
      agent,
      ask: `Live ask ${i}`,
      context: "Made-up card.",
      deadline: deadlineOf(),
      options: OPTIONS,
      question: `Live question ${i}?`,
      recommended: "yes",
      title: `Live card ${i}`,
    });
    recordRequestAssignment(
      agentService.db,
      card.id,
      asgOf(agentService, agent)
    );
  }
};

/** Statements executed (a prepared statement reused counts each run). */
const executionsOf = (queries: readonly ExplainedQuery[]): number =>
  queries.reduce((n, q) => n + (q.runs ?? 0), 0);

const countOf = (db: Database, table: "turn" | "event"): number =>
  db.query<{ n: number }, []>(`select count(*) as n from ${table}`).get()?.n ??
  0;

/** A settling tick, then an unchanged one: what the unchanged one ran, and the card snapshots it rebuilt instead of reusing the last one. */
const unchangedTickOf = async (
  t: TestAgentService
): Promise<{ queries: ExplainedQuery[]; rebuilt: number }> => {
  await tick(t.agentService, true);
  const kept = decisionAsks.tickCardsOf(t.agentService.db);
  const snapshots = spyOn(decisionAsks, "tickCardsOf");
  const unchanged = await explainedOf(
    () => tick(t.agentService, false),
    "tick"
  );
  const rebuilt = snapshots.mock.results.filter((r) => r.value !== kept);
  snapshots.mockRestore();
  return { queries: unchanged, rebuilt: rebuilt.length };
};

const problemsOf = (
  queries: readonly ExplainedQuery[]
): ReturnType<typeof queryProblemsOf> =>
  queryProblemsOf(
    queries.filter((q) =>
      OWNED_ELSEWHERE.every((sql) => !q.sql.startsWith(sql))
    ),
    TICK_TABLES
  );

interface TickMeasure {
  executions: number;
  problems: ReturnType<typeof queryProblemsOf>;
  rebuilt: number;
  started: number;
}

/** The first poll tick over the seeded agent service store: what it ran and how many turns it started. */
const firstTickOf = async (
  t: TestAgentService
): Promise<{ queries: ExplainedQuery[]; started: number }> => {
  const turnsBefore = countOf(t.agentService.db, "turn");
  const queries = await explainedOf(() => tick(t.agentService, true), "tick");
  return { queries, started: countOf(t.agentService.db, "turn") - turnsBefore };
};

/** A poll tick on an agent service with `history` closed assignments: what it ran, how many turns it started, its plan problems. */
const measureTick = async (history: number): Promise<TickMeasure> => {
  const t = await freshAgentService();
  // No model: each gate call fails at once and delivers its card with no push.
  const model = spyOn(run, "begin").mockRejectedValue(new Error("no model"));
  try {
    await seedHistory(t, history);
    await seedLive(t);
    const { queries, started } = await firstTickOf(t);
    const unchanged = await unchangedTickOf(t);
    return {
      executions: executionsOf(queries),
      problems: problemsOf([...queries, ...unchanged.queries]),
      rebuilt: unchanged.rebuilt,
      started,
    };
  } finally {
    model.mockRestore();
    t.agentService.db.close();
  }
};

/** Statements a step that reads once per history row runs over `history` closed assignments. */
const perRowExecutionsOf = async (history: number): Promise<number> => {
  const t = await freshAgentService();
  try {
    await seedHistory(t, history);
    const queries = explainedOf(() => {
      const ids = t.agentService.db
        .query<{ id: string }, []>("select id from assignment")
        .all();
      const one = t.agentService.db.query(
        "select 1 from turn where assignment_id = ?"
      );
      for (const { id } of ids) {
        one.get(id);
      }
    }, "per-row");
    return executionsOf(queries);
  } finally {
    t.agentService.db.close();
  }
};

describe("desk-tick-budget-history-flat", () => {
  it(
    "a poll tick runs the same statements at 1x and 100x history, within budget, with no plan problem",
    async () => {
      const small = await measureTick(SMALL_HISTORY);
      const large = await measureTick(SMALL_HISTORY * HISTORY_SCALE);
      expect(large.executions).toBe(small.executions);
      expect(small.executions).toBeLessThanOrEqual(TICK_QUERY_BUDGET);
      expect(large.started).toBeLessThanOrEqual(STARTS_PER_TICK);
      expect(large.problems).toStrictEqual({});
      // An unchanged tick reuses the card snapshot.
      expect(large.rebuilt).toBe(0);
    },
    SLOW_TEST_MS
  );

  it("rejecting fixture: a step that reads once per history row is reported", async () => {
    expect(await perRowExecutionsOf(SMALL_HISTORY * SMALL_HISTORY)).not.toBe(
      await perRowExecutionsOf(SMALL_HISTORY)
    );
  });

  it("ticks keep every event row: 1,000 consumed events stay through 50 ticks", async () => {
    const t = await freshAgentService();
    try {
      await seedHistory(t, KEPT_EVENTS_HISTORY);
      const before = countOf(t.agentService.db, "event");
      for (let i = 0; i < KEPT_EVENTS_TICKS; i += 1) {
        // biome-ignore lint/performance/noAwaitInLoops: ticks run one at a time
        await tick(t.agentService, false);
      }
      expect(before).toBe(KEPT_EVENTS_HISTORY * EVENTS_PER_ASSIGNMENT);
      expect(countOf(t.agentService.db, "event")).toBe(before);
    } finally {
      t.agentService.db.close();
    }
  });
});

/** A live agent whose assignment has `turns` ended turns behind it. */
const seedLiveTurns = (t: TestAgentService, turns: number): void => {
  const agent = register(t.agentService, {
    brief: "live",
    folder: "/",
    runtime: "fake",
  });
  const at = clock().toISOString();
  t.agentService.db.transaction(() => {
    for (let i = 0; i < turns; i += 1) {
      seeding(t.agentService.db).run(
        "insert into turn (agent_id, assignment_id, session, cause, started_at, begun_at, ended_at, outcome, model, cost_usd) values (?, ?, 'ses_live', 'event', ?, ?, ?, 'waited', 'fake', 0.01)",
        [agent, asgOf(t.agentService, agent), at, at, at]
      );
    }
  })();
};

/** Rows an unchanged tick reads (every statement's rows, and records decoded) with a live assignment of `turns` ended turns. */
const liveTurnReadsOf = async (
  turns: number
): Promise<{ decoded: number; rows: number }> => {
  const t = await freshAgentService();
  const model = spyOn(run, "begin").mockRejectedValue(new Error("no model"));
  try {
    seedLiveTurns(t, turns);
    await tick(t.agentService, true);
    const count = await countReads(() => tick(t.agentService, false));
    return {
      decoded: count.decoded,
      rows: count.statements.reduce((n, s) => n + s.rows, 0),
    };
  } finally {
    model.mockRestore();
    t.agentService.db.close();
  }
};

describe("desk-tick-read-budget", () => {
  it(
    "an unchanged tick reads the same rows and records whether its live assignment has 10 or 1,000 turns behind it",
    async () => {
      const small = await liveTurnReadsOf(SMALL_HISTORY);
      const large = await liveTurnReadsOf(SMALL_HISTORY * HISTORY_SCALE);
      expect(large).toStrictEqual(small);
    },
    SLOW_TEST_MS
  );
});
