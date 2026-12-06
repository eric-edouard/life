import { expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clock, DAY, MIN } from "../core/clock";
import { DESK_AGENT_FOLDERS, DESK_STORE } from "../core/paths";
import { setSettings } from "../core/settings";
import { changeRegisteredAgent } from "../host/change-registered-agent";
import { agentOf, currentAssignmentOf, modelOf } from "../host/desk-read";
import {
  agentLinesOnProjects,
  readActiveAgentOf,
  readAgentSection,
  readAgentsOnSteps,
  readRegisteredAgents,
} from "../host/registered-agents";
import { deskCard } from "../host/status/desk-card";
import { readPeople } from "../memory/who";
import { readPacket } from "./door/agent-actions";
import { applyAgentChanges } from "./door/agent-changes";
import { postReportLine } from "./store/desk-store";
import { matterView, on, withMatters } from "./test-desk";
import { NO_ONE, setupOversight } from "./test-oversight";

const { desk, fake, folder, applied } = setupOversight();
const STEP = "obs_00000000a101";
const people = await readPeople();

/** The agent the second test changes; the Personal agent the first starts. */
let agent = "";
let personal = "";

test("his word starts the Personal agent once, named, in its home with placeholder rules; a second is refused", async () => {
  const started = await applied({
    action: "start",
    name: "Personal",
    role: "personal",
  });
  personal = started?.agent_id ?? "";
  expect(started?.error).toBeNull();
  const a = agentOf(desk.db, personal);
  expect(a).toMatchObject({
    folder: join(DESK_AGENT_FOLDERS, "personal"),
    name: "Personal",
    role: "personal",
    status: "active",
  });
  expect(readFileSync(join(a?.folder ?? "", "AGENTS.md"), "utf8")).toBe(
    "The rules of this agent are being written.\n"
  );
  // The runtime's default model, from the desk's settings, until his word changes it.
  expect(a && modelOf(a)).toEqual({ effort: null, model: "test-model" });
  expect((await applied({ action: "start", role: "personal" }))?.error).toBe(
    `the Personal agent is ${personal} (active)`
  );
  // Its own listening waits: the matter tests below wake only matters.
  desk.db.run("update assignment set wait_until = ? where agent_id = ?", [
    new Date(clock().getTime() + 30 * DAY).toISOString(),
    personal,
  ]);
});

test("his word on a matter gives it to the agent that takes it; a bad start is refused, saying why", async () => {
  const matter = "obs_00000000a1f1";
  await withMatters([matterView("matter_00000000a1f1", [matter])], async () => {
    const given = await applied({ action: "start", steps: [matter] });
    expect(given).toMatchObject({ agent_id: personal, error: null });
    const s = desk.db
      .query<{ opened_by: string; said: string | null }, [string]>(
        "select s.opened_by, s.said from assignment s join anchor n on n.assignment_id = s.id where n.step = ?"
      )
      .get(matter);
    expect(s).toMatchObject({ opened_by: "owner" });
    expect(s?.said).toStartWith("Test: change");
    // Again: the agent that holds it answers.
    expect(
      (await applied({ action: "start", steps: [matter] }))?.agent_id
    ).toBe(personal);
    // A matter the book does not hold has no agent to take it.
    expect(
      (await applied({ action: "start", steps: ["obs_00000000a1fe"] }))?.error
    ).toStartWith("no agent takes this matter");
  });
  expect(
    (
      await applied({
        action: "start",
        folder,
        project: "test-shop",
        steps: [STEP],
      })
    )?.error
  ).toStartWith("name at most one subject");
  expect(
    (await applied({ action: "start", folder: "/nowhere", project: "test-x" }))
      ?.error
  ).toStartWith("the folder its sessions start in must be absolute");
  // No folder: one of its own, under the desk's state.
  const own = (await applied({ action: "start", project: "test-own" }))
    ?.agent_id as string;
  expect(agentOf(desk.db, own)?.folder).toBe(join(DESK_AGENT_FOLDERS, own));
  expect(existsSync(join(DESK_AGENT_FOLDERS, own))).toBe(true);
  await applied({ action: "stop", agent: own });
  expect(
    (
      await applied({
        action: "start",
        folder,
        project: "test-y",
        runtime: "nope",
      })
    )?.error
  ).toStartWith("name a runtime");
  agent =
    (await applied({ action: "start", folder, project: "test-bakery" }))
      ?.agent_id ?? "";
});

