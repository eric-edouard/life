import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  openAssignmentOfMatter,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { cannotRunName } from "../../agent-service-reads/cannot-run";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import {
  changeRegisteredAgent,
  startOnOwnerAsk,
} from "../../host/agents/change-registered-agent";
import { LEDGER } from "../../memory/store/memory-paths";
import { tick } from "../agent-service-cycle";
import { register } from "../assignments/assignment-writes";
import { receiveSpokenAndForwardedOwnerAsks } from "../main-session/spoken-and-told-ask-intake";
import { openEntry } from "../main-session/thread-entries";
import type { AgentService } from "../store/agent-service-writes";
import {
  openAgentServiceStore,
  saveCursor,
} from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import {
  flush,
  matterView,
  on,
  seeding,
  waitAssignments,
  withMatters,
} from "../test-support/test-agent-service";

// A start from Ask Life is handed on, never waited for (plan/2026-12-29-main-session-chief-of-staff.md): what its receipt
// says, which worker takes it, and that work which never began is said once in his conversation. Regression case:
// start-unconfirmed-busy-worker, 28 Dec 2026: three starts on a matter waited 20 s each and came back `unconfirmed`.

const MATTER = "matter_00000000e001";
const OTHER = "matter_00000000e002";
const views = [
  matterView(MATTER, ["obs_00000000e001"]),
  matterView(OTHER, ["obs_00000000e002"]),
];
const folder = mkdtempSync(join(tmpdir(), "life-handed-"));
let fake: ReturnType<typeof fakeRuntime>;
let other: ReturnType<typeof fakeRuntime>;
let agentService: AgentService;
let older = "";
let newer = "";

const clear = () => {
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
};

const worker = (name: string, runtime = "claude") => {
  const id = register(agentService, {
    brief: `Test brief: ${name}`,
    folder,
    name,
    runtime,
  });
  waitAssignments(agentService, on(agentService, id).id);
  return id;
};

beforeEach(() => {
  clear();
  // Another test's asks are not this store's.
  rmSync(LEDGER, { force: true });
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "test-model" },
    },
  });
  fake = fakeRuntime();
  other = fakeRuntime();
  agentService = {
    db: openAgentServiceStore(),
    embedder: null,
    runtimes: { claude: fake.runtime, codex: other.runtime },
  };
  older = worker("Older");
  newer = worker("Newer");
});

afterAll(() => {
  clear();
  rmSync(folder, { force: true, recursive: true });
  setSettings({ agentService: null });
});

let asked = 0;
/** His words in Ask Life start a worker, the agent service ticking as the call waits. */
async function handOn(
  said: string,
  more: Partial<Parameters<typeof startOnOwnerAsk>[0]> = {}
) {
  asked += 1;
  const entry = openEntry(agentService.db, { words: said });
  using poll = spyOn(Bun, "sleep");
  poll.mockImplementation(() => tick(agentService, false));
  const receipt = await withMatters(views, () =>
    startOnOwnerAsk(
      { action: "start", said, step: MATTER, ...more },
      { reader: { clientId: "life", kind: "app" }, report: () => undefined },
      { entry, ref: `thread:start-handed-${asked}` },
      2000
    )
  );
  return { entry, receipt };
}

/** What his conversation holds after his ask `entry`. */
const toldAfter = (entry: number) =>
  agentService.db
    .query<{ text: string }, [number]>(
      "select coalesce(error, answer) as text from thread_entry where follows = ? order by id"
    )
    .all(entry)
    .map((r) => r.text);

const busy = (agent: string) => {
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at) values (?, ?, 'event', ?, ?)",
    [
      agent,
      on(agentService, agent).id,
      new Date().toISOString(),
      new Date().toISOString(),
    ]
  );
};

/** The workers on the other AI, so that one alone can be blocked. */
const onCodex = () => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "codex", model: "test-model" },
      roleSelections: { main: { instanceId: "claude", model: "test-model" } },
    },
  });
  seeding(agentService.db).run("update agent set runtime = 'codex'");
};

test("a start is handed at once, before its first turn begins", async () => {
  fake.holdBegun();
  const { receipt } = await handOn("Test: follow the oven");
  const open = openAssignmentOfMatter(agentService.db, MATTER);
  expect(receipt).toMatchObject({
    agent: open?.agent_id,
    assignment: open?.id,
    state: "handed",
  });
  expect(receipt.agent).not.toBeNull();
  expect([older, newer]).not.toContain(receipt.agent);
  expect(receipt).toHaveProperty("next");
  expect("result" in receipt && receipt.result).toContain(
    "arrives in this conversation by itself"
  );
});

test("a new worker takes an unowned matter even when others are busy; an explicit pick that is busy says it waits", async () => {
  busy(older);
  const first = await handOn("Test: follow the oven");
  expect(first.receipt.agent).not.toBeNull();
  expect([older, newer]).not.toContain(first.receipt.agent);
  expect("next" in first.receipt && first.receipt.next).not.toStartWith(
    "waits:"
  );
  if (!openTurn(agentService.db, older)) {
    busy(older);
  }
  const { receipt } = await handOn("Test: follow the hedge", {
    agent: older,
    step: OTHER,
  });
  expect(receipt.agent).toBe(older);
  expect("next" in receipt && receipt.next).toStartWith("waits:");
});

test("two starts in a row never share a worker, before either has begun", async () => {
  fake.holdBegun();
  const first = await handOn("Test: follow the oven");
  const second = await handOn("Test: follow the hedge", { step: OTHER });
  expect(first.receipt.agent).not.toBeNull();
  expect(second.receipt.agent).not.toBeNull();
  expect(first.receipt.agent).not.toBe(second.receipt.agent);
  expect([older, newer]).not.toContain(first.receipt.agent);
  expect([older, newer]).not.toContain(second.receipt.agent);
});

