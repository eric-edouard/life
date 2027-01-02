import { afterEach, expect, setSystemTime, test } from "bun:test";

import {
  agentOf,
  currentAssignmentOf,
} from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import { agentsNow } from "../../host/agents/agents-now";
import type { AgentChange } from "../../records/registered-agent";
import { register } from "../assignments/assignment-writes";
import { writeQuietLine } from "../store/assignment-store-writes";
import {
  matterView,
  seeding,
  withMatters,
} from "../test-support/test-agent-service";
import { setupOversight } from "../test-support/test-oversight";

afterEach(() => {
  setSystemTime();
});

const { applied, agentService, folder, nextWords } = setupOversight();
const worker = register(agentService, {
  brief: "Test worker",
  runtime: "claude",
});

/** Starts an agent on `subject` and returns its id; the clock is frozen so a stop time can be compared. */
async function startedOn(subject: Partial<AgentChange>) {
  setSystemTime(new Date(clock()));
  const r = await applied({
    action: "start",
    folder,
    runtime: "claude",
    ...subject,
  });
  return r?.agent_id ?? "";
}
const stopped = async (id: string) => {
  await applied({ action: "stop", agent: id });
  return agentOf(agentService.db, id);
};

test("a stopped agent stays stopped when another starts; a stopped agent on a matter is handed over when he starts that matter", async () => {
  const a = await startedOn({ name: "Test hand" });
  expect((await stopped(a))?.stopped_at).toBe(clock().toISOString());
  await startedOn({ name: "Test hand" });
  expect(agentOf(agentService.db, a)?.status).toBe("stopped");
  // A stopped agent on a matter is handed over to the agent his Start gives the matter to.
  const step = "obs_00000000a2a1";
  const matter = "matter_00000000a2a1";
  const m = await startedOn({});
  await applied({ action: "re_point", agent: m, matter, steps: [step] });
  await stopped(m);
  let replacement = "";
  await withMatters([matterView(matter, [step])], async () => {
    replacement = await startedOn({ matter, steps: [step] });
  });
  expect(replacement).not.toBe(m);
  expect(replacement).not.toBe(worker);
  expect(agentOf(agentService.db, m)?.outcome).toBe(
    `replaced by ${replacement}`
  );
});

test("a stopped agent re-pointed onto a matter stays stopped; resume clears its stop time", async () => {
  const c = await startedOn({ name: "Test other" });
  await stopped(c);
  await applied({
    action: "re_point",
    agent: c,
    matter: "matter_00000000a2b1",
    steps: ["obs_00000000a2b1"],
  });
  expect(agentOf(agentService.db, c)?.status).toBe("stopped");
  expect((await applied({ action: "resume", agent: c }))?.error).toBeNull();
  expect(agentOf(agentService.db, c)?.stopped_at).toBeNull();
  await stopped(c);
  expect(
    agentsNow(agentService.db, clock().getTime()).find((x) => x.id === c)
      ?.statusSince
  ).toBe(clock().toISOString());
});

test("a re-pointed agent shows no doing from its old subject", async () => {
  const c = await startedOn({ name: "Test re-pointed" });
  const doingOf = () =>
    agentsNow(agentService.db, clock().getTime()).find((x) => x.id === c)
      ?.doing;
  writeQuietLine(
    agentService.db,
    currentAssignmentOf(agentService.db, c)?.id ?? "",
    { doing: "Test: sorting the old folder" },
    clock()
  );
  expect(doingOf()).toBe("Test: sorting the old folder");
  await applied({
    action: "re_point",
    agent: c,
    matter: "matter_00000000a2c1",
    steps: ["obs_00000000a2c1"],
  });
  expect(doingOf()).toBeNull();
});

// The confirming round on #810: a resume at the cap hid another agent's assignments from the clock.
test("a resume while 200 agents are active is refused, saying why", async () => {
  const c = await startedOn({ name: "Test capped" });
  await stopped(c);
  const active = () =>
    agentService.db
      .query<{ n: number }, []>(
        "select count(*) as n from agent where status = 'active'"
      )
      .get()?.n ?? 0;
  const filler: string[] = [];
  while (active() < 200) {
    const id = `agt_${(0xf_00 + filler.length).toString(16).padStart(12, "0")}`;
    seeding(agentService.db).run(
      "insert into agent (id, brief, runtime, folder, status, created_at) values (?, 'Test brief', 'claude', ?, 'active', ?)",
      [id, folder, clock().toISOString()]
    );
    filler.push(id);
  }
  try {
    expect((await applied({ action: "resume", agent: c }))?.error).toBe(
      "the agent service keeps 200 agents active at most"
    );
    expect(agentOf(agentService.db, c)?.status).toBe("stopped");
  } finally {
    seeding(agentService.db).run(
      `delete from agent where id in (${filler.map(() => "?").join(",")})`,
      filler
    );
  }
});

test("a start that returns the existing agent (active, same words) hands nothing over", async () => {
  const d = await startedOn({ name: "Test repeat" });
  const e = await startedOn({ name: "Test repeat" });
  await stopped(e);
  seeding(agentService.db).run("update agent set brief = ? where id = ?", [
    nextWords(),
    d,
  ]);
  expect(await startedOn({ name: "Test repeat" })).toBe(d);
  expect(agentOf(agentService.db, e)?.status).toBe("stopped");
});