test("his word stops, resumes, re-points, renames and changes the model of an agent, each applied once; a spoken or a stale ask is refused", async () => {
  await applied({
    action: "change_model",
    agent,
    effort: "high",
    model: "other",
  });
  const changed = agentOf(desk.db, agent);
  expect(changed && modelOf(changed)).toEqual({
    effort: "high",
    model: "other",
  });

  expect((await applied({ action: "resume", agent }))?.error).toBe(
    `${agent} is active`
  );
  // His stop ends the turn under way too: its run is stopped (his yes of 20 Nov 2026).
  desk.db.run(
    "insert into turn (agent_id, assignment_id, session, cause, started_at) values (?, ?, 'sess-stop', 'deadline', ?)",
    [
      agent,
      currentAssignmentOf(desk.db, agent)?.id ?? "",
      clock().toISOString(),
    ]
  );
  await applied({ action: "stop", agent });
  expect(agentOf(desk.db, agent)?.status).toBe("stopped");
  expect(fake.stopped).toContain("sess-stop");
  desk.db.run("update turn set ended_at = ? where session = 'sess-stop'", [
    clock().toISOString(),
  ]);
  await applied({ action: "re_point", agent, project: "test-shop" });
  expect(agentOf(desk.db, agent)?.project).toBeNull();
  await applied({ action: "resume", agent });
  expect(agentOf(desk.db, agent)?.status).toBe("active");
  // Re-pointed as the Personal agent while one is: refused.
  expect(
    (await applied({ action: "re_point", agent, role: "personal" }))?.error
  ).toBe(`the Personal agent is ${personal} (active)`);
  await applied({ action: "re_point", agent, steps: [STEP] });
  expect(agentOf(desk.db, agent)?.project).toBeNull();

  // His name for it titles its sessions; a rename with no name is refused.
  await applied({ action: "rename", agent, name: "Bakery" });
  expect(agentOf(desk.db, agent)?.name).toBe("Bakery");
  expect((await applied({ action: "rename", agent }))?.error).toBe(
    "give its `name`"
  );
  // An agent handed over to a newer one is over: it cannot be resumed.
  desk.db.run("update agent set status = 'handed_over' where id = ?", [agent]);
  expect((await applied({ action: "resume", agent }))?.error).toBe(
    `${agent} is handed_over`
  );
  desk.db.run("update agent set status = 'active' where id = ?", [agent]);
  // A spoken ask (no change yet) and a stale one are refused, not applied late.
  expect((await applied(null))?.error).toStartWith("only a change");
  expect(
    (await applied({ action: "resume", agent }, 11 * MIN))?.error
  ).toStartWith("asked over 10 minutes");
  expect(agentOf(desk.db, agent)?.status).toBe("active");

  // Applied once: reading again starts nothing new.
  const count = () =>
    desk.db.query<{ n: number }, []>("select count(*) as n from agent").get()
      ?.n;
  const before = count();
  desk.db.run("delete from cursor where name = 'asks'");
  await applyAgentChanges(desk);
  expect(count()).toBe(before);
});