test("his own pick wins over a free worker", async () => {
  busy(newer);
  expect(
    (await handOn("Test: follow the oven", { agent: newer })).receipt.agent
  ).toBe(newer);
});

test("a matter's last worker keeps it while busy, not while its starts are refused", async () => {
  const db = agentService.db;
  seeding(db).run(
    "insert into assignment (id, agent_id, matter_id, opened_at, closed_at, opened_by) values ('asg_test_last', ?, ?, ?, ?, 'owner')",
    [newer, MATTER, "2026-11-01T00:00:00.000Z", "2026-11-02T00:00:00.000Z"]
  );
  busy(newer);
  expect((await handOn("Test: follow the oven")).receipt.agent).toBe(newer);
  seeding(db).run("update assignment set closed_at = ? where matter_id = ?", [
    new Date().toISOString(),
    MATTER,
  ]);
  const at = new Date().toISOString();
  saveCursor(
    db,
    cannotRunName(newer),
    JSON.stringify({ kind: "computer", last: at, reason: "test", since: at })
  );
  const again = await handOn("Test: follow it again");
  expect(again.receipt.agent).not.toBeNull();
  expect([older, newer]).not.toContain(again.receipt.agent);
});

test("a worker whose AI can't run is refused with its reason, and nothing is opened or told", async () => {
  onCodex();
  other.blocked = "codex: signed out";
  const { entry, receipt } = await handOn("Test: follow the oven");
  expect(receipt).toMatchObject({ agent: null, state: "not_started" });
  expect("failed" in receipt && receipt.failed?.reason).not.toBe("");
  expect(openAssignmentOfMatter(agentService.db, MATTER)).toBeNull();
  expect(toldAfter(entry)).toEqual([]);
});

test("a matter's present holder that can't run is refused too, its work left open", async () => {
  onCodex();
  await handOn("Test: follow the oven");
  const held = openAssignmentOfMatter(agentService.db, MATTER)?.id;
  other.blocked = "codex: signed out";
  const { receipt } = await handOn("Test: and the door");
  expect(receipt.state).toBe("not_started");
  expect(openAssignmentOfMatter(agentService.db, MATTER)?.id).toBe(held);
});

test("a worker whose folder is gone is refused", async () => {
  seeding(agentService.db).run("update agent set folder = ?", [
    join(folder, "gone"),
  ]);
  const { receipt } = await handOn("Test: follow the oven", { agent: older });
  expect(receipt.state).toBe("not_started");
  expect("failed" in receipt && receipt.failed?.reason).toContain("folder");
});

test("an old refusal on record stops nothing once its AI runs", async () => {
  const at = new Date().toISOString();
  for (const id of [older, newer]) {
    saveCursor(
      agentService.db,
      cannotRunName(id),
      JSON.stringify({ kind: "computer", last: at, reason: "test", since: at })
    );
  }
  const { receipt } = await handOn("Test: follow the oven");
  expect(receipt).toMatchObject({ state: "handed" });
  expect(receipt.agent).not.toBeNull();
  expect([older, newer]).not.toContain(receipt.agent);
});

/** The agent service ticking on with its intake, as after the call answered. */
const goOn = (ticks: number) =>
  withMatters(views, async () => {
    for (let i = 0; i < ticks; i += 1) {
      await tick(agentService, false);
      await receiveSpokenAndForwardedOwnerAsks(agentService);
      await flush();
    }
  });
const startsTried = () =>
  agentService.db
    .query<{ n: number }, []>("select count(*) as n from turn")
    .get()?.n;

test("a first turn that never begins is tried once more, then is said once where he asked", async () => {
  fake.isFailing = true;
  const { entry, receipt } = await handOn("Test: follow the oven");
  expect(receipt.state).toBe("handed");
  await goOn(6);
  expect(toldAfter(entry)).toEqual(["The agent on this could not start."]);
  expect(startsTried()).toBe(2);
});

test("a first turn that never begins says nothing when the second try begins", async () => {
  fake.isFailing = true;
  const { entry } = await handOn("Test: follow the oven");
  fake.isFailing = false;
  await goOn(3);
  expect(toldAfter(entry)).toEqual([]);
  expect(fake.said).toHaveLength(1);
});

test("a worker he stops before it begins reports no failure", async () => {
  fake.holdBegun();
  const { entry, receipt } = await handOn("Test: follow the oven");
  using poll = spyOn(Bun, "sleep");
  poll.mockImplementation(() => tick(agentService, false));
  await withMatters(views, async () => {
    await changeRegisteredAgent({
      action: "stop",
      agent: receipt.agent ?? "",
      said: "Test: stop it",
    });
    await tick(agentService, false);
    await flush();
  });
  expect(toldAfter(entry)).toEqual([]);
});

test("a start no ask of his made waits for its first turn as before, and its failure is told nowhere", async () => {
  fake.isFailing = true;
  using poll = spyOn(Bun, "sleep");
  poll.mockImplementation(() => tick(agentService, false));
  const done = await withMatters(views, () =>
    changeRegisteredAgent(
      { action: "start", said: "Test: from an app", step: MATTER },
      undefined,
      2000
    )
  );
  expect(done.state).toBe("not_started");
  expect(
    agentService.db.query("select count(*) as n from thread_entry").get()
  ).toEqual({ n: 0 });
});
