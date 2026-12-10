import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clock, HOUR, iso } from "../../core/clock";
import {
  agentWakesSince,
  droppedEventsSince,
  isEventHandedToAssignment,
  isEventHandedToTurn,
  seenEventIdsOf,
} from "../../desk-store/agent-reads";
// biome-ignore lint/performance/noNamespaceImport: test spies on batched lookup inputs
import * as decisionOwners from "../../desk-store/decision-owner-reads";
import {
  decisionOwnersOf,
  queuedEvents,
  selectQueuedEvents,
} from "../../desk-store/desk-read";
import {
  hasPendingEventMatching,
  reactedThreadEntriesOf,
} from "../../desk-store/thread-reads";
import { MESSAGE_RECEIVED } from "../../events/events";
import { DECISIONS } from "../../memory/decisions/agent-question-lines";
import { agentQuestionsNow } from "../../memory/decisions/agent-questions";
import { requestDecision } from "../../memory/decisions/decision-ask";
import { recordDelivered } from "../../memory/decisions/decision-delivery";
// biome-ignore lint/performance/noNamespaceImport: test stubs model run
import * as run from "../../memory/runs/run";
import {
  explainedOf,
  planProblemsOf,
} from "../../test-data/query-plan-fixture";
import {
  insertAgentRow,
  insertAssignmentRow,
  stopAgentRow,
} from "../store/agent-session-writes";
import { openDesk, queue, recordDecisionOwner } from "../store/desk-writes";
import { pollAnswers } from "./answer-poll";
import { assignmentDecisionsOf } from "./decision-asks";
import { gateDecisions } from "./gate";

// Regression case: desk-tick-card-work-budget
// Proves card-owner SQL work stays O(1) across historical card counts, gateDecisions filters
// `sent_back` cards before resolving owners, stopped agents keep open-assignment card ownership,
// and indexed reads over retained event/thread_entry history execute without table scans.

const dirs: string[] = [];

afterEach(() => {
  rmSync(DECISIONS, { force: true });
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) {
      rmSync(dir, { force: true, recursive: true });
    }
  }
});

function makeDesk() {
  const dir = mkdtempSync(join(tmpdir(), "life-card-budget-"));
  dirs.push(dir);
  const db = openDesk(join(dir, "d.sqlite"));
  const nowIso = clock().toISOString();
  const agent = { id: "agt_0123456789ab" };
  insertAgentRow(db, {
    brief: "Budget worker",
    createdAt: nowIso,
    effort: null,
    folder: join(dir, "agent"),
    id: agent.id,
    model: null,
    name: null,
    role: null,
    runtime: "claude",
  });
  const asg = { agent_id: agent.id, id: "asg_0123456789ab" };
  insertAssignmentRow(db, {
    agentId: agent.id,
    id: asg.id,
    matter: null,
    notesPath: join(dir, "NOTES.md"),
    openedAt: nowIso,
    openedBy: "desk",
    said: null,
    waitReason: "budget test",
  });
  return { agent, asg, db, desk: { db, runtimes: {} } };
}

async function seedCards(
  db: ReturnType<typeof openDesk>,
  agentId: string,
  assignmentId: string,
  count: number
) {
  const deadline = iso(clock().getTime() + 48 * HOUR);
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: sequential append-only decision log
    const card = await requestDecision("desk", {
      agent: agentId,
      ask: `Historical ask ${i}`,
      context: "Made-up historical card.",
      deadline,
      options: [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ],
      question: `Historical question ${i}?`,
      recommended: "yes",
      title: `Card ${i}`,
    });
    recordDecisionOwner(db, card.id, assignmentId);
    recordDelivered(card.id, {
      rules: ["already delivered"],
      verdict: i === 0 ? "send_back" : "deliver",
    });
    ids.push(card.id);
  }
  return ids;
}

