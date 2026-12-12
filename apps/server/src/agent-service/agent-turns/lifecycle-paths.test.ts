import { describe, expect, it } from "bun:test";
import type {
  AgentRow,
  AssignmentRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  currentAssignmentOf,
} from "../../agent-service-reads/agent-service-read";
import { endAssignment, register } from "../assignments/assignment-writes";
import type { AgentService } from "../store/agent-service-writes";
import { writeWait, writing } from "../store/agent-service-writes";
import { stopAgent } from "../store/agent-session-writes";
import { setup } from "../test-support/test-desk";
import { endTurnsCutByRestart, reconcileDesk } from "./recover-agent-turns";
import { claimAgentTurn } from "./run-agent-turn";
import { markTurnBegun, settleAgentTurn } from "./settle-agent-turn";

// Every lifecycle transition of the desk from each start state it may meet: from a legal one it moves, from any other
// it refuses and changes no row of the store. Made-up agents.

const DESK_TABLES: readonly string[] = [
  "agent",
  "assignment",
  "event",
  "turn",
  "turn_input",
  "matter_work",
  "thread_entry",
];

/** Every row of the desk's lifecycle tables, to prove a refused transition changed none. */
const rowsOf = (desk: AgentService): string =>
  JSON.stringify(
    DESK_TABLES.map((t: string): unknown[] =>
      desk.db.query(`select * from ${t} order by rowid`).all()
    )
  );

/** A desk, a made-up agent and its assignment, and the turn a start state claimed (0: none). */
interface At {
  a: AgentRow;
  desk: AgentService;
  s: AssignmentRow;
  turn: number;
}

const anAgent = (): At => {
  const { desk } = setup();
  const id = register(desk, { brief: "Test lifecycle", runtime: "fake" });
  const a = agentOf(desk.db, id);
  const s = currentAssignmentOf(desk.db, id);
  if (!(a && s)) {
    throw new Error("Test: missing agent");
  }
  return { a, desk, s, turn: 0 };
};

/** Claims a turn of `at`'s agent on its assignment: its id, or 0 when refused. */
const claimOn = ({ a, desk, s }: At): number =>
  claimAgentTurn(desk.db, {
    agent: a,
    assignmentId: s.id,
    cause: "event",
    selectedEvents: [],
  }) ?? 0;

const START: Record<string, (at: At) => Promise<number> | number> = {
  "agent ended": async (at: At): Promise<number> => {
    await endAssignment(at.desk, at.s, "done");
    return 0;
  },
  "agent stopped": (at: At): number => {
    writing(at.desk.db, (): number =>
      stopAgent(at.desk.db, at.a.id, "2026-12-01T00:00:00Z")
    );
    return 0;
  },
  "assignment closed": async (at: At): Promise<number> => {
    await endAssignment(at.desk, at.s, "done");
    return 0;
  },
  "turn open": claimOn,
  "turn settled": async (at: At): Promise<number> => {
    const turn = claimOn(at);
    await settleAgentTurn(at.desk, turn, { ok: false, why: "Test: ended" });
    return turn;
  },
};

/** Each transition: true when it moved, false when it refused. */
const TRANSITIONS: Record<string, (at: At) => Promise<boolean> | boolean> = {
  begin: (at: At): boolean => markTurnBegun(at.desk.db, at.turn),
  claim: (at: At): boolean => claimOn(at) > 0,
  settle: async (at: At): Promise<boolean> => {
    await settleAgentTurn(at.desk, at.turn, { ok: true });
    return false;
  },
  stop: (at: At): boolean =>
    writing(
      at.desk.db,
      (): boolean => stopAgent(at.desk.db, at.a.id, "2026-12-02T00:00:00Z") > 0
    ),
  wait: (at: At): boolean =>
    writing(
      at.desk.db,
      (): boolean =>
        writeWait(
          at.desk.db,
          at.s.id,
          { events: [], reason: "Test", until: "2026-12-09T00:00:00Z" },
          false
        ).changes > 0
    ),
};

/** Each transition and the start states it must refuse. */
const REFUSED: [string, string[]][] = [
  ["begin", ["agent ended", "agent stopped", "turn settled"]],
  ["claim", ["agent ended", "agent stopped", "assignment closed", "turn open"]],
  ["settle", ["agent ended", "agent stopped", "turn settled"]],
  ["stop", ["agent ended", "agent stopped"]],
  ["wait", ["agent ended", "assignment closed"]],
];

/** `name` tried from `start`: whether it moved, and whether the store's rows stayed as they were. */
const tryFrom = async (
  name: string,
  start: string
): Promise<{ isUnchanged: boolean; moved: boolean | undefined }> => {
  const at = anAgent();
  at.turn = (await START[start]?.(at)) ?? 0;
  const before = rowsOf(at.desk);
  const moved = await TRANSITIONS[name]?.(at);
  return { isUnchanged: rowsOf(at.desk) === before, moved };
};

/** Runs recovery, the helper's reconciliation and the end of `at`'s assignment, as a restart and its tick would. */
const recoverAndEnd = async (at: At): Promise<string> => {
  endTurnsCutByRestart(at.desk);
  await reconcileDesk(at.desk);
  await endAssignment(at.desk, at.s, "done");
  return rowsOf(at.desk);
};

describe("desk-lifecycle-matrix", () => {
  for (const [name, starts] of REFUSED) {
    for (const start of starts) {
      it(`desk-lifecycle-matrix: ${name} from "${start}" refuses and changes no row`, async () => {
        expect(await tryFrom(name, start)).toStrictEqual({
          isUnchanged: true,
          moved: false,
        });
      });
    }
  }

  it("desk-lifecycle-matrix: from a legal start each transition moves", async () => {
    const legal = ["claim", "wait", "stop"];
    const moved = await Promise.all(
      legal.map((name: string): Promise<boolean> | boolean | undefined =>
        TRANSITIONS[name]?.(anAgent())
      )
    );
    const at = anAgent();
    at.turn = claimOn(at);
    expect([...moved, markTurnBegun(at.desk.db, at.turn)]).toStrictEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  it("desk-lifecycle-matrix: recovery and ending run twice change nothing the second time", async () => {
    const at = anAgent();
    claimOn(at);
    const once = await recoverAndEnd(at);
    expect(await recoverAndEnd(at)).toBe(once);
  });

  it("rejecting fixture: a transition that writes from a refused start is caught by the row comparison", async () => {
    const at = anAgent();
    await endAssignment(at.desk, at.s, "done");
    const before = rowsOf(at.desk);
    // A wait written with no guard on the closed assignment: the shape of the bug the matrix refuses.
    writing(at.desk.db, (): unknown =>
      at.desk.db.run(
        "update assignment set wait_reason = 'stray' where id = ?",
        [at.s.id]
      )
    );
    expect(rowsOf(at.desk)).not.toBe(before);
  });
});
