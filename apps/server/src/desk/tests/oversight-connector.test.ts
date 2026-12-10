import { expect, spyOn, test } from "bun:test";
import { setSettings } from "../../core/settings";
import { agentOf, openAssignmentOfMatter } from "../../desk-store/desk-read";
import { matterWorkOf } from "../../desk-store/move-read";
import { changeRegisteredAgent } from "../../host/agents/change-registered-agent";
import { register } from "../assignments/assignment-writes";
import { on, waitAssignments } from "../test-support/test-desk";
import { NO_ONE, setupOversight } from "../test-support/test-oversight";
import { ticking } from "../test-support/test-ticker";

const { desk, folder } = setupOversight();

test("change_registered_agent records his word and answers with what the desk did", async () => {
  setSettings({ desk: { runtimes: {} } });
  const worker = register(desk, { brief: "Test worker", runtime: "claude" });
  const shopAgent = register(desk, {
    brief: "Test shop",
    folder,
    runtime: "claude",
  });
  // Both standing agents are waiting on their own listening when the matter starts arrive.
  waitAssignments(desk, on(desk, worker).id, on(desk, shopAgent).id);
  let stopTicking: (() => Promise<void>) | undefined;
  const matters = await import("../../memory/matters/matters");
  const book = spyOn(matters, "readMatterBook").mockResolvedValue([
    {
      ...NO_ONE,
      id: "matter_00000000a002",
      name: "Test repair",
      status: "moving",
      steps: [
        {
          at: "2026-11-17T01:00:00Z",
          kind: "to_do",
          ref: "obs_00000000a201",
          text: "Test step",
        },
        {
          at: "2026-11-17T01:00:00Z",
          kind: "to_do",
          ref: "obs_00000000a202",
          text: "Test step",
        },
      ],
    },
    {
      ...NO_ONE,
      id: "matter_00000000a003",
      name: "Test shop sign",
      projects: ["test-shop"],
      status: "moving",
      steps: [
        {
          at: "2026-11-17T01:00:00Z",
          kind: "to_do",
          ref: "obs_00000000a301",
          text: "Test step",
        },
      ],
    },
  ] as never);
  try {
    stopTicking = ticking(desk);
    const done = await changeRegisteredAgent({
      action: "start",
      said: "Test: work on the repair",
      step: "obs_00000000a202",
    });
    // A matter goes to the default worker, the oldest; its first turn there begins.
    expect(done).toMatchObject({
      action: "start",
      agent: worker,
      state: "started",
    });
    // Bound directly by matter_id + matter_work (no step anchor rows for new matter work).
    expect(
      openAssignmentOfMatter(desk.db, "matter_00000000a002")?.agent_id
    ).toBe(worker);
    expect(matterWorkOf(desk.db, "matter_00000000a002")?.agent_id).toBe(worker);
    expect(
      desk.db
        .query<{ n: number }, [string]>(
          "select count(*) as n from anchor where assignment_id = ?"
        )
        .get(openAssignmentOfMatter(desk.db, "matter_00000000a002")?.id ?? "")
        ?.n
    ).toBe(0);
    // A matter of a project with a repo goes to the first coding-capable worker, his words kept.
    const sign = (
      await changeRegisteredAgent({
        action: "start",
        said: "The shop sign is up by Friday",
        step: "matter_00000000a003",
      })
    ).agent;
    expect(sign).toBe(worker);
    expect(matterWorkOf(desk.db, "matter_00000000a003")?.agent_id).toBe(worker);
    expect(
      desk.db
        .query<{ said: string }, []>(
          "select said from assignment where said = 'The shop sign is up by Friday'"
        )
        .get()
    ).toBeTruthy();
    // A start on no matter registers a worker in the folder named.
    const shop = (
      await changeRegisteredAgent({
        action: "start",
        folder,
        runtime: "claude",
        said: "Keep the shop's site up to date",
      })
    ).agent;
    expect(agentOf(desk.db, shop ?? "")).toMatchObject({ folder, role: null });
    // The same start again (a retried call): the same agent, not a second one.
    const again = await changeRegisteredAgent({
      action: "start",
      folder,
      runtime: "claude",
      said: "Keep the shop's site up to date",
    });
    expect(again.agent).toBe(shop);
  } finally {
    await stopTicking?.();
    book.mockRestore();
  }
}, 30_000);
