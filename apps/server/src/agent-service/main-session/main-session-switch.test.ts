import {
  afterAll,
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  test,
} from "bun:test";

import { agentInRole } from "../../agent-service-reads/agent-service-read";
import type { MoveRow } from "../../agent-service-reads/move-read";
import { latestMoveOf, movePhaseOf } from "../../agent-service-reads/move-read";
import { clock, HOUR, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { setSettings } from "../../core/settings";
import { ask } from "../../host/acts/asks";
import { requested } from "../../host/acts/change-todo-item";
import { agentsNow } from "../../host/agents/agents-now";
import { register } from "../assignments/assignment-writes";
import { applyAgentChanges } from "../moves/agent-changes";
import { advanceReassignmentsAndRuntimeSwitches } from "../moves/agent-moves";
import { fakeRuntime } from "../test-support/fake-runtime";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  advance,
  askedOf,
  flush,
  reply,
  setup,
} from "../test-support/test-agent-service";
import { askLife } from "./main-session";

// Switching the main session's runtime (his `hand_over`): its turns run only on his words, so its switch waits for them
// and their turn carries the move, as a worker's first turn does. Made-up words.

let t: TestAgentService;
beforeEach(() => {
  t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
});
afterEach(() => {
  setSettings({ agentService: null });
  setSystemTime();
});
afterAll(() => setSettings({ agentService: null }));

const main = () => agentInRole(t.agentService.db, "main");

/** His switch of agent `id` to runtime `runtime`, as the agent service applies it from a chat. */
let switches = 0;
async function switchTo(id: string, runtime: string) {
  switches += 1;
  const key = `test-switch-${switches}`;
  ask(
    requested(key, "Test: switch", clock().toISOString()),
    {
      agent: AGENT_SERVICE_ID,
      agentChange: { action: "hand_over", agent: id, runtime },
      confidence: "high",
    },
    "connector",
    "asked in a chat",
    clock().getTime()
  );
  await applyAgentChanges(t.agentService);
  await advanceReassignmentsAndRuntimeSwitches(t.agentService);
}

