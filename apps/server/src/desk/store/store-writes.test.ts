import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  agentOf,
  assignmentOf,
  filtersOf,
  turnOf,
} from "../../desk-store/desk-read";
import { SCHEMA } from "../../desk-store/desk-schema";
import {
  insertAgentRow,
  insertAssignmentRow,
  recordRuntimeFallback,
  switchAgentSession,
} from "./agent-session-writes";
import {
  markAssignmentDueNow,
  upsertMatterWork,
  writeWait,
} from "./desk-writes";
import { claimTurnRow, rollbackUnbegunTurnRows } from "./turn-writes";

const openMemoryDesk = () => {
  const db = new Database(":memory:");
  db.run(SCHEMA);
  return db;
};

test("case desk-store-sql-ownership-core: switchAgentSession keeps agent, session and matter_work.session in sync", () => {
  const db = openMemoryDesk();
  try {
    const at = "2026-12-10T01:00:00.000Z";
    insertAgentRow(db, {
      brief: "Worker",
      createdAt: at,
      effort: "high",
      folder: "/tmp/agt_1",
      id: "agt_1",
      model: "opus",
      name: null,
      role: null,
      runtime: "claude",
    });
    insertAssignmentRow(db, {
      agentId: "agt_1",
      id: "asg_1",
      matter: "matter_1",
      notesPath: "/tmp/notes.md",
      openedAt: at,
      openedBy: "owner",
      said: null,
      waitReason: "start",
    });
    db.run(
      "insert into session (agent_id, runtime, ref, link, started_at) values ('agt_1', 'claude', 'ses_old', 'link_old', ?)",
      [at]
    );
    db.run(
      "update agent set session = 'ses_old', link = 'link_old' where id = 'agt_1'"
    );
    upsertMatterWork(db, {
      agentId: "agt_1",
      lease: "idle",
      matterId: "matter_1",
      session: "ses_old",
    });
    recordRuntimeFallback(
      db,
      { effort: "high", id: "agt_1", model: "opus", runtime: "claude" },
      "pi",
      at
    );
    expect(
      db
        .query<{ session: string | null }, []>(
          "select session from matter_work where matter_id = 'matter_1'"
        )
        .get()?.session
    ).toBeNull();

    switchAgentSession(db, {
      agentId: "agt_1",
      at: "2026-12-10T02:00:00.000Z",
      effort: "high",
      model: "opus",
      parkedAs: "fallback",
      reusable: null,
      runtime: "claude",
    });
    expect(agentOf(db, "agt_1")).toMatchObject({
      effort: "high",
      model: "opus",
      runtime: "claude",
      session: null,
    });
    expect(
      db
        .query<{ why_ended: string | null }, []>(
          "select why_ended from session where ref = 'ses_old'"
        )
        .get()?.why_ended
    ).toBe("fallback");
    expect(
      db
        .query<{ n: number }, []>(
          "select count(*) as n from runtime_fallback where agent_id = 'agt_1'"
        )
        .get()?.n
    ).toBe(0);
  } finally {
    db.close();
  }
});

test("case desk-store-sql-ownership-core: markAssignmentDueNow preserves wait_events and rollbackUnbegunTurnRows cleans up atomically", () => {
  const db = openMemoryDesk();
  try {
    const at = "2026-12-10T01:00:00.000Z";
    insertAgentRow(db, {
      brief: "Worker",
      createdAt: at,
      effort: null,
      folder: "/tmp/agt_2",
      id: "agt_2",
      model: null,
      name: null,
      role: null,
      runtime: "pi",
    });
    insertAssignmentRow(db, {
      agentId: "agt_2",
      id: "asg_2",
      matter: null,
      notesPath: "/tmp/notes2.md",
      openedAt: at,
      openedBy: "owner",
      said: null,
      waitReason: "start",
    });
    writeWait(
      db,
      "asg_2",
      {
        events: [{ text_matches: "confirm" }],
        reason: "waiting",
        until: "2026-12-12T00:00:00.000Z",
      },
      true
    );
    markAssignmentDueNow(db, "asg_2", "resumed");
    const updated = assignmentOf(db, "asg_2");
    expect(updated?.wait_reason).toBe("resumed");
    expect(updated?.wait_is_default).toBe(0);
    expect(filtersOf(updated as NonNullable<typeof updated>)).toEqual([
      { text_matches: "confirm" },
    ]);

    db.run(
      "insert into thread_entry (id, asked_at, words, told) values (1, ?, 'hi', '[\"dec_1\"]')",
      [at]
    );
    const turnId = claimTurnRow(db, {
      agentId: "agt_2",
      assignmentId: "asg_2",
      cause: "main_ask",
      model: "pi:default",
      move: null,
      session: null,
      startedAt: at,
      threadEntryId: 1,
    });
    expect(turnOf(db, turnId)).toBeTruthy();
    expect(rollbackUnbegunTurnRows(db, turnId)).toBe(true);
    expect(turnOf(db, turnId)).toBeNull();
    expect(
      db
        .query<{ told: string; turn_id: number | null }, []>(
          "select turn_id, told from thread_entry where id = 1"
        )
        .get()
    ).toEqual({ told: "[]", turn_id: null });
  } finally {
    db.close();
  }
});
