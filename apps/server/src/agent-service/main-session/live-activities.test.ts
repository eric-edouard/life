import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { rmSync } from "node:fs";

import { liveActivityRowsOf } from "../../agent-service-reads/thread-history-reads";
import { appendJsonl } from "../../core/jsonl";
import { OWNER_ASKER } from "../../core/life-names";
import { setSettings } from "../../core/settings";
import {
  CHAT_MARKS,
  changeLocalChatState,
} from "../../host/messaging/chat-marks";
import { faceIdRequestOf } from "../../host/owner-requests/face-id-check";
import { MATTER_INDEX } from "../../memory/matters/matter-index";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import * as readPeopleModule from "../../memory/people/read-people";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import type { LiveActivityUpdate } from "../../phone-push/voice-server-push";
import * as push from "../../phone-push/voice-server-push";
import { MatterEvent } from "../../records/matter-event";
import { fakePeople } from "../../test-data/messaging-fake";
import { register } from "../assignments/assignment-writes";
import {
  asgOf,
  flush,
  seeding,
  setup,
  T0,
} from "../test-support/test-agent-service";
import { postLiveActivities, trackLiveActivity } from "./live-activities";
import { askLife } from "./main-session";
import { turnsIn } from "./main-session-turn-state";
import { answerEntry, endEntryWith, openEntry } from "./thread-entries";

// What his phone's Live Activity is told. Made-up words, keys and agents.
const KEY = "0B8F6A52-5D0E-4C1A-9E1F-1C3A2B4D5E6F";
const MINUTE = 60_000;

let told: LiveActivityUpdate[] = [];
let isTaken = true;
let post: ReturnType<typeof spyOn<typeof push, "notifyLiveActivity">>;
let alerts: ReturnType<typeof spyOn<typeof push, "notifyPhone">>;

beforeEach(() => {
  told = [];
  isTaken = true;
  post = spyOn(push, "notifyLiveActivity").mockImplementation((update) => {
    told.push(update);
    return Promise.resolve(isTaken);
  });
  alerts = spyOn(push, "notifyPhone").mockResolvedValue(true);
});
afterEach(() => {
  setSystemTime();
  post.mockRestore();
  alerts.mockRestore();
  setSettings({ agentService: null });
});

const at = (ms: number) => new Date(T0 + ms).toISOString();
const later = (ms: number) => setSystemTime(new Date(T0 + ms));

/** An ask typed in the app, open, with its activity. */
function typed(key = KEY, words = "Get the bike fixed") {
  const { agentService, dir } = setup();
  const { db } = agentService;
  const seed = seeding(db);
  const ask = { inApp: true as const, key, words };
  const entry = openEntry(db, ask);
  trackLiveActivity(db, ask, entry);
  const turn = (assignment: string, startedAt: string, endedAt?: string) =>
    Number(
      seed.run(
        "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at) values ('agt_a', ?, 'start', ?, ?, ?)",
        [assignment, startedAt, startedAt, endedAt ?? null]
      ).lastInsertRowid
    );
  const hand = (
    assignment: string,
    handedAt: string,
    ask = `ask_${assignment}`
  ) =>
    seed.run(
      "insert into handed_work (ask, entry_id, assignment_id, kind, handed_at) values (?, ?, ?, 'research', ?)",
      [ask, entry, assignment, handedAt]
    );
  const rows = () => liveActivityRowsOf(db, "live_activity:");
  return {
    agentService,
    db,
    dir,
    entry,
    hand,
    post: () => postLiveActivities(db),
    rows,
    seed,
    turn,
  };
}

test("an ask typed in the app is told by the phone's own key, once per change, and its row goes with its end", async () => {
  const t = typed();
  await t.post();
  await t.post();
  expect(told).toHaveLength(1);
  expect(told[0]).toMatchObject({
    around: { agentCount: 0, agents: [], agentsLead: false },
    ask: { askedAt: at(0), id: KEY.toLowerCase() },
    asked: "Get the bike fixed",
    isEnd: false,
    isNews: true,
    phase: { answering: { entry: t.entry } },
  });
  answerEntry(t.db, t.entry, { refs: [], text: "Booked for Friday.\nMore." });
  await t.post();
  expect(told[1]).toMatchObject({
    isEnd: true,
    isNews: true,
    phase: { answered: { entry: t.entry, firstLine: "Booked for Friday." } },
  });
  expect(t.rows()).toEqual([]);
});

