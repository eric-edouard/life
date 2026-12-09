import {
  afterAll,
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { clock, iso, MIN } from "../../core/clock";
import { DESK_AGENT } from "../../core/names";
import { setSettings } from "../../core/settings";
import { agentInRole } from "../../desk-store/desk-read";
import {
  latestMoveOf,
  type MoveRow,
  movePhaseOf,
} from "../../desk-store/move-read";
import { ask } from "../../host/asks";
import { requested } from "../../host/change-todo-item";
import { roleAssignmentOf, standUp } from "../assignments/role-agents";
import { applyAgentChanges } from "../moves/agent-changes";
import { advanceMoves } from "../moves/agent-moves";
import { fakeRuntime } from "../test-support/fake-runtime";
import {
  advance,
  askedOf,
  reply,
  setup,
  type TestDesk,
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
      agent: DESK_AGENT,
      agentChange: { action: "hand_over", agent: id, runtime },
      confidence: "high",
    },
    "connector",
    "asked in a chat",
    clock().getTime()
  );
  await applyAgentChanges(t.desk);
  await advanceMoves(t.desk);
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
  await advanceMoves(t.desk);
  const m = latestMoveOf(t.desk.db, { agent: id });
  expect(m?.failed).toBeNull();
  expect(main()?.runtime).toBe("other");
  const answer = askMainSession(t.desk, { words: "Where was I?" }, () => {
    // Its lines are not this test's.
  });
  for (let i = 0; i < 40 && !other.said.length; i += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: a poll
    await Bun.sleep(5);
  }
  const [first] = other.said;
  expect(first?.message).toContain("you now run on");
  expect(first?.message).toContain("Test: the dentist is Tuesday");
  expect(first?.message).toContain("Where was I?");
  other.hear(first?.ref ?? "", { kind: "words", text: "With the dentist." });
  other.exit(first?.ref ?? "", true);
  expect(await answer).toEqual(reply("With the dentist."));
  await advanceMoves(t.desk);
  expect(m && movePhaseOf(t.desk.db, m).phase).toBe("done");
});

test("a standing agent with nothing open (the caretaker) keeps its switch until something opens; its first turn then has 30 minutes from that opening", async () => {
  standUp(t.desk, "caretaker", "Test: caretaker brief");
  const id = agentInRole(t.desk.db, "caretaker")?.id ?? "";
  t.desk.runtimes.other = fakeRuntime().runtime;
  await switchTo(id, "other");
  advance(45 * MIN);
  await advanceMoves(t.desk);
  const failedOf = () => latestMoveOf(t.desk.db, { agent: id })?.failed;
  expect(failedOf()).toBeNull();
  // A complaint opens its assignment 45 minutes after the commit: no rollback before its turn could run.
  roleAssignmentOf(t.desk, "caretaker", "Test: caretaker brief", undefined);
  await advanceMoves(t.desk);
  expect(failedOf()).toBeNull();
  advance(31 * MIN);
  await advanceMoves(t.desk);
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
