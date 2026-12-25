import { describe, expect, test as it } from "bun:test";

import { agentOf } from "../../agent-service-reads/agent-service-read";
import { setSettings } from "../../core/settings";
import { register } from "../assignments/assignment-writes";
import { sessionAgentFor } from "../assignments/session-agent";
import { PrePromptCancelled } from "../contracts/contract";
import {
  issueTurnCredential,
  revokeTurnCredential,
  verifyTurnCredential,
} from "../runtimes/session-tool-credentials";
import { asgOf, setup } from "../test-support/test-agent-service";
import { unwatchTurn } from "./active-turns";
import { claimAgentTurn } from "./run-agent-turn";

describe("managed turn ownership", () => {
  it("equal turn numbers in two services never share grants or authenticate without a live grant", () => {
    const { agentService } = setup();
    const { db } = agentService;
    const other = setup().agentService.db;
    const id = register(agentService, {
      brief: "Main",
      role: "main",
      runtime: "fake",
    });
    const a = agentOf(db, id);
    if (!a) {
      throw new Error("Missing agent");
    }
    const claim = {
      agentId: id,
      assignmentId: "assignment",
      power: "full" as const,
      turnId: 1,
    };
    const start = { ...claim, session: a.session };
    const first = issueTurnCredential(db, claim);
    const second = issueTurnCredential(other, claim);
    const managed = sessionAgentFor(db, a, start);
    expect(managed.hasTurnGrant?.()).toBe(true);
    expect(sessionAgentFor(db, a, start).agentToolConnection.key).toBe(
      first.key
    );
    expect(verifyTurnCredential(other, id, first.key)).toBeUndefined();
    expect(() =>
      sessionAgentFor(db, a, { ...start, assignmentId: "different" })
    ).toThrow(PrePromptCancelled);
    revokeTurnCredential(db, claim.turnId);
    expect(managed.hasTurnGrant?.()).toBe(false);
    expect(() => sessionAgentFor(db, a, start)).toThrow(PrePromptCancelled);
    expect(verifyTurnCredential(other, id, second.key)).toStrictEqual(second);
  });
});

it("only an inherited main selection can record its actual T3 backup on a live claim", () => {
  const { agentService } = setup();
  const { db } = agentService;
  setSettings({ agentService: { setupProvider: "codex" } });
  try {
    const id = register(agentService, {
      brief: "Main",
      role: "main",
      runtime: "codex",
    });
    const agent = agentOf(db, id);
    if (!agent) throw new Error("Missing agent");
    const assignmentId = asgOf(agentService, id);
    const turnId = claimAgentTurn(db, { agent, assignmentId, cause: "ask" });
    if (turnId === null) throw new Error("Missing claim");
    const start = { assignmentId, turnId, session: null };
    const managed = sessionAgentFor(db, agent, start);
    const backup = { instanceId: "claudeAgent", model: "sonnet" };
    expect(managed.recordBackup).toBeDefined();
    managed.recordBackup?.(backup);
    expect(db.query("select model from turn where id = ?").get(turnId)).toEqual(
      { model: "claudeAgent:sonnet" }
    );
    expect(agentOf(db, id)?.runtime).toBe("codex");
    expect(
      sessionAgentFor(db, { ...agent, model: "pinned" }, start).recordBackup
    ).toBeUndefined();
    expect(
      sessionAgentFor(db, { ...agent, role: null }, start).recordBackup
    ).toBeUndefined();
    setSettings({
      agentService: {
        roleSelections: { main: { instanceId: "codex", model: "gpt-test" } },
      },
    });
    expect(sessionAgentFor(db, agent, start).recordBackup).toBeUndefined();
    revokeTurnCredential(db, turnId);
    expect(() => managed.recordBackup?.(backup)).toThrow(PrePromptCancelled);
    unwatchTurn(db, turnId);
  } finally {
    setSettings({ agentService: null });
  }
});
