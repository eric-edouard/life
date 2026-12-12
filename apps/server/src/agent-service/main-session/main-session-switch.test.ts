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
import { clock, HOUR, iso, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { setSettings } from "../../core/settings";
import { requested } from "../../host/acts/change-todo-item";
import { agentsNow } from "../../host/agents/agents-now";
import { ask } from "../../host/owner-requests/asks";
import { roleAssignmentOf, standUp } from "../assignments/role-agents";
import { applyAgentChanges } from "../moves/agent-changes";
import { advanceReassignmentsAndRuntimeSwitches } from "../moves/agent-moves";
import { fakeRuntime } from "../test-support/fake-runtime";
import type { TestDesk } from "../test-support/test-desk";
import {
  advance,
  askedOf,
  flush,
  reply,
  setup,
} from "../test-support/test-desk";
import { askMainSession } from "./main-session";

// Switching the main session's runtime (his `hand_over`): its turns run only on his words, so its switch waits for them
// and their turn carries the move, as a worker's first turn does. Made-up words.

let t: TestDesk;
beforeEach(() => {
  t = setup();
  t.desk.runtimes = { pi: t.fake.runtime };
  setSettings({ desk: { runtimes: {} } });
});
afterEach(() => {
  setSettings({ desk: null });
  setSystemTime();
});
afterAll(() => setSettings({ desk: null }));

const main = () => agentInRole(t.desk.db, "main");

/** His switch of agent `id` to runtime `runtime`, as the desk applies it from a chat. */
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
  await applyAgentChanges(t.desk);
  await advanceReassignmentsAndRuntimeSwitches(t.desk);
}

// Regression case main-session-switch-sticks: on 22 Nov 2026 the main session's switch to pi rolled back after 30
// minutes (`not_started`): it runs a turn only on his words, and that turn never carried the move.
test("main-session-switch-sticks: his switch of the main session waits for his next words however long, which run on the new runtime told the old session's delta; the move is done", async () => {
  await askedOf(t, "Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  const id = main()?.id ?? "";
  t.fake.exchanges.set(main()?.session ?? "", [
    {
      at: iso(clock().getTime() + 1),
      kind: "said",
      text: "Test: the dentist is Tuesday",
    },
  ]);
  const other = fakeRuntime();
  t.desk.runtimes.other = other.runtime;
  advance(MIN);
  await switchTo(id, "other");
  expect(main()?.runtime).toBe("other");
  advance(45 * MIN);
  await advanceReassignmentsAndRuntimeSwitches(t.desk);
  const m = latestMoveOf(t.desk.db, { agent: id });
  expect(m?.failed).toBeNull();
  expect(main()?.runtime).toBe("other");
  const answer = askMainSession(t.desk, { words: "Where was I?" }, () => {
    // Its lines are not this test's.
  });
  for (let i = 0; i < 40 && !other.said.length; i += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: a poll
    await flush();
  }
  const [first] = other.said;
  expect(first?.message).toContain("you now run on");
  expect(first?.message).toContain("Test: the dentist is Tuesday");
  expect(first?.message).toContain("Where was I?");
  other.hear(first?.ref ?? "", { kind: "words", text: "With the dentist." });
  other.exit(first?.ref ?? "", true);
  expect(await answer).toEqual(reply("With the dentist."));
  await advanceReassignmentsAndRuntimeSwitches(t.desk);
  expect(m && movePhaseOf(t.desk.db, m).phase).toBe("done");
});

test("a standing agent with nothing open (the caretaker) keeps its switch until something opens; its first turn then has 30 minutes from that opening", async () => {
  standUp(t.desk, "caretaker", "Test: caretaker brief");
  const id = agentInRole(t.desk.db, "caretaker")?.id ?? "";
  t.desk.runtimes.other = fakeRuntime().runtime;
  await switchTo(id, "other");
  advance(45 * MIN);
  await advanceReassignmentsAndRuntimeSwitches(t.desk);
  const failedOf = () => latestMoveOf(t.desk.db, { agent: id })?.failed;
  expect(failedOf()).toBeNull();
  // A complaint opens its assignment 45 minutes after the commit: no rollback before its turn could run.
  roleAssignmentOf(t.desk, "caretaker", "Test: caretaker brief", undefined);
  await advanceReassignmentsAndRuntimeSwitches(t.desk);
  expect(failedOf()).toBeNull();
  advance(31 * MIN);
  await advanceReassignmentsAndRuntimeSwitches(t.desk);
  expect(failedOf()).toBe("not_started");
});

test("his second switch of a main session still waiting for his words replaces the first, which fails as replaced", async () => {
  await askedOf(t, "Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  const id = main()?.id ?? "";
  t.desk.runtimes.other = fakeRuntime().runtime;
  t.desk.runtimes.third = fakeRuntime().runtime;
  await switchTo(id, "other");
  const first = latestMoveOf(t.desk.db, { agent: id });
  advance(MIN);
  await switchTo(id, "third");
  expect(main()?.runtime).toBe("third");
  const replaced = t.desk.db
    .query<MoveRow, [string]>("select * from move where ask = ?")
    .get(first?.ask ?? "");
  expect(replaced?.failed).toBe("replaced");
  expect(replaced && movePhaseOf(t.desk.db, replaced)).toMatchObject({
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
  t.desk.runtimes.other = other.runtime;

  // Main session committed switch: phase is `waiting` (not stuck in `starting`), then `done` once a turn begins.
  await switchTo(mainId, "other");
  const waitingRead = agentsNow(t.desk.db, clock().getTime()).find(
    (a) => a.id === mainId
  );
  const mainMove = latestMoveOf(t.desk.db, { agent: mainId });
  expect(waitingRead?.switch).toMatchObject({
    ask: mainMove?.ask,
    phase: "waiting",
    to: "other",
  });

  // Standing caretaker with an open assignment: committed switch is `starting` until its first turn fails (`failed`).
  standUp(t.desk, "caretaker", "Test: caretaker brief");
  const caretakerId = agentInRole(t.desk.db, "caretaker")?.id ?? "";
  roleAssignmentOf(t.desk, "caretaker", "Test: caretaker brief", undefined);
  await switchTo(caretakerId, "other");
  const startingRead = agentsNow(t.desk.db, clock().getTime()).find(
    (a) => a.id === caretakerId
  );
  const caretakerMove = latestMoveOf(t.desk.db, { agent: caretakerId });
  expect(startingRead?.switch).toMatchObject({
    ask: caretakerMove?.ask,
    at: null,
    phase: "starting",
    to: "other",
  });

  advance(31 * MIN);
  await advanceReassignmentsAndRuntimeSwitches(t.desk);
  const failedRead = agentsNow(t.desk.db, clock().getTime()).find(
    (a) => a.id === caretakerId
  );
  expect(failedRead?.runtime).toBe("claude");
  expect(failedRead?.switch).toMatchObject({
    ask: caretakerMove?.ask,
    phase: "failed",
    reason: "other did not start.",
    to: "other",
  });

  // Settled switches leave the read after an hour.
  advance(HOUR + MIN);
  const aged = agentsNow(t.desk.db, clock().getTime()).find(
    (a) => a.id === caretakerId
  );
  expect(aged?.switch).toBeUndefined();
});