// The Lock Screen showed "[330 metres tall](https://…" (23 Dec 2026); the phone's own first line has the same cases
// (`SpokenAsks.firstLine`).
test("an answer's first line is its words, never Markdown's marks, a link's address, code or a table", async () => {
  const cases: [answer: string, firstLine: string | undefined][] = [
    [
      "The tower is [330 metres tall](https://example.com/tower), since **2022**.\n\nMore.",
      "The tower is 330 metres tall, since 2022.",
    ],
    ["## Tomorrow\n\n- Lunch at *noon*", "Tomorrow"],
    ["- Lunch at `noon`\n- Gym", "Lunch at noon"],
    ["- **Thursday**\n  - Lunch at noon\n  - Gym", "Thursday"],
    [
      "![](https://example.com/a.png)\n\nThat is the tower.",
      "That is the tower.",
    ],
    ["```\nlet x = 1\n```\n\nThat is the code.", "That is the code."],
    ["| a | b |\n|---|---|\n| 1 | 2 |", undefined],
  ];
  for (const [text, firstLine] of cases) {
    const t = typed();
    answerEntry(t.db, t.entry, { refs: [], text });
    // oxlint-disable-next-line no-await-in-loop -- one post at a time into the one list
    await t.post();
    expect(told.at(-1)?.phase).toEqual({
      answered: {
        entry: t.entry,
        ...(firstLine === undefined ? {} : { firstLine }),
      },
    });
  }
});

test("a sign of life goes every five minutes, and is no news", async () => {
  const t = typed();
  await t.post();
  later(4 * MINUTE);
  await t.post();
  expect(told).toHaveLength(1);
  later(5 * MINUTE);
  await t.post();
  expect(told.map((u) => u.isNews)).toEqual([true, false]);
});

test("an ask from Siri or another app has no activity", async () => {
  const { agentService } = setup();
  const { db } = agentService;
  for (const ask of [
    { key: KEY, words: "From Siri" },
    { inApp: true as const, words: "No key" },
    { inApp: true as const, key: "not-a-uuid", words: "Odd key" },
  ]) {
    trackLiveActivity(db, ask, openEntry(db, { words: ask.words }));
  }
  await postLiveActivities(db);
  expect(told).toEqual([]);
});

test("a wake wins over the tap's own key: his tapped words move that wake's activity", async () => {
  const { agentService } = setup();
  const { db } = agentService;
  const ask = {
    inApp: true as const,
    key: KEY,
    wakeStart: at(-5000),
    words: "x",
  };
  trackLiveActivity(db, ask, openEntry(db, ask));
  await postLiveActivities(db);
  expect(told[0]?.ask).toEqual({ wakeStart: at(-5000) });
});

test("work the answer handed over holds it open while an agent works on it, then the agents lead, then it ends", async () => {
  const t = typed();
  t.seed.run(
    "insert into agent (id, brief, runtime, folder, status, created_at) values ('agt_a', 'Fix bikes', 'pi', '/tmp', 'active', ?)",
    [at(0)]
  );
  t.seed.run(
    "insert into assignment (id, agent_id, opened_at, opened_by, said, matter_id) values ('asg_a', 'agt_a', ?, 'agent_service', 'Bike repair', 'matter_bike')",
    [at(0)]
  );
  t.hand("asg_a", at(0));
  answerEntry(t.db, t.entry, { refs: [], text: "On it." });
  // Handed over a moment ago: its turn is about to open.
  await t.post();
  expect(told.at(-1)).toMatchObject({ isEnd: false });
  const turn = t.turn("asg_a", at(1000));
  later(3 * MINUTE);
  await t.post();
  expect(told.at(-1)).toMatchObject({
    around: {
      agentCount: 1,
      agents: [{ title: "Bike repair" }],
      agentsLead: false,
    },
    isEnd: false,
    // Agents alone are no news.
    isNews: false,
  });
  later(6 * MINUTE);
  await t.post();
  expect(told.at(-1)).toMatchObject({
    around: { agentsLead: true },
    isNews: true,
  });
  t.seed.run("update turn set ended_at = ? where id = ?", [
    at(7 * MINUTE),
    turn,
  ]);
  later(7 * MINUTE);
  await t.post();
  expect(told.at(-1)).toMatchObject({
    around: { agentCount: 0, agentsLead: false },
    isEnd: true,
    phase: { answered: { firstLine: "On it." } },
  });
});

test("work still queued two minutes after the hand-over holds nothing open, nor do another ask's agents", async () => {
  const t = typed();
  t.hand("asg_a", at(0));
  t.turn("asg_other", at(0));
  answerEntry(t.db, t.entry, { refs: [], text: "On it." });
  later(3 * MINUTE);
  await t.post();
  // Nothing corrects an ended activity: it names no agent, whoever still works.
  expect(told.at(-1)).toMatchObject({
    around: { agentCount: 0, agents: [] },
    isEnd: true,
  });
});

