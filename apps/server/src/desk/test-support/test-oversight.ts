import "../../test-data/only-in-tests";
import { afterAll, setSystemTime } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { clock } from "../../core/clock";
import { DESK_AGENT } from "../../core/life-names";
import { DESK_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { agentChangeOf } from "../../desk-reads/desk-read";
import { requested } from "../../host/acts/change-todo-item";
import { ask, asksFor } from "../../host/cards/asks";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import type { AgentChange } from "../../records/registered-agent";
import { applyAgentChanges } from "../moves/agent-changes";
import type { Desk } from "../store/desk-writes";
import { openDesk, saveCursor } from "../store/desk-writes";
import { fakeRuntime } from "./fake-runtime";

export function setupOversight() {
  const folder = mkdtempSync(join(tmpdir(), "life-oversight-"));
  rmSync(dirname(DESK_STORE), { force: true, recursive: true });
  setSettings({
    desk: {
      defaultRuntime: "claude",
      runtimes: { claude: { model: "test-model" } },
    },
  });
  const fake = fakeRuntime();
  const desk: Desk = { db: openDesk(), runtimes: { claude: fake.runtime } };
  // The ledger is shared by every test file of the run: this desk reads only the asks made from here on (another file's
  // start of an agent would be applied here first).
  let page = asksFor(DESK_AGENT);
  while (page.asks.length > 0) {
    page = asksFor(DESK_AGENT, page.cursor);
  }
  saveCursor(desk.db, "asks", page.cursor);

  afterAll(() => {
    setSystemTime();
    rmSync(folder, { force: true, recursive: true });
    rmSync(dirname(DESK_STORE), { force: true, recursive: true });
    // A start on a matter saves its goal.
    rmSync(CORRECTIONS, { force: true });
    setSettings({ desk: null });
  });

  /**
   * His word, recorded as the connector records it (an ask of the desk), `ago` ms before now; its ask id (its ref's,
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
        agent: DESK_AGENT,
        confidence: "high",
        ...(change ? { agentChange: change } : {}),
      },
      "connector",
      "asked in a chat",
      clock().getTime() - ago
    ).id;
  };

  /** Records his word, lets the desk apply it, and returns what it did. */
  async function applied(change: AgentChange | null, ago = 0) {
    const id = said(change, ago);
    await applyAgentChanges(desk);
    return agentChangeOf(desk.db, id);
  }
  return {
    applied,
    desk,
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
