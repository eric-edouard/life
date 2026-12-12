import { afterEach, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clock, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { OWNER_DATA_DIR } from "../../core/paths";
import { ASK_TOLD } from "../../events/events";
import { ask } from "../../host/owner-requests/asks";
import { projectMatterLog } from "../../memory/matters/matter-events";
import { LEDGER, MATTER_LOG } from "../../memory/store/memory-paths";
import { openAssignment, register } from "../assignments/assignment-writes";
import { readHandedConversation } from "../main-session/main-session-handed-work";
import { turnsIn } from "../main-session/main-session-turn-state";
import { answerEntry, openEntry } from "../main-session/thread-entries";
import type { AgentService } from "../store/agent-service-writes";
import {
  openAgentServiceStore,
  recordHandedWork,
} from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { on, seeding } from "../test-support/test-agent-service";
import { openMatter } from "./create-matter";

const T0 = Date.UTC(2026, 11, 6, 9, 0);
const dirs: string[] = [];

function setup() {
  setSystemTime(new Date(T0));
  const dir = mkdtempSync(join(tmpdir(), "life-open-matter-"));
  dirs.push(dir);
  const agentService: AgentService = {
    db: openAgentServiceStore(join(dir, "desk.sqlite")),
    runtimes: { fake: fakeRuntime().runtime },
  };
  return { agentService, dir };
}

afterEach(() => {
  setSystemTime();
  rmSync(MATTER_LOG, { force: true });
  rmSync(LEDGER, { force: true });
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

// Regression (c1-open-matter-no-truth, #2443): `create_matter` replaces `promote` with strictly less power: opens a
// durable matter directly from the owner's verbatim words (main session `said` or worker `ask.told`), idempotently,
// without ever writing `truth/projects/` or registering an agent.
test("c1-open-matter-no-truth: main session create_matter opens a matter from verbatim words, is idempotent, never writes truth/ or registers an agent", async () => {
  const { agentService } = setup();
  const projectsDir = join(OWNER_DATA_DIR, "truth", "projects");
  const projectsBefore = readdirSync(projectsDir).toSorted();
  const mainId = register(agentService, {
    brief: "Main",
    role: "main",
    runtime: "fake",
  });
  const s = on(agentService, mainId);
  const turnId = Number(
    seeding(agentService.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'ask', ?)",
      [mainId, s.id, clock().toISOString()]
    ).lastInsertRowid
  );
  const words = "Find a reliable notary near the test station by Friday";
  const entry = openEntry(agentService.db, { words });
  turnsIn(agentService.db).set(turnId, {
    acts: [],
    askKey: "ask-key-1",
    entry,
    isTap: false,
    say: () => undefined,
    words: [{ ask: "ask-key-1", isSpoken: false, screen: "null", text: words }],
  });
  const turn = agentService.db
    .query<never, [number]>("select * from turn where id = ?")
    .get(turnId);
  const agentsBefore = agentService.db
    .query<{ n: number }, []>("select count(*) as n from agent")
    .get()?.n;

  // Words not in his ask are refused.
  expect(
    openMatter(agentService, s, turn, { said: "Buy a yacht instead" })
  ).rejects.toThrow("must be his own words");

  // Verbatim words open a matter with his verbatim goal.
  const first = await openMatter(agentService, s, turn, {
    name: "Notary near station",
    said: words,
  });
  expect(first).toMatchObject({ state: "opened" });
  const id = "id" in first ? first.id : "";
  expect(id).toStartWith("matter_");

  // Idempotent on repeat for the same ask.
  const again = await openMatter(agentService, s, turn, {
    name: "Notary near station",
    said: words,
  });
  expect(again).toEqual({ id, state: "already_open" });

  // Stored in the matter log with owner's verbatim goal, no truth/projects/ written, no new agent registered.
  const stored = projectMatterLog().matters.find((m) => m.id === id);
  expect(stored?.goal).toBe(words);
  expect(stored?.origin).toBe("ask");
  expect(readdirSync(projectsDir).toSorted()).toEqual(projectsBefore);
  expect(
    agentService.db
      .query<{ n: number }, []>("select count(*) as n from agent")
      .get()?.n
  ).toBe(agentsBefore);
  agentService.db.close();
});

test("c1-open-matter-no-truth: worker create_matter requires a received ask.told event, checks kept words, and never writes truth/ or registers an agent", async () => {
  const { agentService } = setup();
  const projectsDir = join(OWNER_DATA_DIR, "truth", "projects");
  const projectsBefore = readdirSync(projectsDir).toSorted();
  const worker = register(agentService, {
    brief: "Worker",
    runtime: "fake",
  });
  const asgId = openAssignment(agentService, worker, {
    matter: "matter_parent",
    openedBy: "owner",
  });
  const s = agentService.db
    .query<ReturnType<typeof on>, [string]>(
      "select * from assignment where id = ?"
    )
    .get(asgId) as ReturnType<typeof on>;
  const words = "Book the test piano mover for next Tuesday";
  const entry = openEntry(agentService.db, { words });
  const asked = ask(
    { at: clock().toISOString(), quote: words, ref: `thread:${entry}` },
    { agent: AGENT_SERVICE_ID, confidence: "high", entry, to: s.id },
    "connector",
    "told by main"
  );
  // Deliver its ask.told event to this assignment.
  seeding(agentService.db).run(
    "insert into event (assignment_id, name, event_id, payload, received_at) values (?, ?, ?, ?, ?)",
    [
      s.id,
      ASK_TOLD,
      asked.id,
      JSON.stringify({
        ask: asked.id,
        at: clock().toISOString(),
        by: { to: s.id },
      }),
      clock().toISOString(),
    ]
  );
  const agentsBefore = agentService.db
    .query<{ n: number }, []>("select count(*) as n from agent")
    .get()?.n;

  // Unreceived ask is refused.
  expect(
    openMatter(agentService, s, null, { ask: "ask_unknown" })
  ).rejects.toThrow("Not done: no told ask ask_unknown was received here.");

  // Received ask opens the matter with verbatim words and is idempotent.
  const opened = await openMatter(agentService, s, null, { ask: asked.id });
  expect(opened).toMatchObject({ state: "opened" });
  const id = "id" in opened ? opened.id : "";
  expect(await openMatter(agentService, s, null, { ask: asked.id })).toEqual({
    id,
    state: "already_open",
  });
  const stored = projectMatterLog().matters.find((m) => m.id === id);
  expect(stored?.goal).toBe(words);
  expect(stored?.origin).toBe("agent");
  expect(readdirSync(projectsDir).toSorted()).toEqual(projectsBefore);
  expect(
    agentService.db
      .query<{ n: number }, []>("select count(*) as n from agent")
      .get()?.n
  ).toBe(agentsBefore);
  agentService.db.close();
});

test("readHandedConversation returns the handed entry and prior same-day thread entries, refusing unrelated entries", () => {
  const { agentService } = setup();
  const worker = register(agentService, { brief: "Worker", runtime: "fake" });
  const s = on(agentService, worker);
  const e1 = openEntry(agentService.db, { words: "First question" });
  setSystemTime(new Date(T0 + MIN));
  const e2 = openEntry(agentService.db, { words: "Second question" });
  setSystemTime(new Date(T0 + 2 * MIN));
  const e3 = openEntry(agentService.db, { words: "Please handle it" });
  setSystemTime(new Date(T0 + 3 * MIN));
  const eOther = openEntry(agentService.db, { words: "Unrelated entry" });
  recordHandedWork(
    agentService.db,
    e3,
    s.id,
    "other",
    new Date(T0 + 2 * MIN).toISOString()
  );

  const conv = readHandedConversation(agentService, s, e3);
  expect("entries" in conv ? conv.entries?.map((x) => x.id) : []).toEqual([
    e1,
    e2,
    e3,
  ]);
  expect(readHandedConversation(agentService, s, eOther)).toHaveProperty(
    "error"
  );
  agentService.db.close();
});

// Parity run of 8 Dec 2026 (#2607): Life's answer had read a chat (a split table), the agent handed the work never saw it.
test("a handed conversation carries the chats Life's answer cited", () => {
  const { agentService } = setup();
  const s = on(
    agentService,
    register(agentService, { brief: "Worker", runtime: "fake" })
  );
  const e1 = openEntry(agentService.db, { words: "What did my aunt send?" });
  answerEntry(agentService.db, e1, {
    refs: ["msg:whatsapp|chat-a|m1"],
    text: "Her split table.",
  });
  setSystemTime(new Date(T0 + MIN));
  const e2 = openEntry(agentService.db, { words: "Send it to the lawyer" });
  recordHandedWork(
    agentService.db,
    e2,
    s.id,
    "other",
    new Date(T0 + MIN).toISOString()
  );
  const conv = readHandedConversation(agentService, s, e2);
  expect("entries" in conv ? conv.entries?.map((x) => x.refs) : []).toEqual([
    ["msg:whatsapp|chat-a|m1"],
    [],
  ]);
  agentService.db.close();
});
