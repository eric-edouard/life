import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import {
  agentOf,
  assignmentOf,
} from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import {
  SATELLITE_STATUS_FILE,
  writeSatelliteHeartbeat,
} from "../../host/connector/satellite-status";
import { openAssignment } from "../assignments/assignment-writes";
import {
  callAgentToolOf,
  listAgentTools,
  matterView,
  setup,
  setupWorker,
  withMatters,
} from "../test-support/test-agent-service";
import { agentToolCallerOf } from "./agent-tool-caller";
import { outsideWorkToolsOf } from "./outside-work-tools";
import { agentToolCapabilitiesOf } from "./registered-agent-tool";

// Who may read his second Mac's files: a full-power turn alone, and only while a second Mac says Files is on there.

const TOOL = "run_read_only_on_second_mac";

/** What the second Mac last said of its Files switch; an older helper says nothing of it. */
const heardFiles = (files?: boolean) => {
  writeSatelliteHeartbeat(
    "sat-tool",
    {
      collectors: { photos: false, screenWords: false },
      files,
      missingPermissions: [],
      name: "Studio",
      paused: false,
      state: "awake",
    },
    clock()
  );
};

afterEach(() => {
  rmSync(SATELLITE_STATUS_FILE, { force: true });
});

test("listed to a full-power turn while Files is on there, never to a read-only one", async () => {
  const { agent, agentService } = setupWorker();
  const isListed = async (power: "full" | "reads" = "full") =>
    (await listAgentTools(agentService, agent, power)).some(
      (t) => t.name === TOOL
    );
  expect(await isListed()).toBe(false);
  heardFiles();
  expect(await isListed()).toBe(false);
  heardFiles(false);
  expect(await isListed()).toBe(false);
  heardFiles(true);
  expect(await isListed()).toBe(true);
  expect(await isListed("reads")).toBe(false);
});

test("work a stranger started is refused at the call, whatever its turn was given", async () => {
  heardFiles(true);
  const { agent, agentService } = setupWorker();
  const s = assignmentOf(
    agentService.db,
    openAssignment(agentService, agent, {
      matter: "mat_second_mac",
      openedBy: "agent_service",
    })
  );
  const tool = outsideWorkToolsOf(agentService, agent).find(
    (t) => t.name === TOOL
  );
  if (!(s && tool)) {
    throw new Error("nothing to call");
  }
  await withMatters([matterView("mat_second_mac", ["obs_second_mac"])], () =>
    expect(
      (async () =>
        await tool.run(
          { command: "true" },
          s,
          undefined,
          agentToolCallerOf(
            agentService,
            agentOf(agentService.db, agent),
            s,
            undefined,
            {
              can: agentToolCapabilitiesOf(agentOf(agentService.db, agent)),
              reader: { clientId: "test", kind: "app" },
              report: () => undefined,
              server: { mode: "connector" },
            }
          )
        ))()
    ).rejects.toThrow("read-only")
  );
});

test("it takes a command or a wait, never both or neither", async () => {
  heardFiles(true);
  const t = setup();
  const { agent, agentService } = setupWorker();
  for (const args of [{}, { command: "true", wait: "x" }]) {
    expect(
      await callAgentToolOf({ ...t, agentService }, agent, TOOL, args)
    ).toContain("one of them");
  }
});