test("a second ask handed to the same assignment holds it open, though the first one's turn is over", async () => {
  const t = typed();
  t.hand("asg_a", at(0), "ask_first");
  t.turn("asg_a", at(0), at(MINUTE));
  t.hand("asg_a", at(2 * MINUTE), "ask_second");
  answerEntry(t.db, t.entry, { refs: [], text: "On it." });
  later(3 * MINUTE);
  await t.post();
  expect(told.at(-1)?.isEnd).toBe(false);
});

test("an activity ends after eight hours whatever still runs", async () => {
  const t = typed();
  t.hand("asg_a", at(0));
  t.turn("asg_a", at(0));
  answerEntry(t.db, t.entry, { refs: [], text: "On it." });
  later(8 * 60 * MINUTE);
  await t.post();
  expect(told.at(-1)?.isEnd).toBe(true);
});

test("a typed ask refused before its turn ends with why, though nothing marks it answered", async () => {
  const t = typed();
  endEntryWith(t.db, t.entry, "Life couldn’t start. Try again.", false);
  await t.post();
  expect(told.at(-1)).toMatchObject({
    isEnd: true,
    phase: { entryEnded: { line: "Life couldn’t start. Try again." } },
  });
});

test("an ask a restart left with no turn ends as the thread says it did, never answering for hours", async () => {
  const t = typed();
  later(9 * MINUTE);
  await t.post();
  expect(told.at(-1)?.isEnd).toBe(false);
  later(11 * MINUTE);
  await t.post();
  expect(told.at(-1)).toMatchObject({
    isEnd: true,
    phase: { entryEnded: { line: "Life did not answer." } },
  });
});

test("an ask steered into a running turn takes its root's steps and answer, under its own entry", async () => {
  const t = typed();
  const turn = t.turn("asg_main", at(0));
  const root = openEntry(t.db, { words: "First" });
  // The root is the turn's first entry: the typed ask came after it.
  t.seed.run("update thread_entry set id = 0 where id = ?", [root]);
  t.seed.run("update thread_entry set turn_id = ? where id in (0, ?)", [
    turn,
    t.entry,
  ]);
  await t.post();
  answerEntry(t.db, t.entry, { refs: [], text: "" });
  answerEntry(t.db, 0, { refs: [], text: "Both done." });
  await t.post();
  expect(told.at(-1)).toMatchObject({
    isEnd: true,
    phase: { answered: { entry: t.entry, firstLine: "Both done." } },
  });
});

test("a deleted ask's activity goes with none of its words", async () => {
  const t = typed();
  await t.post();
  t.seed.run("update thread_entry set deleted_at = ? where id = ?", [
    at(0),
    t.entry,
  ]);
  await t.post();
  expect(told.at(-1)).toMatchObject({ isDeleted: true, isEnd: true });
  expect(JSON.stringify(told.at(-1))).not.toContain("bike");
  expect(t.rows()).toEqual([]);
});

test("a post nobody took waits half a minute, then goes again; news goes at once", async () => {
  const t = typed();
  isTaken = false;
  await t.post();
  await t.post();
  expect(told).toHaveLength(1);
  later(31_000);
  await t.post();
  expect(told).toHaveLength(2);
  isTaken = true;
  answerEntry(t.db, t.entry, { refs: [], text: "Done." });
  await t.post();
  expect(told.at(-1)?.isEnd).toBe(true);
});

test("Face ID shows while its card is open, whatever else the turn does, and goes once it is no longer open", async () => {
  const t = typed();
  const turn = t.turn("asg_main", at(0));
  t.seed.run("update thread_entry set turn_id = ? where id = ?", [
    turn,
    t.entry,
  ]);
  const { id } = await submitOwnerRequest(
    OWNER_ASKER,
    faceIdRequestOf("Send the money", "Asked from Ask Life.", new Date()),
    undefined,
    undefined,
    { verifiesOwner: true }
  );
  turnsIn(t.db).set(turn, {
    acts: [{ kind: "requestForOwner", requestForOwner: id }],
    entry: t.entry,
    followUps: new Map(),
    isTap: false,
    say: () => undefined,
    words: [],
  });
  await t.post();
  expect(told.at(-1)).toMatchObject({
    around: { needs: "faceID" },
    isNews: true,
  });
  // Past its deadline the card is no longer open.
  later(11 * MINUTE);
  await t.post();
  expect(told.at(-1)?.around.needs).toBeUndefined();
});

