import {
  afterEach,
  expect,
  test as it,
  onTestFinished,
  setSystemTime,
} from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { readCursor } from "../../agent-service-reads/agent-service-read";
import { activeAssignmentOfMatter } from "../../agent-service-reads/matter-wake-reads";
import { requestedWakeOf } from "../../agent-service-reads/requested-work";
import { queuedEvents } from "../../agent-service-reads/turn-event-reads";
import { clock, MIN } from "../../core/clock";
import { parseJsonWith } from "../../core/json";
import { setSettings, settings } from "../../core/settings";
import { SEEN_FOR } from "../../events/event-channels";
import { MATTER_HANDED_BACK } from "../../events/events";
import {
  lookForMatterWaits,
  MATTER_WOKE,
  type MatterWake,
} from "../../host/matters/matter-waits";
import { NO_DELETIONS, sourceRefOf } from "../../memory/corrections/deletions";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS, readInForce } from "../../memory/matters/instructions";
import { recordMatterControl } from "../../memory/matters/matter-controls";
import {
  deliveriesFileOf,
  readMatterDeliveries,
} from "../../memory/matters/matter-delivery";
import { readOpenMatterHolders } from "../../memory/matters/matter-folds";
import { readOpenMatters } from "../../memory/matters/matter-index-reads";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import type { SourceEvent } from "../../records/source";
import type { Unit } from "../../records/unit";
import type { Descriptor } from "../../sources/shared/contract";
import type { MatterSeed } from "../../test-data/test-matters";
import {
  matterNowFixture,
  seedMatterEvents,
} from "../../test-data/test-matters";
import { openAssignment, register } from "../assignments/assignment-writes";
import { readWorkerBrief } from "../assignments/role-agents";
import { queue } from "../store/agent-event-writes";
import type { AgentService } from "../store/agent-service-writes";
import { insertAgent, stopAgent } from "../store/agent-session-writes";
import {
  advance,
  asgOf,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { readPeopleOnce } from "./agent-service-polls";
import {
  isOwnPromiseWaitingOf,
  matterArrivalFactsOf,
  pollMatterWakes,
  routeMatterWakes,
} from "./arrival-route";
import { pollHandBacks } from "./hand-back";
import { wakeDue } from "./wake-due";

/** Every agent of agent service `d`, oldest first: what a wake must never add to. */
const agentIdsOf = (d: AgentService) =>
  d.db
    .query<{ id: string }, []>("select id from agent order by created_at")
    .all()
    .map((r) => r.id);

// Unified `matter.woke` routing (#2443, C2): watch matches, `until` expiries, and observer news route facts-only wakes
// to the worker holding the matter's `matter_work` lease, respecting `heldSince` / `control === "owner"`.

const ARRIVAL_FILE = join(tmpdir(), `arrival-route-${process.pid}.jsonl`);
const initialAgentService = settings().agentService ?? null;

afterEach(() => {
  setSystemTime();
  setSettings({ agentService: initialAgentService });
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
  matterKey: "confirm:p-one",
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

const unitOf = (): Unit => ({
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
});

it("an arrival of two people resolves each by its ref alone (regression: map's index reached refOf as `from`, crashing the agent service)", () => {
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
it("one-watch-facts-only-wake: a leased matter's until routes facts-only matter.woke to its worker, its watch match is the agent service poll's; unleased or parked matters spawn no agent", async () => {
  const s = setup();
  const worker = await s.waiting();
  const leasedId = "matter_00000000a101";
  const unleasedId = "matter_00000000a102";
  const parkedId = "matter_00000000a103";

  const leasedAsg = openAssignment(s.agentService, worker, {
    matter: leasedId,
    openedBy: "agent_service",
  });
  const parkedWorker = await s.waiting();
  openAssignment(s.agentService, parkedWorker, {
    matter: parkedId,
    openedBy: "agent_service",
  });
  stopAgent(s.agentService.db, parkedWorker, clock().toISOString());

  expect(activeAssignmentOfMatter(s.agentService.db, leasedId)?.id).toBe(
    leasedAsg
  );
  expect(
    activeAssignmentOfMatter(s.agentService.db, unleasedId)
  ).toBeUndefined();
  expect(activeAssignmentOfMatter(s.agentService.db, parkedId)).toBeUndefined();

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
  expect(
    Object.keys(
      z
        .record(z.string(), z.unknown())
        .parse(JSON.parse(queued[1]?.payload ?? ""))
    ).sort()
  ).toEqual(["at", "matter", "until", "why"]);
});

// Regression case: one-watch-owner-hold-until-hand-back
it("one-watch-owner-hold-until-hand-back: heldSince / control:owner blocks autonomous matter.woke wakes until hand-back wakes the leased worker cleanly", async () => {
  const s = setup();
  const worker = await s.waiting();
  const matterId = "matter_00000000b101";
  const asg = openAssignment(s.agentService, worker, {
    matter: matterId,
    openedBy: "agent_service",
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

it("observer news wakes the leased worker with facts-only matter.woke; unleased news marks offered without spawning an agent", async () => {
  const s = setup();
  const worker = await s.waiting();
  const leasedId = "matter_00000000c301";
  const unleasedId = "matter_00000000c302";
  const leasedAsg = openAssignment(s.agentService, worker, {
    matter: leasedId,
    openedBy: "agent_service",
  });
  const at = clock().toISOString();
  const arrivals = arrivalsOf(
    [
      ["whatsapp|whatsapp:1", ["person:ana"], at, leasedId],
      ["whatsapp|whatsapp:2", ["person:bo"], at, unleasedId],
    ],
    [unitOf()]
  );
  setSettings({
    agentService: { defaultSelection: { instanceId: "fake" } },
  });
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
  // Unleased news claims its own new worker instead of sharing `worker`.
  expect(agentIdsOf(s.agentService)).toHaveLength(2);
  expect(agentIdsOf(s.agentService)).toContain(worker);
  expect(
    Object.keys(readMatterDeliveries(ARRIVAL_FILE) ?? {}).toSorted()
  ).toEqual([leasedId, unleasedId].toSorted());
});

it("a mark of a matter he moved since the poll read it is dropped: his Dismiss stands", async () => {
  const s = setup();
  setSettings({
    agentService: { defaultSelection: { instanceId: "fake" } },
  });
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

// Regression case: out-mode-as-words (replaces out-mode-arrival-chat-key, arrival-out-on-his-project-pin,
// out-mode-holds-chat-key and out-mode-pauses-handed-out-wakes, 17 Dec 2026): "leave Kit to my other assistant" is his
// words, read by the woken worker as a standing instruction, never a code gate that silences the arrival.
it("out-mode-as-words: an arrival about someone he left to another assistant wakes its worker, whose standing instructions carry his words", async () => {
  const s = setup();
  const worker = await s.waiting();
  const kitId = "matter_00000000c401";
  const kitAsg = openAssignment(s.agentService, worker, {
    matter: kitId,
    openedBy: "agent_service",
  });
  advance(5 * MIN);
  appendOwnerInstruction({
    said: "Leave everything about Kit to my other assistant",
    scope: "anything about Kit",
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
  expect(queuedEvents(s.agentService.db, kitAsg)).not.toEqual([]);
  expect(readInForce("agent")).toContain(
    "Scope: anything about Kit. Life does nothing unasked about Kit."
  );
});

const chatReading = (read: () => SourceEvent[]): Descriptor => ({
  kind: "chat",
  label: "WhatsApp",
  name: "whatsapp",
  onMap: false,
  read,
  silentAfter: 1,
});

it("an owner reply in chat does not blanket-drop fresh observer news (spec §What Attention does today)", async () => {
  const s = setup();
  const worker = await s.waiting();
  const matterId = "matter_00000000c501";
  const asg = openAssignment(s.agentService, worker, {
    matter: matterId,
    openedBy: "agent_service",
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
  const chat = chatReading(() => [
    event("whatsapp:1", false, 3),
    event("whatsapp:2", true, 1),
  ]);
  await pollMatterWakes(s.agentService, readPeopleOnce(), {
    ...(() => {
      const a = arrivalsOf(
        [["whatsapp|whatsapp:1", ["person:ana"], now.toISOString(), matterId]],
        [unitOf()]
      );
      return {
        ...a,
        storedMatters: a.storedMatters.map((m) =>
          Object.assign(matterNowFixture(m), { delivered: undefined })
        ),
      };
    })(),
    sources: [chat],
  });
  expect(queuedEvents(s.agentService.db, asg).map((e) => e.name)).toEqual([
    MATTER_WOKE,
  ]);
});

it("matterArrivalFactsOf resolves unit people via refOf and leaves non-chat sources with empty chat", () => {
  const base = matterNowFixture(ARRIVAL_BASE);
  const resolvedFacts = matterArrivalFactsOf(base, [unitOf()], (r) =>
    r === "unknown:Ana" ? "person:p-one" : r
  );
  expect(resolvedFacts).toEqual({
    at: "2026-12-02T09:50:00.000Z",
    chat: "Test Ana",
    id: "whatsapp:9",
    people: ["person:p-one"],
    ref: resolvedFacts?.ref ?? "",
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

it("an arrival's id is the message's own SourceEvent id, the one `message.received` queues, so no agent wakes twice", () => {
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

// stopped-agent-holds-news: with no active standing worker, unleased news queues nothing AND stays undelivered so evidence is retained.
it("a stopped agent holds no news: unleased news queues nothing and retains undelivered evidence", async () => {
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
  // Baseline mark exists only after the first recordMatterDelivered call; matter was never queued so it is not prematurely dropped.
  expect(s.agentService.db.query("select 1 from assignment").all()).toEqual([]);
});

it("a wake on his own promise waits 3 hours for him to do it himself", () => {
  const f = { at: "2026-12-07T10:00:00.000Z", id: "m1" };
  const events = [{ fromMe: true, id: "m1" }];
  const at = (h: number) => new Date(Date.parse(f.at) + h * 60 * MIN);
  expect(isOwnPromiseWaitingOf(events, f, at(2))).toBe(true);
  expect(isOwnPromiseWaitingOf(events, f, at(3))).toBe(false);
  // Someone else's line never waits.
  expect(isOwnPromiseWaitingOf([{ fromMe: false, id: "m1" }], f, at(1))).toBe(
    false
  );
});

/** One poll on news `hours` old whose newest line is his: how often its chat's source was read, and what it queued. */
async function pollOwnLine(hours: number) {
  const s = setup();
  const worker = await s.waiting();
  const matterId = "matter_00000000c601";
  const asg = openAssignment(s.agentService, worker, {
    matter: matterId,
    openedBy: "agent_service",
  });
  const at = new Date(clock().getTime() - hours * 60 * MIN).toISOString();
  let reads = 0;
  const chat = chatReading(() => {
    reads += 1;
    return [
      {
        at,
        chat: "Test Ana",
        fromMe: true,
        id: "whatsapp:1",
        sender: "me",
        source: "whatsapp",
        text: "x",
      },
    ];
  });
  const arrivals = arrivalsOf(
    [["whatsapp|whatsapp:1", ["person:ana"], at, matterId]],
    [unitOf()]
  );
  await pollMatterWakes(s.agentService, readPeopleOnce(), {
    ...arrivals,
    sources: [chat],
    storedMatters: arrivals.storedMatters.map((m) =>
      Object.assign(matterNowFixture(m), { delivered: undefined })
    ),
  });
  return {
    queued: queuedEvents(s.agentService.db, asg).map((e) => e.name),
    reads,
  };
}

// old-news-rereads-its-channel: news no agent took came back every poll, and read weeks of its channel each time.
it("old-news-rereads-its-channel: news past the 3 hours wakes its worker without reading its chat", async () => {
  expect(await pollOwnLine(4)).toEqual({ queued: [MATTER_WOKE], reads: 0 });
  expect(await pollOwnLine(3)).toEqual({ queued: [MATTER_WOKE], reads: 0 });
});

it("news whose newest line is his still waits inside the 3 hours", async () => {
  expect(await pollOwnLine(2)).toEqual({ queued: [], reads: 1 });
});

it("claimed-matter-holds-no-said: work claimed on a matter he asked for never keeps its goal as his words, and still starts under requests-only", async () => {
  const s = setup();
  register(s.agentService, { brief: "Test brief", runtime: "fake" });
  await wakeDue(s.agentService);
  const at = clock().toISOString();
  const before = settings();
  onTestFinished(() =>
    setSettings({ ...before, agentService: before.agentService ?? null })
  );
  setSettings({
    agentService: { ...before.agentService, requestedWorkSince: at },
  });
  const matterId = "matter_00000000b1c7";
  appendMatterEvent({
    at,
    by: "owner",
    goal: "Turn on drafted replies",
    kind: "opened",
    matterId,
    origin: "ask",
    people: [],
    primary: { at, ref: "ask-life:made-up-claim" },
    projects: [],
    said: "sort the made-up thing",
  });
  appendMatterEvent({
    at,
    by: "code",
    kind: "watch",
    matterId,
    watch: {
      ends: false,
      expects: "the made-up thing",
      triggers: [],
      until: at,
    },
  });
  const wake: MatterWake = {
    at,
    eventId: `${matterId}:until:${at}`,
    matter: matterId,
    until: at,
    why: "until",
  };
  setSettings({
    agentService: {
      ...settings().agentService,
      defaultSelection: { instanceId: "fake" },
    },
  });
  await pollMatterWakes(s.agentService, readPeopleOnce(), {
    storedMatters: [],
    wakes: [wake],
  });
  const claimed = s.agentService.db
    .query<AssignmentRow, [string]>(
      "select * from assignment where matter_id = ?"
    )
    .get(matterId);
  expect(claimed?.opened_by).toBe("owner");
  expect(claimed?.said).toBeNull();
  const started = claimed && requestedWakeOf(s.agentService.db, claimed).events;
  expect(started?.map((e) => e.name)).toStrictEqual([MATTER_WOKE]);
});

// Regression (#2551): unleased watch wakes are retained across polls until a worker exists, never dropped.
it("unleased-watch-wakes-retained: pollMatterWakes retains an unleased watch wake and delivers it once a worker exists", async () => {
  const s = setup();
  const at = clock().toISOString();
  const matterId = "matter_000000002551";
  appendMatterEvent({
    at,
    by: "owner",
    goal: "Follow up on boiler repair",
    kind: "opened",
    matterId,
    origin: "ask",
    people: [],
    primary: { at, ref: "ask-life:boiler-repair" },
    projects: [],
    said: "track the boiler repair",
  });
  appendMatterEvent({
    at,
    by: "code",
    kind: "watch",
    matterId,
    watch: {
      ends: false,
      expects: "reply from technician",
      triggers: [{ chat: "Test Ana" }],
    },
  });
  const wake: MatterWake = {
    at,
    eventId: `${matterId}:watch:msg:whatsapp|m2551`,
    matter: matterId,
    source: { at, channel: "whatsapp", sourceRef: "msg:whatsapp|m2551" },
    why: "watch",
  };
  // First poll: no default runtime configured yet; wake is unleased and retained.
  await pollMatterWakes(s.agentService, readPeopleOnce(), {
    storedMatters: [],
    wakes: [wake],
  });
  expect(activeAssignmentOfMatter(s.agentService.db, matterId)).toBeUndefined();

  // Later poll (even with empty incoming wakes, as if matter-waits.json moved on): once a default runtime is configured, a new worker claims and gets the wake.
  setSettings({
    agentService: { defaultSelection: { instanceId: "fake" } },
  });
  await pollMatterWakes(s.agentService, readPeopleOnce(), {
    storedMatters: [],
    wakes: [],
  });
  const claimed = activeAssignmentOfMatter(s.agentService.db, matterId);
  expect(claimed).toBeDefined();
  if (claimed === undefined) {
    throw new Error("expected claimed assignment");
  }
  expect(
    queuedEvents(s.agentService.db, claimed.id).map((e) => e.event_id)
  ).toEqual([wake.eventId]);
});

// Regression (#2551): absent/deleted matters and expired (> SEEN_FOR) unleased watch wakes are dropped, never retained forever.
it("unleased-watch-wakes-drop-absent-and-expired: pollMatterWakes drops wakes for absent matters and wakes past SEEN_FOR", async () => {
  const s = setup();
  const at = clock().toISOString();
  const liveMatterId = "matter_000000002552";
  const missingMatterId = "matter_000000002553";
  appendMatterEvent({
    at,
    by: "owner",
    goal: "Follow up on roof quote",
    kind: "opened",
    matterId: liveMatterId,
    origin: "ask",
    people: [],
    primary: { at, ref: "ask-life:roof-quote" },
    projects: [],
    said: "track the roof quote",
  });
  appendMatterEvent({
    at,
    by: "code",
    kind: "watch",
    matterId: liveMatterId,
    watch: {
      ends: false,
      expects: "quote from roofer",
      triggers: [{ chat: "Test Ana" }],
    },
  });
  const liveWake: MatterWake = {
    at,
    eventId: `${liveMatterId}:watch:msg:whatsapp|m2552`,
    matter: liveMatterId,
    source: { at, channel: "whatsapp", sourceRef: "msg:whatsapp|m2552" },
    why: "watch",
  };
  const missingWake: MatterWake = {
    at,
    eventId: `${missingMatterId}:watch:msg:whatsapp|m2553`,
    matter: missingMatterId,
    source: { at, channel: "whatsapp", sourceRef: "msg:whatsapp|m2553" },
    why: "watch",
  };

  // First poll: matter log exists with liveMatterId; missingMatterId is absent so its wake is dropped immediately.
  await pollMatterWakes(s.agentService, readPeopleOnce(), {
    storedMatters: [],
    wakes: [liveWake, missingWake],
  });
  const storedAfterFirst = parseJsonWith(
    readCursor(s.agentService.db, "unleased_watch_wakes") ?? "[]",
    z.array(z.object({ eventId: z.string() })),
    "unleased_watch_wakes"
  );
  expect(storedAfterFirst.map((w) => w.eventId)).toEqual([liveWake.eventId]);

  // Advance past SEEN_FOR: retained unleased wake expires and cursor is cleared.
  advance(SEEN_FOR + MIN);
  await pollMatterWakes(s.agentService, readPeopleOnce(), {
    storedMatters: [],
    wakes: [],
  });
  expect(readCursor(s.agentService.db, "unleased_watch_wakes")).toBeNull();
});

it("recurring Matter wake reaches the worker via routeMatterWakes after watch.until advances, and replaced watches reject stale wakes", async () => {
  const s = setup();
  const matterId = "matter_00000000c250";
  const cursorFile = join(tmpdir(), `matter-waits-route-${process.pid}.json`);
  onTestFinished(() => rmSync(cursorFile, { force: true }));
  const now = clock();
  const dayStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 9, 0)
  );
  const firstUntilDate = new Date(dayStart.getTime() + 24 * 60 * MIN);
  const firstUntil = firstUntilDate.toISOString();
  const nextUntil = new Date(
    firstUntilDate.getTime() + 24 * 60 * MIN
  ).toISOString();
  const replacedUntil = new Date(
    firstUntilDate.getTime() + 48 * 60 * MIN
  ).toISOString();
  const schedule = {
    at: `${firstUntil.slice(0, 10)}T09:00`,
    every: { n: 1, unit: "day" as const },
  };
  appendMatterEvent({
    at: now.toISOString(),
    by: "owner",
    goal: "Daily check",
    kind: "opened",
    matterId,
    origin: "ask",
    people: [],
    primary: { at: now.toISOString(), ref: "msg:whatsapp|s250" },
    projects: [],
  });
  appendMatterEvent({
    at: now.toISOString(),
    by: "code",
    kind: "watch",
    matterId,
    watch: {
      ends: false,
      expects: "Daily check",
      schedule,
      scheduleZone: "UTC",
      triggers: [],
      until: firstUntil,
    },
  });
  const workerId = await s.waiting();
  const asgId = openAssignment(s.agentService, workerId, {
    matter: matterId,
    openedBy: "owner",
  });

  const fired = await lookForMatterWaits(
    new Date(firstUntilDate.getTime() + MIN),
    {
      channels: [],
      cursorFile,
      logFile: MATTER_LOG,
      sources: [],
    }
  );
  expect(fired.wakes).toHaveLength(1);

  const after = readOpenMatters(NO_DELETIONS, MATTER_LOG).find(
    (m) => m.id === matterId
  );
  expect(Date.parse(after?.watch?.until ?? "")).toBe(Date.parse(nextUntil));
  expect(after?.watch?.firedUntil).toBe(firstUntil);

  // Route through routeMatterWakes: worker gets exactly one queued wake.
  const routeOpts = {
    isOwnerHolding: () => false,
    matterFile: MATTER_LOG,
    matterNow: (id: string) => id,
  };
  const firstRoute = routeMatterWakes(s.agentService, fired.wakes, routeOpts);
  expect(firstRoute.queued).toHaveLength(1);
  // Repeating the same wake does not duplicate the queued event.
  routeMatterWakes(s.agentService, fired.wakes, routeOpts);
  const events = queuedEvents(s.agentService.db, asgId);
  expect(events).toHaveLength(1);
  expect(events[0]?.name).toBe(MATTER_WOKE);

  // Replacing watch.until without matching firedUntil rejects a stale wake.
  appendMatterEvent({
    at: new Date(firstUntilDate.getTime() + 5 * MIN).toISOString(),
    by: "code",
    kind: "watch",
    matterId,
    watch: {
      ends: false,
      expects: "Replaced daily check",
      schedule,
      scheduleZone: "UTC",
      triggers: [],
      until: replacedUntil,
    },
  });
  const [firstWake] = fired.wakes;
  if (!firstWake) {
    throw new Error("Expected recurring wake");
  }
  const staleWake: MatterWake = {
    ...firstWake,
    eventId: `${matterId}:until:${firstUntil}:stale`,
  };
  const staleRoute = routeMatterWakes(s.agentService, [staleWake], routeOpts);
  expect(staleRoute.queued).toHaveLength(0);
  expect(queuedEvents(s.agentService.db, asgId)).toHaveLength(1);
});
