import type { Database } from "bun:sqlite";
import { describe, expect, it, spyOn } from "bun:test";
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  droppedEventsSince,
  isEventHandedToAssignment,
  isEventHandedToTurn,
  seenEventIdsOf,
} from "../../agent-service-reads/agent-reads";
import {
  assignmentOf,
  readCursor,
  requestOwnersOf,
} from "../../agent-service-reads/agent-service-read";
import {
  hasPendingEventMatching,
  reactedThreadEntriesSince,
} from "../../agent-service-reads/thread-activity-reads";
import {
  queuedEvents,
  selectQueuedEvents,
} from "../../agent-service-reads/turn-event-reads";
import { clock, HOUR, iso } from "../../core/clock";
import { MESSAGE_RECEIVED, SENT_BACK } from "../../events/events";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { recordDelivered } from "../../memory/owner-requests/record-delivered";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import * as run from "../../memory/runs/run";
import {
  explainedOf,
  planProblemsOf,
} from "../../test-data/query-plan-fixture";
import { queue } from "../store/agent-event-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { stopAgent } from "../store/agent-session-writes";
import { seeding } from "../test-support/test-agent-service";
import { pollAnswers } from "./answer-poll";
import { checkPendingOwnerRequests } from "./gate";
import { spendingGateOf } from "./spending-stop";

// Regression case: agent-service-tick-card-work-budget
// Proves a tick's card work runs the same statements across history (cards and closed assignments), the gate's
// sent-back cursor never passes a card whose owner does not resolve (desk-sent-back-cursor-never-skips), a repeated
// spending check reads once, stopped agents keep open-assignment card ownership, and indexed reads over retained
// event/thread_entry history execute without table scans.

const FEW_CARDS = 5;
const MANY_CARDS = 1000;
const CLOSED_ASSIGNMENTS = 200;
const PER_CARD_CARDS = 50;
/** A turn the spending gate checks: an event's, not his answer. */
const EVENT_TURN = { cause: "event", isHisAnswer: false };
const RETAINED_EVENTS = 200;
const DEADLINE_HOURS = 48;
const ID_DIGITS = 12;
const HEX = 16;
const OPTIONS = [
  { id: "yes", label: "Yes" },
  { id: "no", label: "No" },
];
const SENT_BACK_CURSOR = "gate:sent_back";
const STORE_READ = /\bfrom (?:turn|spending_stop_request)\b/u;

const deadlineOf = (): string => iso(clock().getTime() + DEADLINE_HOURS * HOUR);

/** An active agent `id` with open assignment `assignment`, written as rows. */
const insertWorker = (
  db: Database,
  id: string,
  assignment: string,
  folder: string
): void => {
  const at = clock().toISOString();
  seeding(db).run(
    "insert into agent (id, brief, runtime, folder, status, created_at) values (?, 'Budget worker', 'claude', ?, 'active', ?)",
    [id, folder, at]
  );
  seeding(db).run(
    "insert into assignment (id, agent_id, opened_at, opened_by, wait_until, wait_reason) values (?, ?, ?, 'agent_service', ?, 'budget test')",
    [assignment, id, at, at]
  );
};

interface MadeAgentService {
  agent: { id: string };
  agentService: { db: Database; runtimes: Record<string, never> };
  asg: { id: string };
  db: Database;
  /** Closes the agent service and removes its folder and the card log. */
  done: () => Promise<void>;
}

const makeAgentService = async (): Promise<MadeAgentService> => {
  await rm(OWNER_REQUESTS, { force: true });
  const dir = await mkdtemp(join(tmpdir(), "life-card-budget-"));
  const db = openAgentServiceStore(join(dir, "d.sqlite"));
  const agent = { id: "agt_0123456789ab" };
  const asg = { id: "asg_0123456789ab" };
  insertWorker(db, agent.id, asg.id, dir);
  const done = async (): Promise<void> => {
    db.close();
    await rm(dir, { force: true, recursive: true });
    await rm(OWNER_REQUESTS, { force: true });
  };
  return { agent, asg, db, agentService: { db, runtimes: {} }, done };
};

