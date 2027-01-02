import { afterEach, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  focusCursorOf,
  readCursor,
} from "../../agent-service-reads/agent-service-read";
import { openAssignmentOfMatter } from "../../agent-service-reads/assignment-reads";
import { clock, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { OWNER_DATA_DIR } from "../../core/paths";
import { ASK_TOLD } from "../../events/events";
import { ask } from "../../host/acts/asks";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { LEDGER, MATTER_LOG } from "../../memory/store/memory-paths";
import { seedMatterEvents } from "../../test-data/test-matters";
import { openAssignment, register } from "../assignments/assignment-writes";
import { readAssignmentOriginConversation } from "../main-session/main-session-handed-work";
import { turnsIn } from "../main-session/main-session-turn-state";
import { answerEntry, openEntry } from "../main-session/thread-entries";
import { recordHandedWork } from "../store/agent-event-writes";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { on, seeding } from "../test-support/test-agent-service";
import { createMatter } from "./create-matter";

const T0 = Date.UTC(2026, 11, 6, 9, 0);
const dirs: string[] = [];

function setup() {
  setSystemTime(new Date(T0));
  const dir = mkdtempSync(join(tmpdir(), "life-open-matter-"));
  dirs.push(dir);
  const agentService: AgentService = {
    db: openAgentServiceStore(join(dir, "agent-service.sqlite")),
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
    followUps: new Map(),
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

  // Off-turn calls are still refused.
  await expect(
    createMatter(agentService, s, undefined, { said: "Buy a yacht instead" })
  ).rejects.toThrow("acts only on a turn of his words");

  // Main session opens a matter directly from his ask.
  const first = await createMatter(agentService, s, turn, {
    goal: words,
    name: "Notary near station",
    said: words,
  });
  expect(first).toMatchObject({ state: "opened" });
  const id = "id" in first ? first.id : "";
  expect(id).toStartWith("matter_");

  // Idempotent on repeat for the same ask.
  const again = await createMatter(agentService, s, turn, {
    name: "Notary near station",
    said: words,
  });
  expect(again).toEqual({ id, state: "already_open" });
  // One ask, several matters: each name is its own.
  expect(
    await createMatter(agentService, s, turn, {
      name: "Notary fees",
      said: words,
    })
  ).toMatchObject({ state: "opened" });

  // Stored in the matter log with owner's verbatim goal, no truth/projects/ written, no new agent registered.
  const stored = readMatterById(id);
  expect(stored?.goal).toBe(words);
  expect(stored?.primary.quote).toBe(words);
  expect(stored?.origin).toBe("ask");
  expect(stored?.title).toBe("Notary near station");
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
  // Its assignment follows an open matter; the new work told it is not that matter's, so it opens its own.
  seedMatterEvents([{ goal: "The flat move", id: "matter_0000000000a1" }]);
  const asgId = openAssignment(agentService, worker, {
    matter: "matter_0000000000a1",
    openedBy: "owner",
  });
  const s = agentService.db
    .query<ReturnType<typeof on>, [string]>(
      "select * from assignment where id = ?"
    )
    .get(asgId);
  if (!s) {
    throw new Error("missing assignment");
  }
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
  await expect(
    createMatter(agentService, s, null, { ask: "ask_unknown" })
  ).rejects.toThrow("Not done: no told ask ask_unknown was received here.");

  // Received ask opens the matter with verbatim words and is idempotent.
  const opened = await createMatter(agentService, s, null, { ask: asked.id });
  expect(opened).toMatchObject({ state: "opened" });
  const id = "id" in opened ? opened.id : "";
  expect(id).not.toBe("matter_0000000000a1");
  expect(await createMatter(agentService, s, null, { ask: asked.id })).toEqual({
    id,
    state: "already_open",
  });
  const stored = readMatterById(id);
  expect(stored?.goal).toBe(words);
  expect(stored?.primary.quote).toBe(words);
  expect(stored?.origin).toBe("agent");
  expect(readdirSync(projectsDir).toSorted()).toEqual(projectsBefore);
  expect(
    agentService.db
      .query<{ n: number }, []>("select count(*) as n from agent")
      .get()?.n
  ).toBe(agentsBefore);
  agentService.db.close();
});

test("readAssignmentOriginConversation returns the handed entry and prior same-day thread entries, refusing unrelated entries", () => {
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
  recordHandedWork(agentService.db, {
    ask: "ask_1",
    assignment: s.id,
    at: new Date(T0 + 2 * MIN).toISOString(),
    entry: e3,
    kind: "other",
  });

  const conv = readAssignmentOriginConversation(agentService, s, e3);
  expect("entries" in conv ? conv.entries?.map((x) => x.id) : []).toEqual([
    e1,
    e2,
    e3,
  ]);
  expect(
    readAssignmentOriginConversation(agentService, s, eOther)
  ).toHaveProperty("error");
  agentService.db.close();
});

test("create_matter(attach: true): worker on existing Matter opens separate assignment leaving original and focus intact; main, unverified, and held are refused", async () => {
  const { agentService } = setup();
  const main = register(agentService, {
    brief: "Main",
    role: "main",
    runtime: "fake",
  });
  const mainAsg = on(agentService, main);
  await expect(
    createMatter(agentService, mainAsg, undefined, {
      attach: true,
      said: "Track this separately",
    })
  ).rejects.toThrow("Not done: `attach` is for workers, not the main session.");

  const firstMatter = "matter_00000000aa01";
  const heldMatter = "matter_00000000aa02";
  const at = new Date(T0).toISOString();
  appendMatterEvent({
    at,
    by: "owner",
    goal: "First matter",
    kind: "opened",
    matterId: firstMatter,
    origin: "ask",
    people: [],
    primary: { at, ref: "msg:whatsapp|m-first" },
    projects: [],
  });
  appendMatterEvent({
    at,
    by: "owner",
    goal: "Held matter",
    kind: "opened",
    matterId: heldMatter,
    origin: "ask",
    people: [],
    primary: { at, ref: "msg:whatsapp|m-held" },
    projects: [],
  });

  const worker = register(agentService, {
    brief: "Worker",
    matter: firstMatter,
    runtime: "fake",
  });
  const other = register(agentService, {
    brief: "Other worker",
    matter: heldMatter,
    runtime: "fake",
  });
  const s = on(agentService, worker);
  expect(on(agentService, other).matter_id).toBe(heldMatter);

  // Unverified ask refused
  await expect(
    createMatter(agentService, s, null, {
      ask: "ask_missing",
      attach: true,
      name: "Should fail",
    })
  ).rejects.toThrow("Not done: no told ask ask_missing was received here.");

  // Held matter refused
  const heldWords = "Work on the held matter";
  const heldEntry = openEntry(agentService.db, { words: heldWords });
  const heldAsk = ask(
    { at, quote: heldWords, ref: `thread:${heldEntry}` },
    {
      agent: AGENT_SERVICE_ID,
      confidence: "high",
      entry: heldEntry,
      matter: heldMatter,
      to: s.id,
    },
    "connector",
    "told by main"
  );
  seeding(agentService.db).run(
    "insert into event (assignment_id, name, event_id, payload, received_at) values (?, ?, ?, ?, ?)",
    [
      s.id,
      ASK_TOLD,
      heldAsk.id,
      JSON.stringify({
        at,
        ask: heldAsk.id,
        entry: heldEntry,
        matter: heldMatter,
      }),
      at,
    ]
  );
  await expect(
    createMatter(agentService, s, null, { ask: heldAsk.id, attach: true })
  ).rejects.toThrow("is already held by");

  // Full-power worker on existing Matter opens a separate assignment on the same agent
  const focusBefore = readCursor(agentService.db, focusCursorOf(worker));
  const sepWords = "Also track this separate lasting matter";
  const sepEntry = openEntry(agentService.db, { words: sepWords });
  const sepAsk = ask(
    { at, quote: sepWords, ref: `thread:${sepEntry}` },
    {
      agent: AGENT_SERVICE_ID,
      confidence: "high",
      entry: sepEntry,
      to: s.id,
    },
    "connector",
    "told by main"
  );
  seeding(agentService.db).run(
    "insert into event (assignment_id, name, event_id, payload, received_at) values (?, ?, ?, ?, ?)",
    [
      s.id,
      ASK_TOLD,
      sepAsk.id,
      JSON.stringify({ at, ask: sepAsk.id, entry: sepEntry }),
      at,
    ]
  );

  const opened = await createMatter(agentService, s, null, {
    ask: sepAsk.id,
    attach: true,
    goal: "Track the separate matter",
    name: "Separate matter",
  });
  expect(opened).toMatchObject({ attached: true, state: "opened" });
  const newMatterId = opened.id;
  const newAsgId = "assignmentId" in opened ? opened.assignmentId : undefined;
  expect(newAsgId).toBeDefined();
  expect(newAsgId).not.toBe(s.id);

  // Separate assignment is open on the same agent, bound to the new Matter
  const bound = openAssignmentOfMatter(agentService.db, newMatterId);
  expect(bound?.id).toBe(newAsgId);
  expect(bound?.agent_id).toBe(worker);
  expect(bound?.opened_by).toBe("owner");
  expect(bound?.matter_id).toBe(newMatterId);

  // Original assignment and focus cursor remain untouched
  const origAfter = agentService.db
    .query<{ matter_id: string | null }, [string]>(
      "select matter_id from assignment where id = ?"
    )
    .get(s.id);
  expect(origAfter?.matter_id).toBe(firstMatter);
  expect(readCursor(agentService.db, focusCursorOf(worker))).toBe(focusBefore);

  // Repeating create_matter(attach: true) for the same ask returns already_open idempotently
  const repeated = await createMatter(agentService, s, null, {
    ask: sepAsk.id,
    attach: true,
    goal: "Track the separate matter",
    name: "Separate matter",
  });
  expect(repeated).toEqual({
    assignmentId: newAsgId,
    attached: true,
    id: newMatterId,
    state: "already_open",
  });

  // Concurrent calls across await loadTruth() open only one Matter and one separate assignment
  const concWords = "Track this concurrent separate matter";
  const concEntry = openEntry(agentService.db, { words: concWords });
  const concAsk = ask(
    { at, quote: concWords, ref: `thread:${concEntry}` },
    {
      agent: AGENT_SERVICE_ID,
      confidence: "high",
      entry: concEntry,
      to: s.id,
    },
    "connector",
    "told by main"
  );
  seeding(agentService.db).run(
    "insert into event (assignment_id, name, event_id, payload, received_at) values (?, ?, ?, ?, ?)",
    [
      s.id,
      ASK_TOLD,
      concAsk.id,
      JSON.stringify({ at, ask: concAsk.id, entry: concEntry }),
      at,
    ]
  );
  const [c1, c2] = await Promise.all([
    createMatter(agentService, s, null, {
      ask: concAsk.id,
      attach: true,
      name: "Concurrent matter",
    }),
    createMatter(agentService, s, null, {
      ask: concAsk.id,
      attach: true,
      name: "Concurrent matter",
    }),
  ]);
  expect([c1.state, c2.state].toSorted()).toEqual(["already_open", "opened"]);
  expect(c1.id).toBe(c2.id);
  expect("assignmentId" in c1 ? c1.assignmentId : undefined).toBe(
    "assignmentId" in c2 ? c2.assignmentId : undefined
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
  recordHandedWork(agentService.db, {
    ask: "ask_1",
    assignment: s.id,
    at: new Date(T0 + MIN).toISOString(),
    entry: e2,
    kind: "other",
  });
  const conv = readAssignmentOriginConversation(agentService, s, e2);
  expect("entries" in conv ? conv.entries?.map((x) => x.refs) : []).toEqual([
    ["msg:whatsapp|chat-a|m1"],
    [],
  ]);
  agentService.db.close();
});
