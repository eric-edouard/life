import { describe, expect, it } from "bun:test";

import {
  agentChangeOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { listeningAssignments } from "../../agent-service-reads/requested-work";
import { HOUR } from "../../core/clock";
import { advanceReassignmentsAndRuntimeSwitches } from "../moves/agent-moves";
import { stopAgent } from "../store/agent-session-writes";
import { holding, move } from "../test-support/held-matter";
import {
  change,
  direct,
  enable,
  finishTurn,
  restart,
} from "../test-support/requested-controls-fixture";
import { advance, ahead, setup } from "../test-support/test-agent-service";

describe("requested-work-restart", () => {
  it.each(["resume", "re_point"] as const)(
    "%s starts one turn after restart",
    async (action) => {
      const { t, agent, id } = await direct(action);
      expect(agentChangeOf(t.agentService.db, id)?.error).toBeNull();
      await restart(t);
      expect(t.fake.said).toHaveLength(2);
      expect(t.fake.said[1]?.message).toContain(action);
      expect(listeningAssignments(t.agentService.db)).toHaveLength(0);
      await finishTurn(t, agent);
      await restart(t);
      expect(t.fake.said).toHaveLength(2);
    }
  );

  it("an older resume recorded late remains suspended", async () => {
    const t = setup();
    const agent = await t.waiting();
    const at = ahead(0);
    stopAgent(t.agentService.db, agent, at);
    enable();
    const id = await change(t, { agent, action: "resume" }, at);
    expect(agentChangeOf(t.agentService.db, id)?.error).toContain(
      "before requests-only"
    );
    await restart(t);
    expect(t.fake.said).toHaveLength(1);
  });

  it("switching only the runtime never starts a turn", async () => {
    const t = await holding();
    enable();
    move(t.agentService, { agent: t.old, runtime: "other" });
    await advanceReassignmentsAndRuntimeSwitches(t.agentService);
    await restart(t);
    advance(HOUR);
    await advanceReassignmentsAndRuntimeSwitches(t.agentService);
    expect(openTurn(t.agentService.db, t.old)).toBeNull();
    expect(t.other.said).toHaveLength(0);
  });
});
