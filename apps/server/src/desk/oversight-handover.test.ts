import { expect, setSystemTime, test } from "bun:test";
import { clock } from "../core/clock";
import { agentOf } from "../desk-store/desk-read";
import { agentsNow } from "../host/agents-now";
import { RegisteredAgentChange } from "../host/change-registered-agent";
import type { AgentChange } from "../records/registered-agent";
import { register } from "./door/agent-actions";
import {
  matterView,
  toDo,
  withBook,
  withMatters,
} from "./test-support/test-desk";
import { setupOversight } from "./test-support/test-oversight";

const { applied, desk, folder, nextWords } = setupOversight();
const personal = register(desk, {
  brief: "Test personal",
  role: "personal",
  runtime: "claude",
});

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

test("stopping a legacy project agent keeps it stopped when another profile starts; a stopped agent on a matter is handed over when he starts that matter", async () => {
  const a = await startedOn({ project: "test-hand" });
  desk.db.run("update agent set project = 'test-hand' where id = ?", [a]);
  expect((await stopped(a))?.stopped_at).toBe(clock().toISOString());
  const b = await startedOn({ project: "test-hand" });
  // Existing stopped project agents stay stopped (C1 invariant: no project-agent replacement).
  expect(agentOf(desk.db, a)?.status).toBe("stopped");
  expect(agentOf(desk.db, b)?.project).toBeNull();
  // A stopped agent on a matter is handed over to the agent his Start gives the matter to.
  const step = "obs_00000000a2a1";
  const m = await startedOn({});
  await applied({ action: "re_point", agent: m, steps: [step] });
  await stopped(m);
  await withMatters([matterView("matter_00000000a2a1", [step])], async () => {
    expect(await startedOn({ steps: [step] })).toBe(personal);
  });
  expect(agentOf(desk.db, m)?.outcome).toBe(`replaced by ${personal}`);
});

test("a stopped agent re-pointed onto a project with an active agent stays stopped; resume clears its stop time", async () => {
  const c = await startedOn({ project: "test-other" });
  await stopped(c);
  await applied({ action: "re_point", agent: c, project: "test-hand" });
  expect(agentOf(desk.db, c)?.status).toBe("stopped");
  expect((await applied({ action: "resume", agent: c }))?.error).toBeNull();
  expect(agentOf(desk.db, c)?.stopped_at).toBeNull();
  await stopped(c);
  expect(
    agentsNow(desk.db, clock().getTime()).find((x) => x.id === c)?.statusSince
  ).toBe(clock().toISOString());
});

// The confirming round on #810: a resume at the cap hid another agent's assignments from the clock.
test("a resume while 50 agents are active is refused, saying why", async () => {
  const c = await startedOn({ project: "test-capped" });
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
  const d = await startedOn({ project: "test-repeat" });
  const e = await startedOn({ project: "test-repeat" });
  await stopped(e);
  desk.db.run("update agent set brief = ? where id = ?", [nextWords(), d]);
  expect(await startedOn({ project: "test-repeat" })).toBe(d);
  expect(agentOf(desk.db, e)?.status).toBe("stopped");
});

// His word of 21 Nov 2026: an agent he started himself becomes the Personal agent through his word, never an edit of the store.
// Regression: the boolean `personal` (a cached schema sent "true"); the role is a string, as the store holds it.
test("re_point with role personal marks an existing agent as the Personal agent, a second refused, the old boolean refused", async () => {
  desk.embedder = null;
  // This file's Personal agent is ended for the test, so none holds the role.
  desk.db.run("update agent set status = 'ended' where id = ?", [personal]);
  const step = "obs_00000000a3c1";
  try {
    await withBook(
      [toDo(step, "I'll call the tuner")],
      { id: "matter_00000000a3c1", steps: [step] },
      async () => {
        const own = "obs_00000000a3c2";
        const mine = register(desk, {
          brief: "Test brief: the piano",
          runtime: "claude",
          steps: [own],
        });
        // The old boolean and the string a cached schema sent: refused by the connector; by the desk in words he acts on.
        const oldFlag = (flag: unknown) => ({
          action: "re_point",
          agent: mine,
          personal: flag,
        });
        for (const flag of [true, "true"]) {
          expect(
            RegisteredAgentChange.safeParse({
              ...oldFlag(flag),
              said: "Test: be my Personal agent",
            }).success
          ).toBe(false);
        }
        for (const flag of [true, "true"]) {
          // biome-ignore lint/performance/noAwaitInLoops: his asks apply in the order he gave them
          expect((await applied(oldFlag(flag) as never))?.error).toBe(
            'asked in an old form: ask again with role "personal"'
          );
        }
        expect(
          (await applied({ action: "re_point", agent: mine, role: "personal" }))
            ?.error
        ).toBeNull();
        expect(agentOf(desk.db, mine)).toMatchObject({
          project: null,
          role: "personal",
          status: "active",
        });
        // It now has its own assignment beside its matter's.
        const assignmentsOf = (id: string) =>
          desk.db
            .query<{ steps: number }, [string]>(
              "select (select count(*) from anchor n where n.assignment_id = s.id) as steps from assignment s where s.agent_id = ? and s.closed_at is null"
            )
            .all(id)
            .map((r) => r.steps)
            .toSorted();
        expect(assignmentsOf(mine)).toEqual([0, 1]);
        const other = await startedOn({});
        expect(
          (
            await applied({
              action: "re_point",
              agent: other,
              role: "personal",
            })
          )?.error
        ).toBe(`the Personal agent is ${mine} (active)`);
        desk.db.run("update agent set status = 'ended' where id = ?", [mine]);
      }
    );
  } finally {
    desk.db.run("update agent set status = 'active' where id = ?", [personal]);
    desk.embedder = undefined;
  }
});
