import { expect, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { readSettings, setSettings } from "../core/settings";
import { agentOf, openAssignmentOfMatter } from "../desk-store/desk-read";
import { matterWorkOf } from "../desk-store/move-read";
import { changeRegisteredAgent } from "../host/change-registered-agent";
import { register } from "./door/agent-actions";
import { on, waitAssignments } from "./test-support/test-desk";
import { NO_ONE, setupOversight } from "./test-support/test-oversight";
import { ticking } from "./test-support/test-ticker";

const { desk, folder } = setupOversight();

test("change_registered_agent records his word and answers with what the desk did", async () => {
  setSettings({ desk: { runtimes: {} } });
  const personal = register(desk, {
    brief: "Test personal",
    role: "personal",
    runtime: "claude",
  });
  const shopAgent = register(desk, {
    brief: "Test shop",
    folder,
    project: "test-shop",
    runtime: "claude",
  });
  // Both standing agents are waiting on their projects when the matter starts arrive.
  waitAssignments(desk, on(desk, personal).id, on(desk, shopAgent).id);
  let stopTicking: (() => Promise<void>) | undefined;
  const matters = await import("../memory/matters/matters");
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
  const readTruth = await import("../memory/read-truth");
  const made = await readTruth.loadTruth();
  const truth = spyOn(readTruth, "loadTruth").mockResolvedValue({
    ...made,
    projects: [
      ...made.projects,
      {
        chats: [],
        deadlines: [],
        id: "test-shop",
        name: "Test shop",
        notes: "",
        people: [],
        repos: ["test-shop-site"],
        status: "active",
      },
    ],
  } as never);
  // His repo folder holds the project's repo, so a start naming no folder begins there.
  const repo = join(folder, "test-shop-site");
  mkdirSync(join(repo, ".git"), { recursive: true });
  const { reposFolder } = readSettings();
  setSettings({ reposFolder: folder });
  try {
    await expect(
      changeRegisteredAgent({
        action: "start",
        folder,
        project: "no-such",
        said: "Test",
      })
    ).rejects.toThrow("no project no-such");
    stopTicking = ticking(desk);
    const done = await changeRegisteredAgent({
      action: "start",
      said: "Test: work on the repair",
      step: "obs_00000000a202",
    });
    // A matter of no project goes to the Personal agent; its first turn there begins.
    expect(done).toMatchObject({
      action: "start",
      agent: personal,
      state: "started",
    });
    // Bound directly by matter_id + matter_work (no step anchor rows for new matter work).
    expect(
      openAssignmentOfMatter(desk.db, "matter_00000000a002")?.agent_id
    ).toBe(personal);
    expect(matterWorkOf(desk.db, "matter_00000000a002")?.agent_id).toBe(
      personal
    );
    expect(
      desk.db
        .query<{ n: number }, [string]>(
          "select count(*) as n from anchor where assignment_id = ?"
        )
        .get(openAssignmentOfMatter(desk.db, "matter_00000000a002")?.id ?? "")
        ?.n
    ).toBe(0);
    // A matter tagged with a project goes to the capable registered agent (no agent.project ownership), his words kept.
    const sign = (
      await changeRegisteredAgent({
        action: "start",
        said: "The shop sign is up by Friday",
        step: "matter_00000000a003",
      })
    ).agent;
    expect(agentOf(desk.db, sign ?? "")?.project).toBeNull();
    expect(matterWorkOf(desk.db, "matter_00000000a003")?.agent_id).toBe(
      sign ?? ""
    );
    expect(
      desk.db
        .query<{ said: string }, []>(
          "select said from assignment where said = 'The shop sign is up by Friday'"
        )
        .get()
    ).toBeTruthy();
    // Starting a runtime profile with a project context uses its repo folder when none is named, keeping project null.
    const shop = (
      await changeRegisteredAgent({
        action: "start",
        project: "test-shop",
        runtime: "claude",
        said: "Keep the shop's site up to date",
      })
    ).agent;
    expect(agentOf(desk.db, shop ?? "")?.folder).toBe(repo);
    expect(agentOf(desk.db, shop ?? "")?.project).toBeNull();
    // The same start again (a retried call): the same agent, not a second one on the project.
    const again = await changeRegisteredAgent({
      action: "start",
      project: "test-shop",
      runtime: "claude",
      said: "Keep the shop's site up to date",
    });
    expect(again.agent).toBe(shop);
  } finally {
    await stopTicking?.();
    book.mockRestore();
    truth.mockRestore();
    setSettings({ reposFolder: reposFolder ?? null });
  }
}, 30_000);