/** A settled card's two lines: asked by `agentId`, then withdrawn. */
const settledCardLinesOf = (agentId: string, id: string, i: number): string => {
  const at = clock().toISOString();
  return [
    JSON.stringify({
      agent: agentId,
      ask: `Historical ask ${i}`,
      asker: "agent_service",
      at,
      context: "Made-up historical card.",
      deadline: deadlineOf(),
      id,
      kind: "asked",
      links: [],
      options: OPTIONS,
      question: `Historical question ${i}?`,
      recommended: "yes",
      schemaVersion: 3,
      title: `Card ${i}`,
    }).replace('"links":[]', '"links":[],"onSilence":null'),
    JSON.stringify({ at, id, kind: "withdrawn", schemaVersion: 3, why: "old" }),
  ].join("\n");
};

/** `count` settled cards of made-up assignment `assignmentId`, written as their lines (asked, then withdrawn) and owned. */
const seedSettledCards = async (
  _db: Database,
  agentId: string,
  _assignmentId: string,
  count: number
): Promise<void> => {
  const lines = Array.from({ length: count }, (_, i) => {
    const id = `dec_${i.toString(HEX).padStart(ID_DIGITS, "0")}`;
    return settledCardLinesOf(agentId, id, i);
  });
  await appendFile(OWNER_REQUESTS, lines.map((l) => `${l}\n`).join(""));
};

/** `count` closed assignments of ended made-up agents. */
const seedClosedAssignments = (db: Database, count: number): void => {
  const at = clock().toISOString();
  for (let i = 0; i < count; i += 1) {
    const agent = `agt_c${String(i).padStart(ID_DIGITS - 1, "0")}`;
    const s = `asg_c${String(i).padStart(ID_DIGITS - 1, "0")}`;
    seeding(db).run(
      "insert into agent (id, brief, runtime, folder, status, created_at, ended_at) values (?, 'old', 'claude', '/', 'ended', ?, ?)",
      [agent, at, at]
    );
    seeding(db).run(
      "insert into assignment (id, agent_id, opened_at, opened_by, wait_until, closed_at) values (?, ?, ?, 'agent_service', ?, ?)",
      [s, agent, at, at, at]
    );
    seeding(db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome) values (?, ?, 'event', ?, ?, ?, 'waited')",
      [agent, s, at, at, at]
    );
  }
};

const pendingCard = (agent: string): ReturnType<typeof submitOwnerRequest> =>
  submitOwnerRequest("agent_service", {
    agent,
    ask: "Pending ask",
    context: "A pending card to gate.",
    deadline: deadlineOf(),
    options: OPTIONS,
    question: "Pending question?",
    recommended: "yes",
    title: "Pending card",
  });

/** Statements executed inside `work` (a prepared statement reused counts each run). */
const executionsOf = async (work: () => Promise<void>): Promise<number> =>
  (await explainedOf(work)).reduce((n, q) => n + (q.runs ?? 0), 0);

/** The card work of one tick (answers, gate, automatic assignment's closes) on an agent service with `cards` settled cards and `closed` closed assignments, in statements. */
const cardWorkFor = async (
  cards: number,
  closed: number,
  extra?: (db: Database) => void
): Promise<number> => {
  const { agent, asg, db, agentService, done } = await makeAgentService();
  const failingRun = spyOn(run, "begin").mockRejectedValue(
    new Error("stubbed")
  );
  try {
    seedClosedAssignments(db, closed);
    await seedSettledCards(db, agent.id, asg.id, cards);
    await pendingCard(agent.id);
    return await executionsOf(async () => {
      await pollAnswers(agentService);
      await checkPendingOwnerRequests(agentService);
      extra?.(db);
    });
  } finally {
    failingRun.mockRestore();
    await done();
  }
};