test("desk-tick-card-work-budget: pollAnswers, gateDecisions, and assignmentDecisionsOf stay O(1) in SQL as history grows", async () => {
  async function measureFor(historyCount: number) {
    rmSync(DECISIONS, { force: true });
    const { agent, asg, db, desk } = makeDesk();
    try {
      await seedCards(db, agent.id, asg.id, historyCount);
      const pending = await requestDecision("desk", {
        agent: agent.id,
        ask: "Pending ask",
        context: "A pending card to gate.",
        deadline: iso(clock().getTime() + 48 * HOUR),
        options: [
          { id: "yes", label: "Yes" },
          { id: "no", label: "No" },
        ],
        question: "Pending question?",
        recommended: "yes",
        title: "Pending card",
      });
      recordDecisionOwner(db, pending.id, asg.id);

      const all = agentQuestionsNow();
      const pollQueries = explainedOf(() => pollAnswers(desk), "pollAnswers");
      const asgQueries = explainedOf(
        () => assignmentDecisionsOf(db, asg, all),
        "assignmentDecisionsOf"
      );
      const ownerQueries = explainedOf(
        () => decisionOwnersOf(db, all),
        "decisionOwnersOf"
      );

      const lookedUpCounts: number[] = [];
      const ownerSpy = spyOn(
        decisionOwners,
        "decisionAssignmentsOf"
      ).mockImplementation((_d, cards) => {
        lookedUpCounts.push(cards.length);
        return new Map(cards.map((c) => [c.id, asg.id]));
      });
      const failingRun = spyOn(run, "begin").mockRejectedValue(
        new Error("stubbed")
      );
      try {
        const gateQueries = await explainedOf(
          () => gateDecisions(desk),
          "gateDecisions"
        );
        return {
          asgCount: asgQueries.length,
          gateCount: gateQueries.length,
          lookedUpCounts,
          ownerCount: ownerQueries.length,
          pollCount: pollQueries.length,
        };
      } finally {
        ownerSpy.mockRestore();
        failingRun.mockRestore();
      }
    } finally {
      db.close();
    }
  }

  const small = await measureFor(5);
  const large = await measureFor(100);

  // SQL query counts remain constant regardless of 5 vs 100 historical cards.
  expect(large.pollCount).toBe(small.pollCount);
  expect(large.asgCount).toBe(small.asgCount);
  expect(large.ownerCount).toBe(small.ownerCount);
  expect(large.gateCount).toBe(small.gateCount);

  // gateDecisions filters `sent_back` BEFORE owner lookup: only 1 pending + 1 sent_back card are looked up, never all 100.
  expect(small.lookedUpCounts).toEqual([2]);
  expect(large.lookedUpCounts).toEqual([2]);
});

test("desk-tick-card-work-budget: decisionOwnersOf keeps stopped agents' open assignments", async () => {
  const { agent, asg, db } = makeDesk();
  try {
    const card = await requestDecision("desk", {
      agent: agent.id,
      ask: "Stopped agent card",
      context: "Agent stopped while assignment stayed open.",
      deadline: iso(clock().getTime() + 48 * HOUR),
      options: [
        { id: "ok", label: "OK" },
        { id: "stop", label: "Stop" },
      ],
      question: "Keep going?",
      recommended: "ok",
      title: "Stopped card",
    });
    recordDecisionOwner(db, card.id, asg.id);
    stopAgentRow(db, agent.id, clock().toISOString());

    const owners = decisionOwnersOf(db, agentQuestionsNow());
    expect(owners[card.id]).toEqual({ assignment: asg.id, holder: agent.id });
  } finally {
    db.close();
  }
});

test("desk-tick-card-work-budget: retained event history and thread reactions stay indexed with zero table scans", () => {
  const { asg, db } = makeDesk();
  try {
    const settled = Array.from({ length: 200 }, (_, i) => ({
      assignment: asg.id,
      eventId: `evt_old_${i}`,
      payload: { i },
    }));
    queue(db, MESSAGE_RECEIVED, settled);
    db.run(
      "update event set consumed_at = '2026-10-01T00:00:00.000Z' where assignment_id = ?",
      [asg.id]
    );
    queue(db, MESSAGE_RECEIVED, [
      { assignment: asg.id, eventId: "evt_pending_1", payload: { fresh: 1 } },
    ]);
    db.run(
      "insert into thread_entry (asked_at, words, answer, reactions) values ('2026-11-01T00:00:00.000Z', 'hi', 'ok', '[]')"
    );
    db.run(
      `insert into thread_entry (asked_at, words, answer, reactions) values ('2026-11-02T00:00:00.000Z', 'hi2', 'ok2', '[{"at":"2026-11-02T01:00:00.000Z","by":"owner","with":"👍"}]')`
    );

    const queries = explainedOf(() => {
      expect(queuedEvents(db, asg.id).map((e) => e.event_id)).toEqual([
        "evt_pending_1",
      ]);
      expect(selectQueuedEvents(db, asg.id).map((e) => e.eventId)).toEqual([
        "evt_pending_1",
      ]);
      expect(isEventHandedToTurn(db, "evt_old_10")).toBe(true);
      expect(isEventHandedToTurn(db, "evt_pending_1")).toBe(false);
      expect(seenEventIdsOf(db, ["evt_old_5", "evt_missing"])).toEqual(
        new Set(["evt_old_5"])
      );
      expect(isEventHandedToAssignment(db, "evt_old_5", asg.id)).toBe(true);
      expect(
        agentWakesSince(db, "2026-11-01T00:00:00.000Z").length
      ).toBeGreaterThanOrEqual(1);
      expect(
        hasPendingEventMatching(db, "evt_pending_1", "evt_pending_1.*")
      ).toBe(true);
      expect(droppedEventsSince(db, asg.id, "2026-10-01T00:00:00.000Z")).toBe(
        0
      );
      expect(reactedThreadEntriesOf(db)).toHaveLength(1);
    }, "indexedReads");

    const problems = queries.flatMap((q) =>
      planProblemsOf(q, ["event", "turn", "session", "thread_entry"])
    );
    expect(problems).toEqual([]);
  } finally {
    db.close();
  }
});