test("through the main session: a typed ask's grounded steps and its answer reach the activity while his phone still listens", async () => {
  const { agentService, fake } = setup();
  agentService.runtimes = { pi: fake.runtime };
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });

  const answered = askLife(
    agentService,
    { inApp: true, key: KEY, words: "What is on tomorrow" },
    () => undefined
  );
  for (let i = 0; i < 40 && fake.said.length < 1; i += 1) {
    await flush();
  }
  const ref = fake.said.at(-1)?.ref ?? "";
  fake.hear(ref, { kind: "words", text: "Lunch with Sam." });
  fake.exit(ref, true);
  await answered;
  await flush();
  expect(told.map((u) => Object.keys(u.phase)[0])).toEqual([
    "answering",
    "answered",
  ]);
});

test("agentsAround hides running workers on explicitly hidden matters and matters linked to hidden people or chats", async () => {
  const t = typed();
  const hiddenPersonWorker = register(t.agentService, {
    brief: "Secret person task",
    folder: t.dir,
    runtime: "fake",
  });
  const visibleWorker = register(t.agentService, {
    brief: "Visible bike task",
    folder: t.dir,
    runtime: "fake",
  });
  const hiddenAsg = asgOf(t.agentService, hiddenPersonWorker);
  const visibleAsg = asgOf(t.agentService, visibleWorker);
  t.seed.run("update assignment set matter_id = ? where id = ?", [
    "matter_000000000091",
    hiddenAsg,
  ]);
  t.seed.run("update assignment set matter_id = ? where id = ?", [
    "matter_000000000092",
    visibleAsg,
  ]);
  t.seed.run(
    "insert into turn (agent_id, assignment_id, matter_id, cause, started_at, begun_at) values (?, ?, ?, 'start', ?, ?)",
    [hiddenPersonWorker, hiddenAsg, "matter_000000000091", at(0), at(0)]
  );
  t.seed.run(
    "insert into turn (agent_id, assignment_id, matter_id, cause, started_at, begun_at) values (?, ?, ?, 'start', ?, ?)",
    [visibleWorker, visibleAsg, "matter_000000000092", at(0), at(0)]
  );

  appendJsonl(MATTER_LOG, MatterEvent, [
    {
      at: at(0),
      by: "model",
      goal: "Private matter with Northwind",
      id: "mev_000000000091",
      kind: "opened",
      matterId: "matter_000000000091",
      origin: "inferred",
      people: ["person:northwind"],
      primary: { at: at(0), channel: "gmail", ref: "msg:gmail|gmail:t91/m91" },
      projects: [],
      title: "Secret Northwind Matter",
    },
    {
      at: at(0),
      by: "model",
      goal: "Tune bicycle",
      id: "mev_000000000092",
      kind: "opened",
      matterId: "matter_000000000092",
      origin: "inferred",
      people: ["person:alder"],
      primary: { at: at(0), channel: "gmail", ref: "msg:gmail|gmail:t92/m92" },
      projects: [],
      title: "Visible Bike Matter",
    },
  ]);

  const basePeople = fakePeople(
    { "+15550100001": "person:northwind", "+15550100002": "person:alder" },
    {
      "person:northwind": { name: "Northwind" },
      "person:alder": { name: "Alder" },
    }
  );
  const realPeople = await readPeopleModule.readPeople();
  const peopleSpy = spyOn(readPeopleModule, "readPeople").mockResolvedValue({
    ...realPeople,
    ...basePeople,
    canon: (ref: string) => ref,
    holdersOf: () => [],
    nameOf: (ref: string) => basePeople.partyOf(ref).name,
    refOf: (ref: string) => ref,
    truth: {
      ...realPeople.truth,
      people: [
        ...realPeople.truth.people,
        ...basePeople.truth.people.map((p) => ({
          ...p,
          aliases: [],
          handles: { email: [], phone: [], whatsapp: [] },
          name: basePeople.partyOf(p.id).name,
          projects: [],
        })),
      ],
    },
  });

  try {
    await changeLocalChatState(
      { hiddenInLife: true, person: "person:northwind" },
      { clientId: "phone" },
      undefined,
      (r) => r
    );
    await t.post();
    expect(told).toHaveLength(1);
    expect(told[0]?.around.agentCount).toBe(1);
    expect(told[0]?.around.agents.map((a) => a.title)).toEqual([
      "Visible Bike Matter",
    ]);
  } finally {
    peopleSpy.mockRestore();
    rmSync(CHAT_MARKS, { force: true });
    rmSync(MATTER_LOG, { force: true });
    rmSync(MATTER_INDEX, { force: true });
    rmSync(`${MATTER_INDEX}-wal`, { force: true });
    rmSync(`${MATTER_INDEX}-shm`, { force: true });
  }
});
