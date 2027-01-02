import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { z } from "zod";

import { openTurn } from "../../agent-service-reads/agent-service-read";
import { openAssignmentOfMatter } from "../../agent-service-reads/assignment-reads";
import { readForwardedOwnerAsk } from "../../agent-service-reads/forwarded-ask-reads";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { untilAnswers } from "../../core/proc";
import { setSettings } from "../../core/settings";
import { ASK_TOLD } from "../../events/events";
import { changeRegisteredAgent } from "../../host/agents/change-registered-agent";
import { readCorrections } from "../../memory/corrections/corrections";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { tick } from "../agent-service-cycle";
import { settleAgentTurn } from "../agent-turns/settle-agent-turn";
import { register } from "../assignments/assignment-writes";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { matterView, seeding } from "../test-support/test-agent-service";
import { ticking } from "../test-support/test-ticker";
import { receiveSpokenAndForwardedOwnerAsks } from "./spoken-and-told-ask-intake";

// `change_registered_agent`'s answer: a start's stages as the agent service's facts are written, from a made-up store and the
// fake runtime. The agent service ticks here as its clock does: his word applied, then the turns due.

const folder = mkdtempSync(join(tmpdir(), "life-start-"));
const fake = fakeRuntime();
let agentService: AgentService;
let worker = "";
const matter = (n: number) => ({
  ...matterView(`matter_00000000c00${n}`, []),
  name: `Test matter ${n}`,
  steps: [
    {
      at: "2026-11-17T01:00:00Z",
      day: "2026-11-17",
      kind: "to_do" as const,
      quote: "",
      ref: `obs_00000000c10${n}`,
      text: `Test step ${n}`,
    },
  ],
});

/** Matter 5's goal is Life's. */
const lifeGoal = {
  at: "2026-11-17T02:00:00Z",
  by: "life" as const,
  text: "Test: Life's goal",
};

/** The matter-directions recorded, without their stamps. */
const goalsSaved = () =>
  readCorrections().map(({ at: _a, schemaVersion: _v, ...c }) => c);

let book: { mockRestore: () => void };

beforeAll(async () => {
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  rmSync(CORRECTIONS, { force: true });
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  agentService = {
    db: openAgentServiceStore(),
    runtimes: { claude: fake.runtime },
  };
  // The worker takes every matter here (none has a project); its own listening waits.
  worker = register(agentService, {
    brief: "Test: a worker",
    folder,
    runtime: "claude",
  });
  seeding(agentService.db).run(
    "update assignment set wait_until = ? where agent_id = ?",
    ["2099-01-01T00:00:00.000Z", worker]
  );
  book = spyOn(
    await import("../../memory/matters/matters"),
    "readMatterBook"
  ).mockResolvedValue([
    ...[1, 2, 3, 4].map(matter),
    { ...matter(5), goal: lifeGoal },
  ]);
});

afterAll(() => {
  // Restored: a later file's matters are its own (a leaked book hid them).
  book.mockRestore();
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  rmSync(CORRECTIONS, { force: true });
  setSettings({ agentService: null });
});

// Its asks go through `changeRegisteredAgent`, so they carry the connector's own ref (`connector:<ms>`, set by production).
// The ask id is that ref's alone, so another file's ask in the same millisecond (or this file's, on a frozen clock) shares it.
/** A start on matter `n`, the agent service ticking on a timer unless the test drives it; the steps it reports, in order. */
async function start(
  n: number,
  said: string,
  limitMs = 5000,
  isAutomatic = true
) {
  const steps: Record<string, unknown>[] = [];
  const stop = isAutomatic ? ticking(agentService) : undefined;
  const result = await changeRegisteredAgent(
    {
      action: "start",
      folder,
      said,
      step: `obs_00000000c10${n}`,
    },
    {
      reader: { clientId: "test", kind: "app" as const },
      report: (s) => {
        steps.push(s);
      },
    },
    limitMs
  );
  await stop?.();
  // Its turn ends: the worker runs one turn at a time, and the next start's first turn must begin.
  for (const session of fake.sessions.values()) {
    session.running = false;
  }
  // With a wait set: a turn that ends with none is reminded, and runs again.
  seeding(agentService.db).run(
    "update turn set outcome = 'waited' where agent_id = ? and ended_at is null",
    [worker]
  );
  await settleAgentTurn(
    agentService,
    openTurn(agentService.db, worker)?.id ?? 0,
    {
      ok: true,
    }
  );
  return { result, steps };
}

