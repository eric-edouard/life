import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { actTurnsOf, agentChangesOf } from "../desk-store/agent-reads";
// biome-ignore lint/performance/noNamespaceImport: exercise the parameterized read-only store exports.
import * as reads from "../desk-store/desk-read";
import { SCHEMA } from "../desk-store/desk-schema";
// biome-ignore lint/performance/noNamespaceImport: exercise the parameterized read-only store exports.
import * as turns from "../desk-store/desk-turn-reads";
// biome-ignore lint/performance/noNamespaceImport: exercise the parameterized read-only store exports.
import * as threads from "../desk-store/thread-reads";
import { queryProblemsOf, queryReads } from "../test-data/query-plan-fixture";

const BASELINE: Record<string, number> = {
  "assignmentTurnsOf: SCAN session": 1,
  "estimateOf: CORRELATED SCALAR SUBQUERY 1": 1,
  "estimateOf: CORRELATED SCALAR SUBQUERY 2": 1,
  "handedOutActive: CORRELATED SCALAR SUBQUERY 1": 1,
  "handedOutActive: CORRELATED SCALAR SUBQUERY 2": 1,
  "handedWorkOfEntry: CORRELATED SCALAR SUBQUERY 1": 1,
  "handedWorkOfEntry: CORRELATED SCALAR SUBQUERY 2": 1,
  "handedWorkOfEntry: CORRELATED SCALAR SUBQUERY 3": 1,
  "matterDirectTurnsOf: SCAN session": 1,
  "sessionTurnsOf: CORRELATED SCALAR SUBQUERY 2": 1,
  "sessionTurnsOf: SCAN s": 1,
  "sessionTurnsOf: SCAN session": 1,
  "turnsEndedIn: SCAN session": 1,
  "undeletedThreadEntriesOf: SCAN thread_entry": 1,
};

test("architecture-query-plan-ratchet: desk queries run on its in-memory schema", () => {
  const db = new Database(":memory:");
  db.run(SCHEMA);
  try {
    const { read, queries } = queryReads();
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
    read("handedOutActive", () => reads.handedOutActive(db));
    read("handOutsSince", () => reads.handOutsSince(db, "2026-12-01"));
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
    read("assignmentTurnsOf", () => turns.assignmentTurnsOf(db, "assignment"));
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
    read("undeletedThreadEntriesOf", () =>
      threads.undeletedThreadEntriesOf(db)
    );
    read("latestAskedAtOf", () => threads.latestAskedAtOf(db));
    read("toldOnMatterOf", () => threads.toldOnMatterOf(db, "matter"));
    read("actTurnsOf", () =>
      actTurnsOf(db, [{ at: "2026-12-01T00:00:00.000Z", session: "s1" }])
    );
    read("agentChangesOf", () => agentChangesOf(db, ["entry_0123456789ab"]));
    expect(
      queryProblemsOf(queries, ["event", "turn", "session", "thread_entry"])
    ).toEqual(BASELINE);
  } finally {
    db.close();
  }
});