test("what his agents are doing: each with its matter, status, wait, link and amber; the matter's, project's and report's parts", async () => {
  const matters = await import("../memory/matters/matters");
  const bakery = [
    {
      ...NO_ONE,
      goal: {
        at: "2026-11-18T02:00:00.000Z",
        by: "owner",
        text: "The cake is collected",
      },
      id: "matter_00000000a001",
      name: "Test bakery order",
      nextStep: {
        at: "2026-11-18T02:00:00.000Z",
        by: "life",
        kind: "do",
        text: "Ask the bakery for the pickup day",
      },
      status: "moving",
      steps: [
        {
          day: "2026-11-17",
          kind: "to_do",
          quote: "",
          ref: STEP,
          text: "Order the cake",
        },
      ],
    },
  ] as never;
  const book = spyOn(matters, "readMatterBook").mockResolvedValue(bakery);
  // The report reads the book with its records, once.
  const both = spyOn(matters, "readMatterBookAndRecords").mockResolvedValue({
    book: bakery,
    records: { directions: [], observations: [], refOf: (r: string) => r },
  } as never);
  try {
    const project = (
      await applied({ action: "start", folder, project: "test-shop" })
    )?.agent_id;
    desk.db.run(
      "update assignment set wait_is_default = 1 where agent_id = ?",
      [project ?? ""]
    );
    desk.db.run("update agent set link = 'fake://p' where id = ?", [
      project ?? "",
    ]);
    const r = await readRegisteredAgents();
    expect(r.desk).toBe("ok");
    // His changes the desk refused show, with why.
    expect(r.refused.map((x) => x.error)).toContain("give its `name`");
    expect(r.helper).toBe("not running");
    const onMatter = r.agents.find((a) => a.steps[0] === STEP);
    expect(onMatter).toMatchObject({
      matter: { id: "matter_00000000a001", name: "Test bakery order" },
      model: "other",
      status: "waiting",
    });
    expect(r.agents.find((a) => a.id === project)).toMatchObject({
      amber: ["default wait"],
      link: "fake://p",
      project: null,
    });

    expect(
      readAgentsOnSteps([STEP, "obs_00000000a999"], people)[0]
    ).toMatchObject({
      id: onMatter?.id,
      status: "waiting",
    });
    // Legacy project rows in desk.sqlite still show on agentLinesOnProjects; new profiles have project = null.
    expect(agentLinesOnProjects(["test-shop"])).toEqual([]);
    // A matter's agent is the one an open assignment anchors on it; a project's agent holds only what is assigned to it.
    expect(readActiveAgentOf()([STEP])).toBe(onMatter?.id);
    expect(readActiveAgentOf()(["obs_00000000a999"])).toBeUndefined();
    expect(readAgentsOnSteps([STEP], people).map((a) => a.id)).toEqual([
      onMatter?.id ?? "",
    ]);
    // Its packet opens with its matter as read now: its goal and next step first.
    expect(
      JSON.parse(
        (await readPacket(desk, on(desk, onMatter?.id ?? ""), true)).split(
          "\n"
        )[1] ?? ""
      )
    ).toMatchObject({
      goal: { text: "The cake is collected" },
      id: "matter_00000000a001",
      name: "Test bakery order",
      nextStep: {
        by: "life",
        kind: "do",
        text: "Ask the bakery for the pickup day",
      },
      status: "moving",
    });

    const since = new Date(clock().getTime() - MIN).toISOString();
    postReportLine(desk.db, {
      day: "2026-11-18",
      line: "Test plan ready",
      link: "https://example.com/plan",
      source: "test-plan",
    });
    const { rows } = await readAgentSection(since);
    expect(rows).toContainEqual({
      name: "test-plan · 2026-11-18",
      relation: "Test plan ready · https://example.com/plan",
    });
    // The desk health rows close the section, then the people rows: the number of matters that need him, always.
    expect(rows.filter((x) => !x.name.startsWith("People")).at(-1)?.name).toBe(
      "Desk health · needs you"
    );
    expect(
      rows.findIndex((x) => x.name.startsWith("People")) === -1 ||
        rows.findIndex((x) => x.name.startsWith("People")) >
          rows.findIndex((x) => x.name === "Desk health · needs you")
    ).toBe(true);
    expect(rows.find((x) => x.name.startsWith(`${onMatter?.id} `))?.name).toBe(
      `${onMatter?.id} [waiting] Test bakery order`
    );
    // The desk's helper is not running: the card says so, red.
    expect(deskCard(clock().getTime())).toMatchObject({
      tone: "bad",
      word: "not running",
    });
  } finally {
    book.mockRestore();
    both.mockRestore();
  }
});

test("the desk off breaks no read: each says so, and his word is refused", async () => {
  setSettings({ desk: null });
  expect((await readRegisteredAgents()).desk).toBe("off");
  const matters = await import("../memory/matters/matters");
  const read = spyOn(matters, "readMatterBookAndRecords");
  expect((await readAgentSection(clock().toISOString())).rows).toEqual([]);
  // A desk that is off costs no read of the book.
  expect(read).not.toHaveBeenCalled();
  read.mockRestore();
  expect(readAgentsOnSteps([STEP], people)).toEqual([]);
  expect(deskCard(clock().getTime())).toMatchObject({
    tone: "idle",
    word: "off",
  });
  await expect(
    changeRegisteredAgent({
      action: "stop",
      agent: "agt_000000000001",
      said: "Test: stop",
    })
  ).rejects.toThrow("Not done:");
});

test("its store unreadable, the reads say so and the report still has its section", async () => {
  setSettings({ desk: { runtimes: {} } });
  desk.db.close();
  for (const f of ["", "-wal", "-shm"]) {
    rmSync(`${DESK_STORE}${f}`, { force: true });
  }
  writeFileSync(DESK_STORE, "not a store");
  const r = await readRegisteredAgents();
  expect(r.desk).toBe("unreadable");
  expect((await readAgentSection(clock().toISOString())).rows).toEqual([
    { name: "Desk", relation: "its store could not be read" },
  ]);
  expect(readAgentsOnSteps([STEP], people)).toEqual([]);
  expect(deskCard(clock().getTime())).toMatchObject({
    tone: "bad",
    word: "unreadable",
  });
});