// Regression case: start-words-brief-not-goal (#2905): Start's words reach the agent as `said` verbatim,
// never saved as a matter-direction goal correction.
test("start-words-brief-not-goal: a start on a matter reports its stages, passes his words as said, and saves no goal correction", async () => {
  const { result, steps } = await start(1, "Test: watch matter 1");
  expect(steps.map((s) => s.step ?? "plan")).toEqual([
    "plan",
    "agent_service_accepted",
    "session_open",
    "turn_begun",
  ]);
  expect(steps[0]).toEqual({
    limitSeconds: 5,
    plan: ["agent_service_accepted", "session_open", "turn_begun"],
  });
  expect(goalsSaved()).toEqual([]);
  expect(
    openAssignmentOfMatter(agentService.db, "matter_00000000c001")?.said
  ).toBe("Test: watch matter 1");
  // The receipt names its work, so what the owner adds later reaches it (`forward_owner_ask_to_agent` `to`).
  expect(result).toMatchObject({
    action: "start",
    assignment: openAssignmentOfMatter(agentService.db, "matter_00000000c001")
      ?.id,
    failed: null,
    nothingRunning: false,
    state: "started",
  });
  const r = z
    .object({
      agent: z.string(),
      stages: z.array(
        z.object({ session: z.string().optional(), stage: z.string() })
      ),
    })
    .parse(result);
  expect(r.stages.map((s) => s.stage)).toEqual([
    "agent_service_accepted",
    "session_open",
    "turn_begun",
  ]);
  expect(r.stages[1]?.session).toBe(`${r.agent}-1`);
  expectWire("change_registered_agent_started", result, true);
});

test("a repeat of the same start answers with the same agent's stages and starts nothing", async () => {
  using poll = spyOn(Bun, "sleep");
  poll.mockImplementation(() => tick(agentService, false));
  const before = fake.sessions.size;
  const first = await start(1, "Test: watch matter 1", undefined, false);
  expect(first.result).toMatchObject({ state: "started" });
  expect(fake.sessions.size).toBe(before);
  const again = await start(1, "Test: watch matter 1", undefined, false);
  expect(z.object({ agent: z.string() }).parse(again.result).agent).toBe(
    z.object({ agent: z.string() }).parse(first.result).agent
  );
});

// Regression (solocal-parity-2026-12-09): a tactical follow-up start on a matter leaves its goal untouched.
test("solocal-parity-2026-12-09: a start with different words on a matter leaves its goal untouched", async () => {
  const before = goalsSaved().length;
  const { result } = await start(5, "Use the browser tool");
  expect(result).toMatchObject({ state: "started" });
  expect(goalsSaved()).toHaveLength(before);
});

test("a runtime that does not answer is not_started at its stage, with nothing running", async () => {
  fake.blocked = "claude: command not found";
  // A new agent needs its runtime, or else pi (a matter's start does not), while no worker is active.
  seeding(agentService.db).run(
    "update agent set status = 'ended' where id = ?",
    [worker]
  );
  const stop = ticking(agentService, 300);
  const result = await changeRegisteredAgent(
    { action: "start", said: "Test: be my new agent" },
    {
      reader: { clientId: "test", kind: "app" as const },
      report: () => undefined,
    },
    5000
  );
  await stop();
  seeding(agentService.db).run(
    "update agent set status = 'active' where id = ?",
    [worker]
  );
  fake.blocked = undefined;
  expect(result).toMatchObject({
    agent: null,
    failed: {
      reason: "claude does not answer: claude: command not found",
      stage: "agent_service_accepted",
    },
    nothingRunning: true,
    stages: [],
    state: "not_started",
  });
  expectWire("change_registered_agent_not_started", result, true);
});

test("a first turn that never begins is not_started at turn_begun: its assignment is closed, its agent stays", async () => {
  fake.holdBegun();
  const said = fake.said.length;
  const started = start(3, "Test: watch matter 3");
  // Its run ends before it began, once launched (a loaded Mac launches it late).
  await untilAnswers(
    () => Promise.resolve(fake.said.length > said || undefined),
    "the turn's launch",
    20_000,
    20
  );
  fake.exit(fake.said.at(-1)?.ref ?? "", false);
  const { result } = await started;
  expect(result).toMatchObject({
    failed: {
      reason: "its first turn ended before it began",
      stage: "turn_begun",
    },
    nothingRunning: true,
    state: "not_started",
  });
  expect(
    z.object({ stages: z.array(z.unknown()) }).parse(result).stages
  ).toHaveLength(2);
  expect(
    agentService.db.query("select status from agent where id = ?").get(worker)
  ).toEqual({
    status: "active",
  });
});

