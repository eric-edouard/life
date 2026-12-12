import { afterEach, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { queuedEvents } from "../../agent-service-reads/agent-service-read";
import { leasedAssignmentOf } from "../../agent-service-reads/matter-wake-reads";
import { clock, MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { MATTER_HANDED_BACK } from "../../events/events";
import type { MatterWake } from "../../host/matters/matter-waits";
import { MATTER_WOKE } from "../../host/matters/matter-waits";
import { NO_DELETIONS, sourceRefOf } from "../../memory/corrections/deletions";
import { recordInstruction } from "../../memory/ledger/apply-instruction";
import { INSTRUCTIONS } from "../../memory/ledger/instructions";
import { recordMatterControl } from "../../memory/matters/matter-controls";
import {
  deliveriesFileOf,
  readMatterDeliveries,
} from "../../memory/matters/matter-delivery";
import { readOpenMatterHolders } from "../../memory/matters/matter-folds";
import { readOpenMatters } from "../../memory/matters/matter-index-reads";
import { readMatterHolds } from "../../memory/matters/matter-list";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { MATTER_LOG, UNITS } from "../../memory/store/memory-paths";
import { localDate } from "../../memory/time/zone-store";
import { Unit } from "../../records/unit";
import type { Descriptor } from "../../sources/shared/contract";
import type { MatterSeed } from "../../test-data/test-matters";
import {
  matterNowFixture,
  seedMatterEvents,
} from "../../test-data/test-matters";
import { insertAgent, openAssignment } from "../assignments/assignment-writes";
import { readWorkerBrief } from "../assignments/role-agents";
import type { AgentService } from "../store/agent-service-writes";
import { parkAgentMatterWork, queue } from "../store/agent-service-writes";
import {
  advance,
  asgOf,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { readPeopleOnce } from "./agent-service-polls";
import {
  hasAnsweredOf,
  isOwnPromiseWaitingOf,
  matterArrivalFactsOf,
  pollMatterWakes,
  routeMatterWakes,
} from "./arrival-route";
import { pollHandBacks } from "./hand-back";
import { assignmentWakeOf, readIsHeld } from "./wake-rule";

/** Every agent of agent service `d`, oldest first: what a wake must never add to. */
const agentIdsOf = (d: AgentService) =>
  d.db
    .query<{ id: string }, []>("select id from agent order by created_at")
    .all()
    .map((r) => r.id);

// Unified `matter.woke` routing (#2443, C2): watch matches, `until` expiries, and observer news route facts-only wakes
// to the worker holding the matter's `matter_work` lease, respecting `heldSince` / `control === "owner"`.

const ARRIVAL_FILE = join(tmpdir(), `arrival-route-${process.pid}.jsonl`);

afterEach(() => {
  setSystemTime();
  rmSync(ARRIVAL_FILE, { force: true });
  rmSync(`${ARRIVAL_FILE}.sqlite`, { force: true });
  rmSync(deliveriesFileOf(ARRIVAL_FILE), { force: true });
  rmSync(INSTRUCTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
  rmSync(deliveriesFileOf(MATTER_LOG), { force: true });
});

const ARRIVAL_BASE: MatterSeed = {
  at: "2026-12-02T10:00:00.000Z",
  delivery: "offer",
  evidence: "strong",
  goal: "Reply to P One",
  id: "matter_111111111111",
  impact: "high",
  matterKey: "reply:p-one",
  people: ["person:p-one"],
  primary: {
    at: "2026-12-02T09:50:00.000Z",
    channel: "whatsapp",
    quote: "Need confirmation",
    ref: "msg:whatsapp|whatsapp:9",
  },
  steps: [{ kind: "to_do", ref: "msg:whatsapp|whatsapp:9" }],
  title: "Confirmation",
};

const arrivalMatterOf = (
  msg: string,
  people: string[],
  at: string,
  n: number,
  id?: string
): MatterSeed => ({
  ...ARRIVAL_BASE,
  at,
  id: id ?? `matter_${n.toString(16).padStart(12, "0")}`,
  people,
  primary: {
    at,
    channel: msg.slice(0, msg.indexOf("|")),
    quote: "A line",
    ref: `msg:${msg}`,
  },
  steps: [{ kind: "to_do", ref: `msg:${msg}` }],
});

function arrivalsOf(
  list: [string, string[], string, string?][],
  units: Unit[] = []
) {
  const withRefs = units.map((u) => ({
    ...u,
    refs: [...u.refs, ...list.map(([m]) => m.slice(m.indexOf("|") + 1))],
  }));
  return {
    matterFile: ARRIVAL_FILE,
    storedMatters: list.map(([msg, people, at, id], i) =>
      arrivalMatterOf(msg, people, at, i + 1, id)
    ),
    units: withRefs,
    wakes: [] as MatterWake[],
  };
}

const unitOf = (): Unit =>
  ({
    date: "2026-11-18",
    end: clock().toISOString(),
    hash: "0123456789abcdef",
    id: "unit_0000000000a1",
    key: "Test Ana",
    people: ["unknown:Ana"],
    refs: ["whatsapp:9"],
    schemaVersion: 1,
    source: "whatsapp",
    start: clock().toISOString(),
    stats: { chars: 10, fromMe: 0, items: 1 },
    title: "Ana",
  }) as Unit;

test("an arrival of two people resolves each by its ref alone (regression: map's index reached refOf as `from`, crashing the agent service)", () => {
  const refOf = (ref: string, ...rest: unknown[]) => {
    if (rest.length > 0) {
      throw new Error(`refOf got extra arguments: ${rest.join(",")}`);
    }
    return `person:${ref}`;
  };
  const got = matterArrivalFactsOf(
    { ...matterNowFixture(ARRIVAL_BASE), people: ["ana", "bo"] },
    [],
    refOf
  );
  expect(got?.people).toEqual(["person:ana", "person:bo"]);
});

// Regression case: one-watch-facts-only-wake
test("one-watch-facts-only-wake: a leased matter's until routes facts-only matter.woke to its worker, its watch match is the agent service poll's; unleased or parked matters spawn no agent", async () => {
  const s = setup();
  const worker = await s.waiting();
  const leasedId = "matter_00000000a101";
  const unleasedId = "matter_00000000a102";
  const parkedId = "matter_00000000a103";

  const leasedAsg = openAssignment(s.agentService, worker, {
    matter: leasedId,
    openedBy: "desk",
  });
  const parkedWorker = await s.waiting();
  openAssignment(s.agentService, parkedWorker, {
    matter: parkedId,
    openedBy: "desk",
  });
  parkAgentMatterWork(s.agentService.db, parkedWorker);

  expect(leasedAssignmentOf(s.agentService.db, leasedId)?.id).toBe(leasedAsg);
  expect(leasedAssignmentOf(s.agentService.db, unleasedId)).toBeUndefined();
  expect(leasedAssignmentOf(s.agentService.db, parkedId)).toBeUndefined();

  const at = clock().toISOString();
  const wakes: MatterWake[] = [
    {
      at,
      eventId: `${leasedId}:watch:msg:whatsapp|m1`,
      matter: leasedId,
      source: { at, channel: "whatsapp", sourceRef: "msg:whatsapp|m1" },
      why: "watch",
    },
    {
      at,
      eventId: `${leasedId}:until:${at}`,
      matter: leasedId,
      until: at,
      why: "until",
    },
    {
      at,
      eventId: `${unleasedId}:watch:msg:whatsapp|m2`,
      matter: unleasedId,
      source: { at, channel: "whatsapp", sourceRef: "msg:whatsapp|m2" },
      why: "watch",
    },
    {
      at,
      eventId: `${parkedId}:watch:msg:whatsapp|m3`,
      matter: parkedId,
      source: { at, channel: "whatsapp", sourceRef: "msg:whatsapp|m3" },
      why: "watch",
    },
  ];
  const res = routeMatterWakes(s.agentService, wakes, {
    isOwnerHolding: () => false,
    matterNow: (id) => id,
  });
  // One wake path: both watch and until wakes on a leased matter route through `routeMatterWakes`.
  expect(res.queued.map((w) => w.eventId)).toEqual([
    `${leasedId}:watch:msg:whatsapp|m1`,
    `${leasedId}:until:${at}`,
  ]);
  expect(res.unleased.map((w) => w.matter)).toEqual([unleasedId, parkedId]);
  expect(agentIdsOf(s.agentService)).toEqual([worker, parkedWorker]);

  const queued = queuedEvents(s.agentService.db, leasedAsg);
  expect(queued.map((e) => [e.name, e.event_id])).toEqual([
    [MATTER_WOKE, `${leasedId}:watch:msg:whatsapp|m1`],
    [MATTER_WOKE, `${leasedId}:until:${at}`],
  ]);
  expect(Object.keys(JSON.parse(queued[1]?.payload ?? "")).sort()).toEqual([
    "at",
    "matter",
    "until",
    "why",
  ]);
});

// Regression case: one-watch-owner-hold-until-hand-back
test("one-watch-owner-hold-until-hand-back: heldSince / control:owner blocks autonomous matter.woke wakes until hand-back wakes the leased worker cleanly", async () => {
  const s = setup();
  const worker = await s.waiting();
  const matterId = "matter_00000000b101";
  const asg = openAssignment(s.agentService, worker, {
    matter: matterId,
    openedBy: "desk",
  });
  const t0 = clock().toISOString();
  appendMatterEvent({
    at: t0,
    by: "owner",
    goal: "Book locksmith",
    kind: "opened",
    matterId,
    origin: "ask",
    people: [],
    primary: { at: t0, ref: "msg:whatsapp|open-hb" },
    projects: [],
  });
  appendMatterEvent({
    action: "take",
    at: t0,
    by: "owner",
    kind: "control",
    matterId,
  });

  // Record initial held state in pollHandBacks.
  pollHandBacks(s.agentService, readOpenMatterHolders());
  expect(queuedEvents(s.agentService.db, asg)).toEqual([]);

  // While owner holds the matter, autonomous watch wake is blocked.
  const wake: MatterWake = {
    at: t0,
    eventId: `${matterId}:watch:msg:whatsapp|m-held`,
    matter: matterId,
    source: { at: t0, channel: "whatsapp", sourceRef: "msg:whatsapp|m-held" },
    why: "watch",
  };
  await pollMatterWakes(s.agentService, readPeopleOnce(), {
    matterFile: ARRIVAL_FILE,
    storedMatters: [],
    wakes: [wake],
  });
  expect(queuedEvents(s.agentService.db, asg)).toEqual([]);

  // Owner hands the matter back -> pollHandBacks queues `matter.handed_back` at once.
  advance(MIN);
  appendMatterEvent({
    action: "hand_back",
    at: clock().toISOString(),
    by: "owner",
    kind: "control",
    matterId,
  });
  pollHandBacks(s.agentService, readOpenMatterHolders());
  expect(queuedEvents(s.agentService.db, asg).map((e) => e.name)).toEqual([
    MATTER_HANDED_BACK,
  ]);
});

test("observer news wakes the leased worker with facts-only matter.woke; unleased news marks offered without spawning an agent", async () => {
  const s = setup();
  const worker = await s.waiting();
  const leasedId = "matter_00000000c301";
  const unleasedId = "matter_00000000c302";
  const leasedAsg = openAssignment(s.agentService, worker, {
    matter: leasedId,
    openedBy: "desk",
  });
  const at = clock().toISOString();
  const arrivals = arrivalsOf(
    [
      ["whatsapp|whatsapp:1", ["person:ana"], at, leasedId],
      ["whatsapp|whatsapp:2", ["person:bo"], at, unleasedId],
    ],
    [unitOf()]
  );
  await pollMatterWakes(s.agentService, readPeopleOnce(), {
    ...arrivals,
    storedMatters: seedMatterEvents(arrivals.storedMatters, ARRIVAL_FILE).map(
      (m) => ({ ...m, delivered: undefined })
    ),
  });
  const woken = queuedEvents(s.agentService.db, leasedAsg);
  expect(woken.map((e) => [e.name, e.event_id])).toEqual([
    [MATTER_WOKE, `${leasedId}:news:whatsapp:1`],
  ]);
  expect(JSON.parse(woken[0]?.payload ?? "")).toEqual({
    at,
    matter: leasedId,
    source: {
      at,
      channel: "whatsapp",
      sourceRef: "msg:whatsapp|whatsapp:1",
    },
    why: "news",
  });
  expect(agentIdsOf(s.agentService)).toEqual([worker]);
  expect(
    Object.keys(readMatterDeliveries(ARRIVAL_FILE) ?? {}).toSorted()
  ).toEqual([leasedId, unleasedId].toSorted());
});

test("a mark of a matter he moved since the poll read it is dropped: his Dismiss stands", async () => {
  const s = setup();
  const agent = await s.waiting();
  advance(5 * MIN);
  const arrivals = arrivalsOf(
    [["whatsapp|whatsapp:9", ["person:ana"], clock().toISOString()]],
    [unitOf()]
  );
  const [m] = seedMatterEvents(arrivals.storedMatters, ARRIVAL_FILE);
  if (!m) {
    throw new Error("expected seeded matter");
  }
  const seeded = {
    ...arrivals,
    storedMatters: [{ ...m, delivered: undefined }],
  };
  queue(s.agentService.db, "message.received", [
    {
      assignment: asgOf(s.agentService, agent),
      eventId: "whatsapp:9",
      payload: {},
    },
  ]);
  await pollMatterWakes(s.agentService, readPeopleOnce(), seeded);
  expect(readMatterDeliveries(ARRIVAL_FILE)?.[m.id]).toBeDefined();
  recordMatterControl(m.id, { kind: "dismiss" }, { file: ARRIVAL_FILE });
  await pollMatterWakes(s.agentService, readPeopleOnce(), seeded);
  expect(readOpenMatters(NO_DELETIONS, ARRIVAL_FILE)).toEqual([]);
  expect(readMatterDeliveries(ARRIVAL_FILE)?.[m.id]).toBeUndefined();
});

test("an arrival about someone under his out mode wakes no worker and is marked offered", async () => {
  const s = setup();
  const worker = await s.waiting();
  const kitId = "matter_00000000c401";
  const kitAsg = openAssignment(s.agentService, worker, {
    matter: kitId,
    openedBy: "desk",
  });
  advance(5 * MIN);
  recordInstruction({
    effect: "out",
    said: "Leave everything about Kit to my other assistant",
    scope: "person:test-kit",
    text: "Life does nothing unasked about Kit.",
  });
  const at = clock().toISOString();
  const arrivals = arrivalsOf(
    [["whatsapp|whatsapp:11", ["person:test-kit"], at, kitId]],
    [unitOf()]
  );
  await pollMatterWakes(s.agentService, readPeopleOnce(), {
    ...arrivals,
    storedMatters: seedMatterEvents(arrivals.storedMatters, ARRIVAL_FILE).map(
      (m) => ({ ...m, delivered: undefined })
    ),
  });
  expect(queuedEvents(s.agentService.db, kitAsg)).toEqual([]);
  expect(readMatterDeliveries(ARRIVAL_FILE)?.[kitId]).toBeDefined();
});

// Regression case: out-mode-arrival-chat-key (#2303): his out mode on a chat (`channel:<chat key>`, as `matter-catch.ts`
// scopes one) was checked without the arrival's chat key, so a matter arriving in that chat still woke its worker.
test("out-mode-arrival-chat-key: an arrival in a chat under his out mode wakes no worker and is marked offered", async () => {
  const s = setup();
  const worker = await s.waiting();
  const id = "matter_00000000c402";
  const asg = openAssignment(s.agentService, worker, {
    matter: id,
    openedBy: "desk",
  });
  advance(5 * MIN);
  recordInstruction({
    effect: "out",
    said: "Leave the chat with Ana to my other assistant",
    scope: "channel:ana-chat",
    text: "Life does nothing unasked in the chat with Ana.",
  });
  const arrivals = arrivalsOf(
    [["whatsapp|whatsapp:12", ["person:ana"], clock().toISOString(), id]],
    [{ ...unitOf(), key: "ana-chat" }]
  );
  await pollMatterWakes(s.agentService, readPeopleOnce(), {
    ...arrivals,
    storedMatters: seedMatterEvents(arrivals.storedMatters, ARRIVAL_FILE).map(
      (m) => ({ ...m, delivered: undefined })
    ),
  });
  expect(queuedEvents(s.agentService.db, asg)).toEqual([]);
  expect(readMatterDeliveries(ARRIVAL_FILE)?.[id]).toBeDefined();
});

// Regression case: arrival-out-on-his-project-pin (#2303, rewritten #2905 on an `opened` project): a matter's project
// under his out mode must reach the arrival's out check, so a matter under a project he left to another assistant wakes no one.
test("arrival-out-on-his-project-pin: an arrival on a matter whose project is under his out mode wakes no worker", async () => {
  const s = setup();
  const worker = await s.waiting();
  const id = "matter_00000000c403";
  const asg = openAssignment(s.agentService, worker, {
    matter: id,
    openedBy: "desk",
  });
  advance(5 * MIN);
  recordInstruction({
    effect: "out",
    said: "Leave the boat project to my other assistant",
    scope: "project:test-boat",
    text: "Life does nothing unasked on the boat project.",
  });
  const arrivals = arrivalsOf(
    [["whatsapp|whatsapp:13", ["person:ana"], clock().toISOString(), id]],
    [unitOf()]
  );
  seedMatterEvents(
    arrivals.storedMatters.map((m) =>
      m.id === id ? { ...m, projects: ["test-boat"] } : m
    ),
    ARRIVAL_FILE
  );
  await pollMatterWakes(s.agentService, readPeopleOnce(), {
    ...arrivals,
    storedMatters: undefined,
  });
  expect(queuedEvents(s.agentService.db, asg)).toEqual([]);
  expect(readMatterDeliveries(ARRIVAL_FILE)?.[id]).toBeDefined();
});

// Regression case: out-mode-holds-chat-key (#2752): the hand-out and `readMatterHolds` checked his out mode without the
// matter's chat key, so `channel:<chat key>` held on arrival wakes only.
test("out-mode-holds-chat-key: his out mode on a chat holds a matter from that chat in readMatterHolds", () => {
  const id = "matter_00000000c403";
  const [m] = seedMatterEvents(
    arrivalsOf([
      ["whatsapp|whatsapp:13", ["person:ana"], clock().toISOString(), id],
    ]).storedMatters,
    ARRIVAL_FILE
  );
  if (!m) {
    throw new Error("expected seeded matter");
  }
  const index = `${ARRIVAL_FILE}.index`;
  const unitFile = join(UNITS, `${localDate(clock().toISOString())}.jsonl`);
  appendJsonl(unitFile, Unit, [
    { ...unitOf(), key: "ana-chat", refs: ["whatsapp:13"] },
  ]);
  try {
    recordInstruction({
      effect: "out",
      said: "Leave the chat with Ana to my other assistant",
      scope: "channel:ana-chat",
      text: "Life does nothing unasked in the chat with Ana.",
    });
    expect(readMatterHolds(ARRIVAL_FILE, index).isOut(m.id)).toBe(true);
    rmSync(unitFile);
    expect(readMatterHolds(ARRIVAL_FILE, index).isOut(m.id)).toBe(false);
  } finally {
    rmSync(unitFile, { force: true });
    rmSync(index, { force: true });
  }
});

// Regression case: out-mode-pauses-handed-out-wakes
test("out-mode-pauses-handed-out-wakes: under his out mode a handed-out assignment wakes only on his words; one he started still wakes (#2302)", () => {
  const s = setup();
  const kitId = "matter_00000000c402";
  seedMatterEvents([
    arrivalMatterOf(
      "whatsapp|whatsapp:12",
      ["person:test-kit"],
      clock().toISOString(),
      0,
      kitId
    ),
  ]);
  const handed = openAssignment(s.agentService, "agt_handed", {
    matter: kitId,
    openedBy: "desk",
  });
  const started = openAssignment(s.agentService, "agt_started", {
    matter: kitId,
    openedBy: "owner",
  });
  const rowOf = (id: string) => {
    const row = s.agentService.db
      .query<AssignmentRow, [string]>("select * from assignment where id = ?")
      .get(id);
    if (!row) {
      throw new Error(`no assignment ${id}`);
    }
    return row;
  };
  const wakes = (id: string) =>
    assignmentWakeOf(
      s.agentService.db,
      rowOf(id),
      readIsHeld(),
      () => false
    ) !== null;
  // Each first turn is due.
  expect([wakes(handed), wakes(started)]).toEqual([true, true]);
  recordInstruction({
    effect: "out",
    said: "Leave everything about Kit to my other assistant",
    scope: "person:test-kit",
    text: "Life does nothing unasked about Kit.",
  });
  expect([wakes(handed), wakes(started)]).toEqual([false, true]);
});

test("he answered after an arrival's newest line: no worker wakes; a line of his before it, or none, still wakes", async () => {
  const at = "2026-11-18T09:05:00.000Z";
  const line = (id: string, minute: number, fromMe: boolean) => ({
    at: `2026-11-18T09:0${minute}:00.000Z`,
    fromMe,
    id,
  });
  const f = { at, id: "whatsapp:9" };
  expect(
    hasAnsweredOf([line("whatsapp:9", 1, false), line("w:10", 2, true)], f)
  ).toBe(true);
  expect(
    hasAnsweredOf([line("w:8", 0, true), line("whatsapp:9", 1, false)], f)
  ).toBe(false);
  expect(
    hasAnsweredOf([line("whatsapp:9", 1, true), line("w:10", 2, true)], f)
  ).toBe(false);
  expect(hasAnsweredOf([line("w:10", 2, true)], f)).toBe(false);

  const s = setup();
  const worker = await s.waiting();
  const matterId = "matter_00000000c501";
  const asg = openAssignment(s.agentService, worker, {
    matter: matterId,
    openedBy: "desk",
  });
  const now = clock();
  const event = (id: string, fromMe: boolean, minutes: number) => ({
    at: new Date(now.getTime() - minutes * MIN).toISOString(),
    chat: "Test Ana",
    fromMe,
    id,
    sender: fromMe ? "me" : "ana",
    source: "whatsapp" as const,
    text: "x",
  });
  const chat = {
    kind: "chat",
    label: "WhatsApp",
    name: "whatsapp",
    read: () => [event("whatsapp:1", false, 3), event("whatsapp:2", true, 1)],
    silentAfter: 1,
  } as unknown as Descriptor;
  await pollMatterWakes(s.agentService, readPeopleOnce(), {
    ...(() => {
      const a = arrivalsOf(
        [["whatsapp|whatsapp:1", ["person:ana"], now.toISOString(), matterId]],
        [unitOf()]
      );
      return {
        ...a,
        storedMatters: a.storedMatters.map((m) => ({
          ...matterNowFixture(m),
          delivered: undefined,
        })),
      };
    })(),
    sources: [chat],
  });
  expect(queuedEvents(s.agentService.db, asg)).toEqual([]);
});

test("matterArrivalFactsOf resolves unit people via refOf and leaves non-chat sources with empty chat", () => {
  const base = matterNowFixture(ARRIVAL_BASE);
  const resolvedFacts = matterArrivalFactsOf(base, [unitOf()], (r) =>
    r === "unknown:Ana" ? "person:p-one" : r
  );
  expect(resolvedFacts).toEqual({
    at: "2026-12-02T10:00:00.000Z",
    chat: "Test Ana",
    id: "whatsapp:9",
    people: ["person:p-one"],
    source: "whatsapp",
  });

  const paymentFacts = matterArrivalFactsOf(
    {
      ...base,
      sources: [
        {
          at: "2026-12-02T09:55:00.000Z",
          channel: "payments",
          ref: "pay_1",
        },
      ],
    },
    [unitOf()],
    (r) => r
  );
  expect(paymentFacts?.chat).toBe("");
  expect(paymentFacts?.source).toBe("agent");

  const reordered = matterArrivalFactsOf(
    {
      ...base,
      sources: [
        {
          at: "2026-12-02T09:58:00.000Z",
          channel: "whatsapp",
          ref: "msg:whatsapp|whatsapp:12",
        },
        ...(base.sources ?? []),
      ],
    },
    [unitOf()],
    (r) => r
  );
  expect(reordered?.id).toBe("whatsapp:12");
});

test("an arrival's id is the message's own SourceEvent id, the one `message.received` queues, so no agent wakes twice", () => {
  for (const id of ["whatsapp:3EB0AA", "gmail:thread-1|msg-2"]) {
    const got = matterArrivalFactsOf(
      {
        ...matterNowFixture(ARRIVAL_BASE),
        sources: [
          {
            at: "2026-12-02T10:00:00.000Z",
            channel: "whatsapp",
            ref: sourceRefOf("whatsapp", id),
          },
        ],
      },
      [],
      (r) => r
    );
    expect(got?.id).toBe(id);
  }
});

// stopped-agent-holds-news: with no active leased worker, unleased news is queued for no one, on any poll: its matter
// offered, left for the hand-out.
test("a stopped agent holds no news: unleased news queues nothing, its matter offered", async () => {
  const s = setup();
  s.agentService.runtimes.claude = s.fake.runtime;
  const { id: stopped } = insertAgent(s.agentService.db, {
    brief: readWorkerBrief(),
    runtime: "claude",
  });
  seeding(s.agentService.db).run(
    "update agent set status = 'stopped' where id = ?",
    [stopped]
  );
  const arrivals = arrivalsOf(
    [["whatsapp|whatsapp:21", ["person:ana"], clock().toISOString()]],
    [unitOf()]
  );
  rmSync(ARRIVAL_FILE, { force: true });
  const seededMatters = seedMatterEvents(arrivals.storedMatters, ARRIVAL_FILE);
  const seeded = {
    ...arrivals,
    storedMatters: seededMatters.map((m) => ({ ...m, delivered: undefined })),
  };
  await pollMatterWakes(s.agentService, readPeopleOnce(), seeded);
  await pollMatterWakes(s.agentService, readPeopleOnce(), seeded);
  expect(s.agentService.db.query("select 1 from event").all()).toEqual([]);
  expect(
    readMatterDeliveries(ARRIVAL_FILE)?.[seededMatters[0]?.id ?? ""]
  ).toBeDefined();
});

test("a wake on his own promise waits his `ownPromiseWaitHours`; 0 wakes at once", () => {
  const f = { at: "2026-12-07T10:00:00.000Z", id: "m1" };
  const events = [{ fromMe: true, id: "m1" }];
  const at = (h: number) => new Date(Date.parse(f.at) + h * 60 * MIN);
  expect(isOwnPromiseWaitingOf(events, f, at(2))).toBe(true);
  expect(isOwnPromiseWaitingOf(events, f, at(3))).toBe(false);
  expect(isOwnPromiseWaitingOf(events, f, at(5), 6)).toBe(true);
  expect(isOwnPromiseWaitingOf(events, f, at(0), 0)).toBe(false);
  // Someone else's line never waits.
  expect(isOwnPromiseWaitingOf([{ fromMe: false, id: "m1" }], f, at(1))).toBe(
    false
  );
});
