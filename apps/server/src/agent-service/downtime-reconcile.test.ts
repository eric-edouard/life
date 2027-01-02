import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

import { HOUR } from "../core/clock";
import { AGENT_SERVICE_ID } from "../core/life-names";
import { setSettings } from "../core/settings";
import { ASK_TOLD } from "../events/events";
import { ask } from "../host/acts/asks";
import { LEDGER } from "../memory/store/memory-paths";
import * as push from "../phone-push/voice-server-push";
import { tick } from "./agent-service-cycle";
import { reconcileAgentService } from "./agent-turns/recover-agent-turns";
import { saveSpokenAndForwardedOwnerAsksCursor } from "./store/agent-event-writes";
import type { AgentService } from "./store/agent-service-writes";
import { openAgentServiceStore } from "./store/agent-service-writes";
import { stopAgent } from "./store/agent-session-writes";
import {
  advance,
  asgOf,
  flush,
  setup,
} from "./test-support/test-agent-service";

// A5, open work across downtime (the T3 cutover's reopening of workers): the
// agent service was down while news came, a deadline passed, he told an agent something and stopped another. The restart
// reconciles before it dispatches: each waiting worker wakes once with everything due handed to that one turn, his told
// words reach their assignment once, the agent he stopped stays stopped, and a second tick starts nothing again.
// Made-up people and words.

afterEach(() => setSettings({ agentService: null }));

const toldEventsOf = (agentService: AgentService) =>
  agentService.db
    .query<{ assignment_id: string; event_id: string }, []>(
      `select assignment_id, event_id from event where name = '${ASK_TOLD}'`
    )
    .all();

test("downtime-wakes-once: a restart after downtime wakes each waiting worker once with all it missed, never a stopped one, and never twice", async () => {
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  try {
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "codex", model: "default" },
      },
    });
    const t = setup();
    t.agentService.runtimes.codex = t.fake.runtime;
    saveSpokenAndForwardedOwnerAsksCursor(t.agentService.db, {
      line: existsSync(LEDGER)
        ? readFileSync(LEDGER, "utf8").split("\n").length - 1
        : 0,
      waiting: [],
    });
    const waiting = await t.waiting(HOUR);
    const stopped = await t.waiting(HOUR);
    const before = {
      stopped: t.turns(stopped).length,
      waiting: t.turns(waiting).length,
    };

    // Down: news for both, both deadlines pass, his words to the first, his Stop of the second.
    t.queue(waiting, "whatsapp:m-test-1");
    t.queue(waiting, "whatsapp:m-test-2");
    t.queue(stopped, "whatsapp:m-test-3");
    advance(2 * HOUR);
    const told = ask(
      {
        at: new Date().toISOString(),
        quote: "book the test dentist",
        ref: "tell-life:test",
      },
      { agent: AGENT_SERVICE_ID, to: asgOf(t.agentService, waiting) },
      "connector",
      "his words through Tell Life to one agent"
    ).id;
    stopAgent(t.agentService.db, stopped, new Date().toISOString());

    const restarted: AgentService = {
      ...t.agentService,
      db: openAgentServiceStore(t.path),
    };
    await reconcileAgentService(restarted);
    await tick(restarted, true);
    await flush();

    // One wake for the waiting worker, handed its news; none for the stopped one.
    expect(t.turns(waiting)).toHaveLength(before.waiting + 1);
    expect(t.turns(stopped)).toHaveLength(before.stopped);
    expect(t.eventRow(waiting, "whatsapp:m-test-1")?.handed).toBe(1);
    expect(t.eventRow(waiting, "whatsapp:m-test-2")?.handed).toBe(1);
    // His words go to the assignment he named, once.
    expect(toldEventsOf(restarted)).toEqual([
      { assignment_id: asgOf(t.agentService, waiting), event_id: told },
    ]);

    // A second tick, then a second restart's reconciliation and tick, replay nothing: still exactly one more turn.
    await tick(restarted, true);
    await flush();
    const again: AgentService = {
      ...t.agentService,
      db: openAgentServiceStore(t.path),
    };
    await reconcileAgentService(again);
    await tick(again, true);
    await flush();
    expect(t.turns(waiting)).toHaveLength(before.waiting + 1);
    expect(t.turns(stopped)).toHaveLength(before.stopped);
    expect(toldEventsOf(again)).toHaveLength(1);
  } finally {
    pushes.mockRestore();
  }
});
