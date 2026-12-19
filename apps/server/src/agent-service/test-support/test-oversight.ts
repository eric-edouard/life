import "../../test-data/only-in-tests";
import { afterAll, setSystemTime } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { agentChangeOf } from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { requested } from "../../host/acts/change-todo-item";
import { ask, asksFor } from "../../host/owner-requests/asks";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import type { AgentChange } from "../../records/registered-agent";
import { applyAgentChanges } from "../moves/agent-changes";
import type { AgentService } from "../store/agent-service-writes";
import {
  openAgentServiceStore,
  saveCursor,
} from "../store/agent-service-writes";
import { fakeRuntime } from "./fake-runtime";

export function setupOversight() {
  const folder = mkdtempSync(join(tmpdir(), "life-oversight-"));
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "test-model" },
    },
  });
  const fake = fakeRuntime();
  const agentService: AgentService = {
    db: openAgentServiceStore(),
    runtimes: { claude: fake.runtime },
  };
  // The ledger is shared by every test file of the run: this agent service reads only the asks made from here on (another file's
  // start of an agent would be applied here first).
  let page = asksFor(AGENT_SERVICE_ID);
  while (page.asks.length > 0) {
    page = asksFor(AGENT_SERVICE_ID, page.cursor);
  }
  saveCursor(agentService.db, "asks", page.cursor);

  afterAll(() => {
    setSystemTime();
    rmSync(folder, { force: true, recursive: true });
    rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
    // A start on a matter saves its goal.
    rmSync(CORRECTIONS, { force: true });
    setSettings({ agentService: null });
  });

  /**
   * His word, recorded as the connector records it (an ask of the agent service), `ago` ms before now; its ask id (its ref's,
   * `via:instant`). Each has its own `via`, by its number: a ref of time alone met another file's ask, or an earlier one a
   * whole number of seconds before (21 Nov), and the ask then answered as that one. Asks through `changeRegisteredAgent`
   * keep the connector's own ref: two files' asks there in the same millisecond share one id (the residual risk).
   */
  let n = 0;
  const said = (change: AgentChange | null, ago = 0) => {
    n += 1;
    return ask(
      requested(
        `oversight-test-${n}`,
        `Test: change ${n}`,
        new Date(clock().getTime() - ago - n * 1000).toISOString()
      ),
      {
        agent: AGENT_SERVICE_ID,
        confidence: "high",
        ...(change ? { agentChange: change } : {}),
      },
      "connector",
      "asked in a chat",
      clock().getTime() - ago
    ).id;
  };

  /** Records his word, lets the agent service apply it, and returns what it did. */
  async function applied(change: AgentChange | null, ago = 0) {
    const id = said(change, ago);
    await applyAgentChanges(agentService);
    return agentChangeOf(agentService.db, id);
  }
  return {
    applied,
    agentService,
    fake,
    folder,
    nextWords: () => `Test: change ${n + 1}`,
  };
}

export const NO_ONE = {
  areas: [],
  lifecycle: "open",
  lone: false,
  openSteps: [],
  owedTo: [],
  projects: [],
  waitingOn: [],
  with: [],
};