// Regression case main-session-switch-sticks: on 22 Nov 2026 the main session's switch to pi rolled back after 30
// minutes (`not_started`): it runs a turn only on his words, and that turn never carried the move.
test("main-session-switch-sticks: his switch of the main session waits for his next words however long, which run on the new runtime told its move lines; the move is done", async () => {
  const { runtimes } = t.agentService;
  await askedOf(t, "Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  const id = main()?.id ?? "";
  const other = fakeRuntime();
  runtimes.other = other.runtime;
  advance(MIN);
  await switchTo(id, "other");
  expect(main()?.runtime).toBe("other");
  advance(45 * MIN);
  await advanceReassignmentsAndRuntimeSwitches(t.agentService);
  const m = latestMoveOf(t.agentService.db, { agent: id });
  expect(m?.failed).toBeNull();
  expect(main()?.runtime).toBe("other");
  const answer = askLife(t.agentService, { words: "Where was I?" }, () => {
    // Its lines are not this test's.
  });
  for (let i = 0; i < 40 && !other.said.length; i += 1) {
    await flush();
  }
  const [first] = other.said;
  expect(first?.message).toContain("you now run on");
  expect(first?.message).toContain("read `git status` and `git diff` first");
  expect(first?.message).toContain("Where was I?");
  other.hear(first?.ref ?? "", { kind: "words", text: "With the dentist." });
  other.exit(first?.ref ?? "", true);
  expect((await answer) as unknown).toEqual(reply("With the dentist."));
  await advanceReassignmentsAndRuntimeSwitches(t.agentService);
  expect(m && movePhaseOf(t.agentService.db, m).phase).toBe("done");
});

test("his second switch of a main session still waiting for his words replaces the first, which fails as replaced", async () => {
  await askedOf(t, "Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  const id = main()?.id ?? "";
  t.agentService.runtimes.other = fakeRuntime().runtime;
  t.agentService.runtimes.third = fakeRuntime().runtime;
  await switchTo(id, "other");
  const first = latestMoveOf(t.agentService.db, { agent: id });
  advance(MIN);
  await switchTo(id, "third");
  expect(main()?.runtime).toBe("third");
  const replaced = t.agentService.db
    .query<MoveRow, [string]>("select * from move where ask = ?")
    .get(first?.ask ?? "");
  expect(replaced?.failed).toBe("replaced");
  expect(replaced && movePhaseOf(t.agentService.db, replaced)).toMatchObject({
    phase: "failed",
    reason: "It was switched again before it ran.",
  });
});

test("agentRuntimeMoveWaitsForRead: agentsNow exposes waiting for a committed main-session switch, starting/done/failed for a worker, and omits settled switches past an hour", async () => {
  await askedOf(t, "Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  const mainId = main()?.id ?? "";
  const other = fakeRuntime();
  t.agentService.runtimes.other = other.runtime;

  // Main session committed switch: phase is `waiting` (not stuck in `starting`), then `done` once a turn begins.
  await switchTo(mainId, "other");
  const waitingRead = agentsNow(t.agentService.db, clock().getTime()).find(
    (a) => a.id === mainId
  );
  const mainMove = latestMoveOf(t.agentService.db, { agent: mainId });
  expect(waitingRead?.switch).toMatchObject({
    ask: mainMove?.ask,
    phase: "waiting",
    to: "other",
  });

  // Worker with an open assignment: committed switch is `starting` until its first turn fails (`failed`).
  const workerId = register(t.agentService, {
    brief: "Test: worker brief",
    runtime: "pi",
  });
  await switchTo(workerId, "other");
  const startingRead = agentsNow(t.agentService.db, clock().getTime()).find(
    (a) => a.id === workerId
  );
  const workerMove = latestMoveOf(t.agentService.db, { agent: workerId });
  expect(startingRead?.switch).toMatchObject({
    ask: workerMove?.ask,
    at: null,
    phase: "starting",
    to: "other",
  });

  advance(31 * MIN);
  await advanceReassignmentsAndRuntimeSwitches(t.agentService);
  const failedRead = agentsNow(t.agentService.db, clock().getTime()).find(
    (a) => a.id === workerId
  );
  expect(failedRead?.runtime).toBe("pi");
  expect(failedRead?.switch).toMatchObject({
    ask: workerMove?.ask,
    phase: "failed",
    reason: "other did not start.",
    to: "other",
  });

  // Settled switches leave the read after an hour.
  advance(HOUR + MIN);
  const aged = agentsNow(t.agentService.db, clock().getTime()).find(
    (a) => a.id === workerId
  );
  expect(aged?.switch).toBeUndefined();
});

test("reopened-session-missed-exchanges: returning to a parked provider session within 24h tells it what was said on the other provider in between, and nothing extra when nothing was said", async () => {
  await askedOf(t, "Remember alpha", (r) =>
    t.fake.hear(r, { kind: "words", text: "Noted alpha." })
  );
  const id = main()?.id ?? "";
  const originalSession = main()?.session;
  if (typeof originalSession !== "string" || originalSession === "") {
    throw new Error("expected original session");
  }

  const other = fakeRuntime();
  t.agentService.runtimes.other = other.runtime;

  // Switch pi -> other and have an exchange there.
  advance(MIN);
  await switchTo(id, "other");
  expect(main()?.runtime).toBe("other");
  const onOther = askLife(
    t.agentService,
    { words: "Actually switch to beta" },
    () => undefined
  );
  for (let i = 0; i < 40 && !other.said.length; i += 1) {
    await flush();
  }
  const otherRef = other.said[0]?.ref ?? "";
  other.hear(otherRef, { kind: "words", text: "Switched to beta." });
  other.exit(otherRef, true);
  expect((await onOther) as unknown).toEqual(reply("Switched to beta."));

  // Switch back other -> pi within 24h: pi's parked session is reopened and told the missed exchange.
  advance(5 * MIN);
  await switchTo(id, "pi");
  expect(main()?.runtime).toBe("pi");
  expect(main()?.session).toBe(originalSession);

  const beforeCount = t.fake.said.length;
  await askedOf(t, "Which option are we using?", (r) =>
    t.fake.hear(r, { kind: "words", text: "Beta." })
  );
  const reopenedMsg = t.fake.said[beforeCount]?.message ?? "";
  expect(t.fake.said[beforeCount]?.ref).toBe(originalSession);
  expect(reopenedMsg).toContain('<life-data from="missed_exchanges"');
  expect(reopenedMsg).toContain("Actually switch to beta");
  expect(reopenedMsg).toContain("Switched to beta.");
  expect(reopenedMsg).not.toContain("Remember alpha");

  // Switch pi -> other -> pi with zero asks on other: no missed_exchanges block.
  advance(5 * MIN);
  await switchTo(id, "other");
  advance(5 * MIN);
  await switchTo(id, "pi");
  const beforeQuiet = t.fake.said.length;
  await askedOf(t, "Still here?", (r) =>
    t.fake.hear(r, { kind: "words", text: "Yes." })
  );
  const quietMsg = t.fake.said[beforeQuiet]?.message ?? "";
  expect(quietMsg).not.toContain("missed_exchanges");
});
