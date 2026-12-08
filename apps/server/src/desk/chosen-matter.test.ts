import { afterAll, expect, spyOn, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DESK_AGENT } from "../core/names";
import { DESK_STORE } from "../core/paths";
import { setSettings } from "../core/settings";
import { agentOf, openAssignmentOfMatter } from "../desk-store/desk-read";
import { matterWorkOf } from "../desk-store/move-read";
import { asksFor } from "../host/asks";
import { changeRegisteredAgent } from "../host/change-registered-agent";
import { readRegisteredAgents } from "../host/registered-agents";
import { CORRECTIONS } from "../memory/memory-files";
import { register } from "./door/agent-actions";
import { start } from "./door/agent-changes";
import { type Desk, openDesk, saveCursor } from "./store/desk-writes";
import { fakeRuntime } from "./test-support/fake-runtime";
import {
  matterView,
  on,
  waitAssignments,
  withMatters,
} from "./test-support/test-desk";
import { ticking } from "./test-support/test-ticker";

// The matter he chose (life#826), kept on its assignment (`matter_id`): a made-up store at the desk's own path, where
// the connector reads it, and two made-up matters sharing one step.

rmSync(dirname(DESK_STORE), { force: true, recursive: true });
setSettings({
  desk: {
    defaultRuntime: "claude",
    runtimes: { claude: { model: "test-model" } },
  },
});
const desk: Desk = {
  db: openDesk(),
  embedder: null,
  runtimes: { claude: fakeRuntime().runtime },
};
// The ledger is shared by every test file of the run: this desk reads only the asks made from here on.
let page = asksFor(DESK_AGENT);
while (page.asks.length > 0) {
  page = asksFor(DESK_AGENT, page.cursor);
}
saveCursor(desk.db, "asks", page.cursor);

afterAll(() => {
  rmSync(dirname(DESK_STORE), { force: true, recursive: true });
  // A start on a matter saves its goal.
  rmSync(CORRECTIONS, { force: true });
  setSettings({ desk: null });
});

// Regression (life#826 + #2443): matter work binds directly by matter_id + matter_work (no step-anchor collision, no
// agent.project ownership); his explicit agent pick wins.
test("a Start on a matter sharing its step with another binds directly by matter_id to his chosen agent and never collides on the shared step", async () => {
  const projectOf = (id: string, name: string) => ({
    chats: [],
    deadlines: [],
    id,
    name,
    notes: "",
    people: [],
    repos: [`${id}-app`],
    status: "active",
  });
  const readTruth = await import("../memory/read-truth");
  const made = await readTruth.loadTruth();
  const truth = spyOn(readTruth, "loadTruth").mockResolvedValue({
    ...made,
    projects: [
      ...made.projects,
      projectOf("test-garden", "Test garden"),
      projectOf("test-bakery", "Test bakery"),
    ],
  } as never);
  const first = register(desk, {
    brief: "Test brief: first worker",
    name: "First",
    runtime: "claude",
  });
  const second = register(desk, {
    brief: "Test brief: second worker",
    name: "Second",
    runtime: "claude",
  });
  // Both runtime profiles are idle on their own assignments. Only the requested matter needs a turn.
  waitAssignments(desk, on(desk, first).id, on(desk, second).id);
  const shared = "obs_00000000b826";
  const views = [
    {
      ...matterView("matter_00000000a826", [shared]),
      projects: ["test-garden"],
    },
    {
      ...matterView("matter_00000000b826", [shared]),
      projects: ["test-bakery"],
    },
  ];
  try {
    await withMatters(views, async () => {
      const stopTicking = ticking(desk);
      const done = await changeRegisteredAgent({
        action: "start",
        agent: second,
        said: "Test: the bakery's oven",
        step: "matter_00000000b826",
      }).finally(stopTicking);
      expect(done).toMatchObject({ agent: second, state: "started" });
      const s = openAssignmentOfMatter(desk.db, "matter_00000000b826");
      expect(s?.agent_id).toBe(second);
      expect(matterWorkOf(desk.db, "matter_00000000b826")?.agent_id).toBe(
        second
      );
      // His agent list shows the matter he chose, not the other matter sharing its step.
      expect(
        (await readRegisteredAgents()).agents.find((a) => a.id === second)
          ?.matter?.id
      ).toBe("matter_00000000b826");

      expect(
        readFileSync(CORRECTIONS, "utf8").trim().split("\n").at(-1)
      ).toContain('"matter":"matter_00000000b826"');
      expect(agentOf(desk.db, first)?.status).toBe("active");
      expect(agentOf(desk.db, second)?.project).toBeNull();
      // Holding is by matter_id: a Start on the other matter sharing `shared` goes to `first` cleanly, never colliding.
      expect(
        start(
          desk,
          { action: "start", matter: "matter_00000000a826", steps: [shared] },
          "Test: the garden's hedge",
          { taker: first }
        )
      ).toEqual({ id: first });
      expect(matterWorkOf(desk.db, "matter_00000000a826")?.agent_id).toBe(
        first
      );
    });
  } finally {
    truth.mockRestore();
  }
});
