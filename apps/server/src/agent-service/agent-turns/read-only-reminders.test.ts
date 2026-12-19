import { describe, expect, it } from "bun:test";

import {
  agentOf,
  openTurn,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { register } from "../assignments/assignment-writes";
import { activeTurnCredentialOf } from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { seeding, setup } from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import { endLostTurns } from "./recover-agent-turns";
import { settleAgentTurn } from "./settle-agent-turn";

// The reminder a restarted agent service still owes goes into the session its turn ran in, so it keeps that session's
// power: a read-only one's never turns full, and work now read-only never reaches a full session.

interface Reminded {
  db: AgentService["db"];
  reminders: number;
  turn: number;
}

/** A turn whose reminder parked on a busy session (`SessionLive`), `change` made to its rows, then the agent service restarted and the session idle. */
const remindedAfter = async (change?: string): Promise<Reminded> => {
  const { agentService, fake, path } = setup();
  const id = register(agentService, { brief: "Test brief", runtime: "fake" });
  await wakeDue(agentService);
  const turn = openTurn(agentService.db, id)?.id ?? 0;
  await settleAgentTurn(agentService, turn, { ok: true });
  if (change !== undefined) {
    seeding(agentService.db).run(change);
  }
  const session = fake.sessions.get(
    agentOf(agentService.db, id)?.session ?? ""
  );
  if (session) {
    session.running = false;
  }
  const restarted = { ...agentService, db: openAgentServiceStore(path) };
  await endLostTurns(restarted);
  return {
    db: restarted.db,
    reminders: fake.said.filter((m) => m.message.startsWith("Before you stop"))
      .length,
    turn,
  };
};

describe("a restarted reminder's power", () => {
  it("stays read-only in a read-only turn's session, though its work is his now", async () => {
    const { db, reminders, turn } = await remindedAfter(
      "update session set ended_at = started_at, why_ended = 'reads'"
    );
    expect(reminders).toBe(1);
    expect(activeTurnCredentialOf(db, turn)?.power).toBe("reads");
  });

  it("is full in his own work's session", async () => {
    const { db, reminders, turn } = await remindedAfter();
    expect(reminders).toBe(1);
    expect(activeTurnCredentialOf(db, turn)?.power).toBe("full");
  });

  it("is never given to a full session whose work is read-only now: its turn ends with the default wait", async () => {
    const { db, reminders, turn } = await remindedAfter(
      "update assignment set opened_by = 'agent_service'"
    );
    expect(reminders).toBe(0);
    expect(turnOf(db, turn)?.outcome).toBe("default_wait");
  });
});