test("an agent service that does not act within the limit is unconfirmed, at the stage reached", async () => {
  using poll = spyOn(Bun, "sleep");
  poll.mockResolvedValue(undefined);
  const { result } = await start(4, "Test: watch matter 4", 1000, false);
  expect(result).toMatchObject({
    failed: {
      reason: "no answer from the agent service in 1 s",
      stage: "agent_service_accepted",
    },
    nothingRunning: false,
    state: "unconfirmed",
  });
});

test("a start on a matter already held answers with the agent that holds it and hands its new words through the told-ask intake", async () => {
  const holder = openAssignmentOfMatter(
    agentService.db,
    "matter_00000000c001"
  )?.agent_id;
  expect(holder).toBeTruthy();
  const { result } = await start(1, "Test: other words on matter 1");
  expect(result).toMatchObject({
    agent: holder,
    failed: null,
    runtime: "claude",
    state: "started",
  });
  await receiveSpokenAndForwardedOwnerAsks(agentService);
  const open = openAssignmentOfMatter(agentService.db, "matter_00000000c001");
  expect(open?.agent_id).toBe(holder);
  const row = agentService.db
    .query<{ event_id: string }, [string, string]>(
      "select event_id from event where name = ? and assignment_id = ? order by rowid desc limit 1"
    )
    .get(ASK_TOLD, open?.id ?? "");
  expect(row?.event_id).toBeTruthy();
  if (!open) {
    throw new Error("expected open assignment");
  }
  expect(
    readForwardedOwnerAsk(agentService, open, row?.event_id ?? "")
  ).toMatchObject({
    words: "Test: other words on matter 1",
  });
});

test("stop answers done, with no stages", async () => {
  const id = z
    .object({ agent: z.string() })
    .parse((await start(1, "Test: watch matter 1")).result);
  using poll = spyOn(Bun, "sleep");
  poll.mockImplementation(() => tick(agentService, false));
  const stopped = await changeRegisteredAgent({
    action: "stop",
    agent: id.agent,
    said: "Test: stop it",
  });
  expect(stopped).toEqual({ action: "stop", agent: id.agent, state: "done" });
});

// Regression case move-refused-answered: a refused move answered "asked", and its refusal reached no one.
test("move-refused-answered: a move answers asked once taken, and why when refused", async () => {
  const move = {
    action: "hand_over" as const,
    agent: worker,
    said: "Test: move it",
  };
  // The stop above.
  seeding(agentService.db).run(
    "update agent set status = 'active' where id = ?",
    [worker]
  );
  using poll = spyOn(Bun, "sleep");
  poll.mockImplementation(() => tick(agentService, false));
  await expect(
    changeRegisteredAgent({ ...move, runtime: "claude" })
  ).rejects.toThrow("Not done: It is already on Claude.");

  agentService.runtimes.codex = fakeRuntime().runtime;
  const taken = await changeRegisteredAgent({
    ...move,
    runtime: "codex",
  });
  expect(taken).toMatchObject({ agent: worker, state: "asked" });
  expect("move" in taken && taken.move).toStartWith("entry_");
});

test("a move the agent service did not read within the limit is unconfirmed", async () => {
  using poll = spyOn(Bun, "sleep");
  poll.mockResolvedValue(undefined);
  expect(
    await changeRegisteredAgent(
      {
        action: "hand_over",
        agent: worker,
        runtime: "claude",
        said: "Test: move it back",
      },
      undefined,
      1000
    )
  ).toMatchObject({ action: "hand_over", state: "unconfirmed" });
});

test("his own app's move answers asked at once: it follows the move by its id", async () => {
  using poll = spyOn(Bun, "sleep");
  const asked = await changeRegisteredAgent(
    {
      action: "hand_over",
      agent: worker,
      runtime: "claude",
      said: "Test: move it back",
    },
    {
      isHisPhone: true,
      reader: { clientId: "test", kind: "app" as const },
      report: () => undefined,
    }
  );
  expect(asked).toMatchObject({ agent: worker, state: "asked" });
  expect("move" in asked && asked.move).toStartWith("entry_");
  expect(poll).not.toHaveBeenCalled();
});