/** A query per settled card, the shape the budget rejects. */
const perCard = (db: Database): void => {
  const one = db.query("select 1 from assignment where id = ?");
  for (const d of agentQuestionsNow()) {
    one.get(d.assignment ?? d.id);
  }
};

/** Retained history on `asg`: 200 consumed events, one pending, and two thread entries (one reacted). */
const seedRetained = (db: Database, asg: string): void => {
  queue(
    db,
    MESSAGE_RECEIVED,
    Array.from({ length: RETAINED_EVENTS }, (_, i) => ({
      assignment: asg,
      eventId: `evt_old_${i}`,
      payload: { i },
    }))
  );
  seeding(db).run(
    "update event set consumed_at = '2026-10-01T00:00:00.000Z' where assignment_id = ?",
    [asg]
  );
  queue(db, MESSAGE_RECEIVED, [
    { assignment: asg, eventId: "evt_pending_1", payload: { fresh: 1 } },
  ]);
  seeding(db).run(
    "insert into thread_entry (asked_at, words, answer, reactions) values ('2026-11-01T00:00:00.000Z', 'hi', 'ok', '[]')"
  );
  seeding(db).run(
    `insert into thread_entry (asked_at, words, answer, reactions) values ('2026-11-02T00:00:00.000Z', 'hi2', 'ok2', '[{"at":"2026-11-02T01:00:00.000Z","by":"owner","with":"👍"}]')`
  );
};

/** The indexed reads over retained history, each read's answer. */
const readRetained = (db: Database, asg: string): unknown[] => [
  queuedEvents(db, asg).map((e) => e.event_id),
  selectQueuedEvents(db, asg).map((e) => e.eventId),
  isEventHandedToTurn(db, "evt_old_10"),
  isEventHandedToTurn(db, "evt_pending_1"),
  seenEventIdsOf(db, ["evt_old_5", "evt_missing"]),
  isEventHandedToAssignment(db, "evt_old_5", asg),
  hasPendingEventMatching(db, "evt_pending_1", "evt_pending_1.*"),
  droppedEventsSince(db, asg, "2026-10-01T00:00:00.000Z"),
  reactedThreadEntriesSince(db, 0).length,
];
const RETAINED_ANSWERS = [
  ["evt_pending_1"],
  ["evt_pending_1"],
  true,
  false,
  new Set(["evt_old_5"]),
  true,
  true,
  0,
  1,
];

/** A card of `orphan`, an agent with no assignment yet, delivered with a send-back verdict, then a gate pass. */
const sendBackOrphanCard = async (
  agentService: MadeAgentService["agentService"],
  orphan: string
): Promise<string> => {
  const card = await pendingCard(orphan);
  recordDelivered(card.id, {
    note: "Say what it rests on.",
    rules: ["sent back once"],
    verdict: "send_back",
  });
  await checkPendingOwnerRequests(agentService);
  return card.id;
};

describe("agent-service-tick-card-work-budget", () => {
  it("a tick's card work runs the same statements with 5 or 1,000 history cards, and 1 or 200 closed assignments", async () => {
    expect(await cardWorkFor(MANY_CARDS, 1)).toBe(
      await cardWorkFor(FEW_CARDS, 1)
    );
    expect(await cardWorkFor(FEW_CARDS, CLOSED_ASSIGNMENTS)).toBe(
      await cardWorkFor(FEW_CARDS, 1)
    );
  });

  it("rejecting fixture: a per-card query injected into the work makes the counts differ", async () => {
    expect(await cardWorkFor(PER_CARD_CARDS, 1, perCard)).not.toBe(
      await cardWorkFor(FEW_CARDS, 1, perCard)
    );
  });

  it("a repeated spending check with no new turn runs one store query", async () => {
    const { asg, db, done } = await makeAgentService();
    try {
      seedClosedAssignments(db, 1);
      const s = assignmentOf(db, asg.id);
      if (!s) {
        throw new Error("no assignment");
      }
      spendingGateOf(db, s, EVENT_TURN);
      expect(
        explainedOf(() => spendingGateOf(db, s, EVENT_TURN)).filter((q) =>
          STORE_READ.test(q.sql)
        )
      ).toHaveLength(1);
    } finally {
      await done();
    }
  });
});

