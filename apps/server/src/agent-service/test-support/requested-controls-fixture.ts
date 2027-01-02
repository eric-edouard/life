import "../../test-data/only-in-tests";
import { onTestFinished } from "bun:test";
import { join } from "node:path";

import { clock, HOUR, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import { ask, asksFor } from "../../host/acts/asks";
import { requested } from "../../host/acts/change-todo-item";
import { lookForMatterWaits } from "../../host/matters/matter-waits";
import { LEDGER } from "../../memory/store/memory-paths";
import type { AgentChange } from "../../records/registered-agent";
import {
  settingDefinitionOf,
  settingsWithOf,
} from "../../wire/settings/setting-definitions";
import { setAssignmentWakeConditions } from "../assignments/assignment-writes";
import { applyAgentChanges } from "../moves/agent-changes";
import { saveSpokenAndForwardedOwnerAsksCursor } from "../store/agent-event-writes";
import {
  openAgentServiceStore,
  saveCursor,
} from "../store/agent-service-writes";
import { stopAgent } from "../store/agent-session-writes";
import { routeMatterWakes } from "../wakes/arrival-route";
import { wakeDue } from "../wakes/wake-due";
import { MATTER, STEP } from "./held-matter";
import { advance, ahead, flush, on, setup } from "./test-agent-service";

export type Fixture = ReturnType<typeof setup>;

export const SECOND_MATTER = {
  id: "matter_00000000a079",
  steps: ["obs_00000000a079"],
};

export const activate = (): void => {
  const def = settingDefinitionOf("agentService.requestedWorkSince");
  if (!def) {
    throw new Error("missing setting");
  }
  writeSettings(SETTINGS, settingsWithOf(readSettings(), def, false));
};

export const enable = (): void => {
  const before = readSettings();
  onTestFinished(() => writeSettings(SETTINGS, before));
  advance(MIN);
  setSettings({
    agentService: { ...before.agentService, requestedWorkSince: ahead(0) },
  });
  advance(MIN);
};

export const restart = async (t: Fixture): Promise<void> => {
  const service = t.agentService;
  service.db.close();
  service.db = openAgentServiceStore(t.path);
  await applyAgentChanges(service);
  const { wakes } = await lookForMatterWaits(clock(), {
    channels: [],
    cursorFile: join(t.dir, "matter-waits.json"),
    sources: [],
  });
  if (wakes.length > 0) {
    routeMatterWakes(service, wakes);
  }
  await wakeDue(service);
  await flush();
};

export const change = async (
  t: Fixture,
  agentChange: AgentChange,
  at = ahead(0)
): Promise<string> => {
  const { db } = t.agentService;
  let page = asksFor(AGENT_SERVICE_ID);
  while (page.asks.length > 0) {
    page = asksFor(AGENT_SERVICE_ID, page.cursor);
  }
  saveCursor(db, "asks", page.cursor);
  const line = ask(
    requested(`control-test-${agentChange.agent}`, "Take this up", at),
    { agent: AGENT_SERVICE_ID, agentChange, confidence: "high" },
    "connector",
    "asked in a chat"
  );
  await applyAgentChanges(t.agentService);
  return line.id;
};

export const direct = async (
  action: "resume" | "re_point"
): Promise<{ t: Fixture; agent: string; id: string }> => {
  const t = setup();
  const agent = await t.waiting();
  if (action === "resume") {
    stopAgent(t.agentService.db, agent, ahead(0));
  }
  enable();
  const id = await change(
    t,
    action === "resume"
      ? { agent, action }
      : { agent, action, matter: MATTER.id, steps: [STEP] }
  );
  return { t, agent, id };
};

export const finishTurn = async (t: Fixture, agent: string): Promise<void> => {
  await setAssignmentWakeConditions(t.agentService, on(t.agentService, agent), {
    events: [],
    until: ahead(HOUR),
    reason: "next check",
  });
  await t.end(agent);
};

export const point = async (
  t: Fixture,
  agent: string,
  matter = MATTER.id,
  step = STEP
): Promise<void> => {
  advance(MIN);
  await change(t, {
    agent,
    action: "re_point",
    matter,
    steps: [step],
  });
};

export const moveToSecond = async (t: Fixture, agent: string): Promise<void> =>
  await point(t, agent, SECOND_MATTER.id, "obs_00000000a079");

export const registeredAfterActivation = async (): Promise<{
  t: Fixture;
  agent: string;
}> => {
  const t = setup();
  enable();
  saveSpokenAndForwardedOwnerAsksCursor(t.agentService.db, {
    line:
      (
        await Bun.file(LEDGER)
          .text()
          .catch(() => "")
      ).split("\n").length - 1,
    waiting: [],
  });
  return { t, agent: await t.waiting() };
};
