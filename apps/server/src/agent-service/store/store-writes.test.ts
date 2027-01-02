import { Database } from "bun:sqlite";
import { describe, expect, it, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  agentOf,
  assignmentOf,
  filtersOf,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { matterWorkOf } from "../../agent-service-reads/move-read";
import {
  openAgentServiceStore,
  saveCursor,
  writeWait,
  writing,
} from "./agent-service-writes";
import {
  addAgent,
  addAssignment,
  switchAgentSession,
} from "./agent-session-writes";
import { markAssignmentDueNow } from "./assignment-store-writes";
import { claimTurn, rollbackUnbegunTurn } from "./turn-writes";

const OPTIONS = JSON.stringify([{ id: "effort", value: "high" }]);

const openMemoryAgentService = () => {
  const db = new Database(":memory:");
  db.run(SCHEMA);
  return db;
};

test("case agent-service-store-sql-ownership-core: switchAgentSession keeps agent and session in sync", () => {
  const db = openMemoryAgentService();
  try {
    const at = "2026-12-10T01:00:00.000Z";
    addAgent(db, {
      brief: "Worker",
      createdAt: at,
      folder: "/tmp/agt_1",
      id: "agt_1",
      model: "opus",
      name: null,
      options: OPTIONS,
      role: null,
      runtime: "claude",
    });
    addAssignment(db, {
      agentId: "agt_1",
      id: "asg_1",
      matter: "matter_1",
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
    expect(matterWorkOf(db, "matter_1")?.session).toBe("ses_old");

    switchAgentSession(db, {
      agentId: "agt_1",
      at: "2026-12-10T02:00:00.000Z",
      model: "opus",
      options: OPTIONS,
      reusable: null,
      runtime: "studio",
    });
    expect(agentOf(db, "agt_1")).toMatchObject({
      model: "opus",
      options: OPTIONS,
      runtime: "studio",
      session: null,
    });
    expect(matterWorkOf(db, "matter_1")?.session).toBeNull();
    expect(
      db
        .query<{ why_ended: string | null }, []>(
          "select why_ended from session where ref = 'ses_old'"
        )
        .get()?.why_ended
    ).toBe("runtime");
  } finally {
    db.close();
  }
});

test("case agent-service-store-sql-ownership-core: markAssignmentDueNow preserves wait_events and rollbackUnbegunTurn cleans up atomically", () => {
  const db = openMemoryAgentService();
  try {
    const at = "2026-12-10T01:00:00.000Z";
    addAgent(db, {
      brief: "Worker",
      createdAt: at,
      folder: "/tmp/agt_2",
      id: "agt_2",
      model: null,
      name: null,
      options: null,
      role: null,
      runtime: "pi",
    });
    addAssignment(db, {
      agentId: "agt_2",
      id: "asg_2",
      matter: null,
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
    if (!updated) {
      throw new Error("missing updated assignment");
    }
    expect(updated.wait_reason).toBe("resumed");
    expect(updated.wait_is_default).toBe(0);
    expect(filtersOf(updated)).toEqual([{ text_matches: "confirm" }]);

    db.run(
      "insert into thread_entry (id, asked_at, words, told) values (1, ?, 'hi', '[\"dec_1\"]')",
      [at]
    );
    const turnId = claimTurn(db, {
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
    expect(rollbackUnbegunTurn(db, turnId)).toBe(true);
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

const queryOnlyOf = (db: Database): unknown =>
  db.query("pragma query_only").values()[0]?.[0];

/** What `run` throws, or "" for nothing. */
const thrownBy = (run: () => unknown): string => {
  try {
    run();
    return "";
  } catch (error) {
    return String(error);
  }
};

/** A transition that throws, and one that returns a promise: what each throws, each rolled back. */
const refusedTransitions = (db: Database): string[] => [
  thrownBy(() =>
    writing(db, (): never => {
      saveCursor(db, "half", "4");
      throw new Error("test: failed transition");
    })
  ),
  thrownBy(() =>
    writing(db, async (): Promise<void> => {
      saveCursor(db, "later", "5");
      await Promise.resolve();
    })
  ),
];

describe("the agent service store's handle", () => {
  it("case desk-store-query-only-outside-writes: the opened store refuses a write outside the store's writes; its transitions write, in a caller's transaction too", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-store-writes-"));
    const db = openAgentServiceStore(join(dir, "agent-service.sqlite"));
    expect(() =>
      db.run("insert into cursor (name, value) values ('stray', 'x')")
    ).toThrow("attempt to write a readonly database");
    saveCursor(db, "own", "1");
    db.transaction((): void => {
      saveCursor(db, "inside", "2");
      writing(db, (): void => {
        saveCursor(db, "nested", "3");
      });
    })();
    const afterTransitions = queryOnlyOf(db);
    expect({
      refused: refusedTransitions(db),
      afterRefused: queryOnlyOf(db),
      afterTransitions,
      names: db.query("select name from cursor order by name").all(),
    }).toStrictEqual({
      afterRefused: 1,
      afterTransitions: 1,
      refused: [
        "Error: test: failed transition",
        "Error: a store write runs synchronously",
      ],
      names: [{ name: "inside" }, { name: "nested" }, { name: "own" }],
    });
    db.close();
    await rm(dir, { force: true, recursive: true });
  });
});
