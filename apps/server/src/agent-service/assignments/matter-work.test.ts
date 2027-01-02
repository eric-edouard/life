import { afterEach, expect, test as it, setSystemTime } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  agentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { activeAssignmentOfMatter } from "../../agent-service-reads/matter-wake-reads";
import {
  holderOfMatter,
  matterWorkOf,
} from "../../agent-service-reads/move-read";
import { clock, HOUR, iso } from "../../core/clock";
import {
  claimAgentTurn,
  rollbackUnstartedTurn,
} from "../agent-turns/run-agent-turn";
import { closeTurnInTx } from "../agent-turns/settle-agent-turn";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import {
  recordSession,
  resumeAgent,
  stopAgent,
} from "../store/agent-session-writes";
import {
  closeOpenAssignment,
  moveAssignment,
} from "../store/assignment-store-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { openAssignment, register } from "./assignment-writes";

const dirs: string[] = [];
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  setSystemTime();
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

// Regression (c1-matter-work-lease, #2443): live turn/stop/move/close operations keep matter_work accurate without
// step-anchor indirection.
it("c1-matter-work-lease: turn claim, rollback, settle, park/unpark, move, and close keep matter_work in sync", () => {
  setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
  const dir = tempDir("life-mw-live-");
  const db = openAgentServiceStore(join(dir, "agent-service.sqlite"));
  const agentService: AgentService = {
    db,
    runtimes: { fake: fakeRuntime().runtime },
  };
  const a1 = register(agentService, {
    brief: "Worker 1",
    folder: dir,
    runtime: "fake",
  });
  const a2 = register(agentService, {
    brief: "Worker 2",
    folder: dir,
    runtime: "fake",
  });

  const asgId = openAssignment(agentService, a1, {
    matter: "matter_live",
    openedBy: "agent_service",
  });
  expect(matterWorkOf(db, "matter_live")).toMatchObject({
    agent_id: a1,
    lease: "idle",
    matter_id: "matter_live",
  });

  // Claiming a turn marks lease = 'running'; rollback restores 'idle'.
  const row1 = agentOf(db, a1);
  if (!row1) {
    throw new Error("missing agent");
  }
  const claimed = claimAgentTurn(db, {
    power: "full",
    agent: row1,
    assignmentId: asgId,
    cause: "first",
  });
  if (claimed === null) {
    throw new Error("expected claimed turn");
  }
  expect(matterWorkOf(db, "matter_live")?.lease).toBe("running");
  rollbackUnstartedTurn(db, claimed);
  expect(matterWorkOf(db, "matter_live")?.lease).toBe("idle");

  // Claiming and settling records session, last_result, last_turn_at, and restores 'idle'.
  const turn = claimAgentTurn(db, {
    power: "full",
    agent: row1,
    assignmentId: asgId,
    cause: "first",
  });
  if (turn === null) {
    throw new Error("expected turn");
  }
  recordSession(agentService, row1, turn, {
    link: "fake://sess-1",
    ref: "sess-1",
  });
  expect(matterWorkOf(db, "matter_live")?.session).toBe("sess-1");
  setSystemTime(new Date(clock().getTime() + HOUR));
  const settledAt = iso(clock().getTime());
  const open = openTurn(db, a1);
  if (!open) {
    throw new Error("expected open turn");
  }
  db.transaction(() => closeTurnInTx(db, open, "waited"))();
  expect(matterWorkOf(db, "matter_live")).toEqual({
    agent_id: a1,
    last_result: "waited",
    last_turn_at: settledAt,
    lease: "idle",
    matter_id: "matter_live",
    session: "sess-1",
  });

  // Stop / resume derives parked and idle states from agent status without any matter_work table.
  stopAgent(db, a1, clock().toISOString());
  expect(matterWorkOf(db, "matter_live")?.lease).toBe("parked");
  expect(activeAssignmentOfMatter(db, "matter_live")).toBeUndefined();
  resumeAgent(db, a1, "resumed");
  expect(matterWorkOf(db, "matter_live")?.lease).toBe("idle");

  // Moving the assignment rebinds matterWorkOf to the new agent.
  moveAssignment(db, asgId, a2);
  expect(matterWorkOf(db, "matter_live")?.agent_id).toBe(a2);
  expect(holderOfMatter(db, "matter_live")).toBe(a2);

  // Closing the assignment releases active execution.
  closeOpenAssignment(db, asgId, { outcome: "done" });
  expect(matterWorkOf(db, "matter_live")).toBeNull();
  expect(activeAssignmentOfMatter(db, "matter_live")).toBeUndefined();
  db.close();
});
