import { expect, setSystemTime, test } from "bun:test";
import { clock } from "../core/clock";
import { agentOf, currentAssignmentOf } from "../desk-store/desk-read";
import { agentsNow } from "../host/agents-now";
import { RegisteredAgentChange } from "../host/change-registered-agent";
import type { AgentChange } from "../records/registered-agent";
import { register } from "./assignments/assignment-writes";
import { writeQuietLine } from "./store/desk-writes";
import { matterView, withMatters } from "./test-support/test-desk";
import { setupOversight } from "./test-support/test-oversight";

const { applied, desk, folder, nextWords } = setupOversight();
const worker = register(desk, { brief: "Test worker", runtime: "claude" });

/** Starts an agent on `subject` and returns its id; the clock is frozen so a stop time can be compared. */
async function startedOn(subject: Partial<AgentChange>) {
  setSystemTime(new Date(clock().getTime()));
  const r = await applied({
    action: "start",
    folder,
    runtime: "claude",
    ...subject,
  } as AgentChange);
  return r?.agent_id ?? "";
}
const stopped = async (id: string) => {
  await applied({ action: "stop", agent: id });
  return agentOf(desk.db, id);
};

test("a stopped agent stays stopped when another starts; a stopped agent on a matter is handed over when he starts that matter", async () => {
  const a = await startedOn({ name: "Test hand" });
  expect((await stopped(a))?.stopped_at).toBe(clock().toISOString());
  await startedOn({ name: "Test hand" });
  expect(agentOf(desk.db, a)?.status).toBe("stopped");
  // A stopped agent on a matter is handed over to the agent his Start gives the matter to.
  const step = "obs_00000000a2a1";
  const matter = "matter_00000000a2a1";
  const m = await startedOn({});
  await applied({ action: "re_point", agent: m, matter, steps: [step] });
  await stopped(m);
  await withMatters([matterView(matter, [step])], async () => {
    expect(await startedOn({ matter, steps: [step] })).toBe(worker);
  });
  expect(agentOf(desk.db, m)?.outcome).toBe(`replaced by ${worker}`);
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
  expect(agentOf(desk.db, c)?.status).toBe("stopped");
  expect((await applied({ action: "resume", agent: c }))?.error).toBeNull();
  expect(agentOf(desk.db, c)?.stopped_at).toBeNull();
  await stopped(c);
  expect(
    agentsNow(desk.db, clock().getTime()).find((x) => x.id === c)?.statusSince
  ).toBe(clock().toISOString());
});

test("a re-pointed agent shows no doing from its old subject", async () => {
  const c = await startedOn({ name: "Test re-pointed" });
  const doingOf = () =>
    agentsNow(desk.db, clock().getTime()).find((x) => x.id === c)?.doing;
  writeQuietLine(
    desk.db,
    currentAssignmentOf(desk.db, c)?.id ?? "",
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
test("a resume while 50 agents are active is refused, saying why", async () => {
  const c = await startedOn({ name: "Test capped" });
  await stopped(c);
  const active = () =>
    desk.db
      .query<{ n: number }, []>(
        "select count(*) as n from agent where status = 'active'"
      )
      .get()?.n ?? 0;
  const filler: string[] = [];
  while (active() < 50) {
    const id = `agt_${(0xf_00 + filler.length).toString(16).padStart(12, "0")}`;
    desk.db.run(
      "insert into agent (id, brief, runtime, folder, status, created_at) values (?, 'Test brief', 'claude', ?, 'active', ?)",
      [id, folder, clock().toISOString()]
    );
    filler.push(id);
  }
  try {
    expect((await applied({ action: "resume", agent: c }))?.error).toBe(
      "the desk keeps 50 agents active at most"
    );
    expect(agentOf(desk.db, c)?.status).toBe("stopped");
  } finally {
    desk.db.run(
      `delete from agent where id in (${filler.map(() => "?").join(",")})`,
      filler
    );
  }
});

test("a start that returns the existing agent (active, same words) hands nothing over", async () => {
  const d = await startedOn({ name: "Test repeat" });
  const e = await startedOn({ name: "Test repeat" });
  await stopped(e);
  desk.db.run("update agent set brief = ? where id = ?", [nextWords(), d]);
  expect(await startedOn({ name: "Test repeat" })).toBe(d);
  expect(agentOf(desk.db, e)?.status).toBe("stopped");
});

// Regression: the boolean `personal` (a cached schema sent "true") and the retired role: an old form is refused by the
// connector and by the desk, never applied.
test("a change in an old form (the Personal flag, a role) is refused by the connector and by the desk", async () => {
  const mine = await startedOn({});
  for (const old of [
    { personal: true },
    { personal: "true" },
    { role: "personal" },
  ]) {
    const change = { action: "re_point", agent: mine, ...old };
    expect(
      RegisteredAgentChange.safeParse({ ...change, said: "Test: be my agent" })
        .success
    ).toBe(false);
    // biome-ignore lint/performance/noAwaitInLoops: his asks apply in the order he gave them
    expect((await applied(change as never))?.error).toStartWith(
      "only a change from `change_registered_agent`"
    );
  }
  expect(agentOf(desk.db, mine)?.role).toBeNull();
});
