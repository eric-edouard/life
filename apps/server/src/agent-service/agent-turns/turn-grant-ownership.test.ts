import { describe, expect, test as it } from "bun:test";

import { agentOf } from "../../agent-service-reads/agent-service-read";
import { register } from "../assignments/assignment-writes";
import { sessionAgentFor } from "../assignments/session-agent";
import { PrePromptCancelled } from "../runtimes/contract";
import {
  issueTurnCredential,
  revokeTurnCredential,
  verifyTurnCredential,
} from "../runtimes/session-tool-credentials";
import { setup } from "../test-support/test-agent-service";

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