describe("agent-service-tick-card-work-budget: reads", () => {
  it("requestOwnersOf keeps stopped agents' open assignments", async () => {
    const { agent, asg, db, done } = await makeAgentService();
    try {
      const card = await submitOwnerRequest(
        "agent_service",
        {
          agent: agent.id,
          ask: "Stopped agent card",
          context: "Agent stopped while assignment stayed open.",
          deadline: deadlineOf(),
          options: [
            { id: "ok", label: "OK" },
            { id: "stop", label: "Stop" },
          ],
          question: "Keep going?",
          recommended: "ok",
          title: "Stopped card",
        },
        undefined,
        undefined,
        {
          claim: (_on, _matter, _id, _merging, write) =>
            write({ assignment: asg.id }),
        }
      );
      stopAgent(db, agent.id, clock().toISOString());
      const owners = requestOwnersOf(db, agentQuestionsNow());
      expect(owners[card.id]).toStrictEqual({
        assignment: asg.id,
        holder: agent.id,
      });
    } finally {
      await done();
    }
  });

  it("retained event history and thread reactions stay indexed with zero table scans", async () => {
    const { asg, db, done } = await makeAgentService();
    try {
      seedRetained(db, asg.id);
      let answers: unknown[] = [];
      const queries = explainedOf(() => {
        answers = readRetained(db, asg.id);
      }, "indexedReads");
      expect(answers).toStrictEqual(RETAINED_ANSWERS);
      expect(
        queries.flatMap((q) =>
          planProblemsOf(q, ["event", "turn", "session", "thread_entry"])
        )
      ).toStrictEqual([]);
    } finally {
      await done();
    }
  });
});

const ORPHAN = "agt_00000000000f";
const LATE = "asg_00000000000f";

describe("desk-sent-back-cursor-never-skips", () => {
  it("a held cursor cannot requeue a sent-back request after its event name changes", async () => {
    const { db, agentService, agent, asg, done } = await makeAgentService();
    try {
      await sendBackOrphanCard(agentService, ORPHAN);
      const eventId = `${await sendBackOrphanCard(agentService, agent.id)}.decision.sent_back`;
      expect([
        readCursor(db, SENT_BACK_CURSOR) === null,
        queuedEvents(db, asg.id).map((e) => e.event_id),
      ]).toStrictEqual([true, [eventId]]);
      insertWorker(db, ORPHAN, LATE, "/");
      await checkPendingOwnerRequests(agentService);
      expect(
        queuedEvents(db, asg.id).map((e) => [e.name, e.event_id])
      ).toStrictEqual([[SENT_BACK, eventId]]);
      expect(readCursor(db, SENT_BACK_CURSOR)).not.toBeNull();
    } finally {
      await done();
    }
  });

  it("a sent-back card whose owner does not resolve keeps the cursor before it, and is queued once it does", async () => {
    const { db, agentService, done } = await makeAgentService();
    try {
      // An agent with no assignment yet: its card's owner resolves to none.
      const card = await sendBackOrphanCard(agentService, ORPHAN);
      expect(readCursor(db, SENT_BACK_CURSOR)).toBeNull();
      // Its assignment comes (its agent's first): the next tick queues the card and only then passes it.
      insertWorker(db, ORPHAN, LATE, "/");
      await checkPendingOwnerRequests(agentService);
      expect({
        hasPassed: readCursor(db, SENT_BACK_CURSOR) !== null,
        queued: queuedEvents(db, LATE).map((e) => e.event_id),
      }).toStrictEqual({
        hasPassed: true,
        queued: [`${card}.decision.sent_back`],
      });
      await checkPendingOwnerRequests(agentService);
      expect(queuedEvents(db, LATE)).toHaveLength(1);
    } finally {
      await done();
    }
  });
});
