import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import {
  meaningSinceOf,
  readOpenMeaningWaits,
} from "../../agent-service-reads/meaning-wait-reads";
import { reminderById } from "../../agent-service-reads/reminder-reads";
import { clock, HOUR, MIN } from "../../core/clock";
import { setSettings, settings } from "../../core/settings";
import { EVENT_CHANNELS, SEEN_FOR } from "../../events/event-channels";
import { matcherOf } from "../../events/event-match";
import { wakesOnOf } from "../../host/agents/registered-agents";
import { lookForMatterWaits } from "../../host/matters/matter-waits";
import { meaningFilterMatcherOf } from "../../host/matters/observer-readers";
import { recordCorrection } from "../../memory/corrections/record-corrections";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { runMatterArrival } from "../../memory/observer/matter-arrival";
import type { ObserverReaders } from "../../memory/observer/matter-observer-readers";
import { unavailable } from "../../memory/observer/matter-reread";
import {
  appendMeaningHits,
  readMeaningHits,
} from "../../memory/observer/meaning-waits";
import { readPeople } from "../../memory/people/read-people";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import * as zones from "../../memory/time/zone-store";
import { sourceUnitsOf } from "../../memory/units/unit-rules";
import type { EventFilter } from "../../records/registered-agent";
import type { SourceEvent } from "../../records/source";
import { setAssignmentWakeConditions } from "../assignments/assignment-writes";
import { changeReminder } from "../main-session/change-reminder";
import { writeWait } from "../store/agent-service-writes";
import { addAssignment, insertAgent } from "../store/agent-session-writes";
import { closeOpenAssignment } from "../store/assignment-store-writes";
import {
  advance,
  chatSource,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { routeMatterWakes } from "./arrival-route";
import { pollMeaningHits } from "./meaning-hits-poll";

// End-to-end tests for meaning waits through the real tools (`setAssignmentWakeConditions`, `changeReminder`),
// `sourceUnitsOf`/`applyRules`, `runMatterArrival` with a fake model, `lookForMatterWaits`, `routeMatterWakes`, and `pollMeaningHits`.

let before: ReturnType<typeof settings>;
let mocks: { mockRestore: () => void }[] = [];
const dirs: string[] = [];
const openedMatterIds: string[] = [];
let seq = 0;

const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "life-meaning-e2e-"));
  dirs.push(d);
  return d;
};

beforeEach(() => {
  before = settings();
  setSettings({
    agentService: {
      ...before.agentService,
      defaultSelection: { instanceId: "fake" },
    },
  });
  mocks = [spyOn(zones, "zoneNow").mockReturnValue("Europe/Paris")];
});

afterEach(() => {
  setSettings({
    agentService: before.agentService ?? null,
    memory: before.memory ?? null,
  });
  for (const m of mocks) {
    m.mockRestore();
  }
  for (const id of openedMatterIds.splice(0)) {
    const at = clock().toISOString();
    appendMatterEvent(
      {
        at,
        by: "owner",
        ending: "done",
        kind: "closed",
        matterId: id,
        refs: [{ at, channel: "whatsapp", ref: `msg:whatsapp|open-${id}` }],
      },
      { file: MATTER_LOG }
    );
  }
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const readers: ObserverReaders = {
  appointments: () => Promise.resolve(unavailable({ kind: "appointments" })),
  openSteps: () => Promise.resolve(new Map()),
  payments: (req) => Promise.resolve(unavailable(req)),
  projects: () => Promise.resolve([]),
  search: (req) => Promise.resolve(unavailable(req)),
  source: () => Promise.resolve(undefined),
  turnsNear: () => Promise.resolve([]),
  unit: (req) => Promise.resolve(unavailable(req)),
};

const openMatterWorker = (t: ReturnType<typeof setup>) => {
  seq += 1;
  const id = `matter_${seq.toString(16).padStart(12, "0")}`;
  const at = clock().toISOString();
  appendMatterEvent(
    {
      at,
      by: "owner",
      evidence: "strong",
      goal: "Get refund",
      impact: "medium",
      kind: "opened",
      matterId: id,
      matterKey: `k-${id}`,
      origin: "ask",
      people: ["person:test-ana"],
      primary: { at, channel: "whatsapp", ref: `msg:whatsapp|open-${id}` },
      projects: [],
      title: `Refund ${id}`,
    },
    { file: MATTER_LOG }
  );
  openedMatterIds.push(id);
  const agent = insertAgent(t.agentService.db, {
    brief: "worker",
    runtime: "fake",
  });
  const asg = `asg_${id}`;
  addAssignment(t.agentService.db, {
    agentId: agent.id,
    id: asg,
    matter: id,
    openedAt: at,
    openedBy: "owner",
    waitReason: "waiting",
  });
  return { agent: agent.id, asg, id };
};

const setWait = async (
  t: ReturnType<typeof setup>,
  asg: string,
  events: EventFilter[],
  extra: { effectiveAt?: string; reason?: string; until?: string } = {}
) => {
  const s = assignmentOf(t.agentService.db, asg);
  if (!s) {
    throw new Error(`missing assignment ${asg}`);
  }
  return await setAssignmentWakeConditions(
    t.agentService,
    s,
    {
      effectiveAt: extra.effectiveAt,
      events,
      reason: extra.reason ?? "waiting",
      until:
        extra.until ?? new Date(clock().getTime() + 5 * HOUR).toISOString(),
    },
    clock()
  );
};

const ev = (
  id: string,
  text: string,
  overrides: Partial<SourceEvent> = {}
): SourceEvent => ({
  at: clock().toISOString(),
  chat: "Test Ana",
  fromMe: false,
  id,
  sender: "Test Ana",
  source: "whatsapp",
  text,
  ...overrides,
});

const observe = async (
  t: ReturnType<typeof setup>,
  events: SourceEvent[],
  dir: string
) => {
  const people = await readPeople();
  const calls: { kind: string; refs: string[] }[] = [];
  const reply = (kind: string) => (input: unknown) => {
    const obj =
      typeof input === "object" && input !== null
        ? (input as {
            items?: { ref: string }[];
            meaningWaits?: { id: string }[];
          })
        : {};
    const items = obj.items ?? [];
    const waits = obj.meaningWaits ?? [];
    calls.push({ kind, refs: items.map((i) => i.ref) });
    const hits = items.flatMap((i) =>
      waits.map((w) => ({ id: w.id, ref: i.ref }))
    );
    return Promise.resolve(
      kind === "obs" ? { actions: [], meaningHits: hits } : { hits }
    );
  };
  await runMatterArrival(
    {
      at: clock(),
      built: sourceUnitsOf(events, people.resolve),
      fileEvents: [],
      fileLines: new Map(),
    },
    people,
    {
      appointments: false,
      file: join(dir, "m.jsonl"),
      matchesFilter: meaningFilterMatcherOf(people),
      mayStart: () => Promise.resolve(true),
      meaningAsk: reply("only"),
      meaningHitsPath: join(dir, "h.jsonl"),
      meaningWaits: readOpenMeaningWaits(t.agentService.db, people, {
        matterFile: MATTER_LOG,
      }),
      now: clock(),
      observerAsk: reply("obs"),
      online: () => Promise.resolve(true),
      readers,
      seenPath: join(dir, "s.json"),
    }
  );
  return calls;
};

const poll = (t: ReturnType<typeof setup>, dir: string) =>
  pollMeaningHits(t.agentService, readPeople, join(dir, "h.jsonl"), {
    matterFile: MATTER_LOG,
  });

const eventsFor = (t: ReturnType<typeof setup>, asg: string) =>
  t.agentService.db
    .query<{ event_id: string; name: string }, [string]>(
      "select event_id, name from event where assignment_id = ? order by rowid"
    )
    .all(asg);

const REFUND: EventFilter[] = [{ meaning: "refund arrived" }];

test("A: automated no-reply refund mail reaches hits-only call; OTP mail and chat stay out; no words stored", async () => {
  const t = setup();
  const dir = tempDir();
  const m = openMatterWorker(t);
  expect("error" in (await setWait(t, m.asg, REFUND))).toBe(false);
  advance(5 * MIN);
  const mail = (id: string, title: string, text: string) =>
    ev(id, text, {
      chat: id,
      chatName: title,
      sender: "no-reply@shop.example",
      source: "gmail",
    });
  const evs = [
    mail("r1", "Refund", "Your refund of 42 EUR has been processed"),
    mail(
      "c1",
      "Your login code",
      "Use this\n482913\nto sign in to the website"
    ),
    mail("c2", "Hello", "Your verification code is 482913"),
    ev("c3", "Your code is 482913"),
  ];
  advance(5 * MIN);
  const calls = await observe(t, evs, dir);
  const refs = calls.flatMap((c) => c.refs);
  expect(refs).toEqual(["msg:gmail|r1"]);
  expect(readFileSync(join(dir, "h.jsonl"), "utf8")).not.toContain("42 EUR");
  expect(await poll(t, dir)).toBe(1);
  expect(eventsFor(t, m.asg)).toEqual([
    { event_id: `${m.id}:watch:msg:gmail|r1`, name: "matter.woke" },
  ]);
  expect(readMeaningHits(join(dir, "h.jsonl"))).toEqual([]);
});

test("B: once, replay, second line, reword, owner hold, closed matter", async () => {
  const t = setup();
  const dir = tempDir();
  const m = openMatterWorker(t);
  await setWait(t, m.asg, REFUND);
  advance(MIN);
  const a = ev("b1", "L'argent est revenu sur mon compte");
  advance(5 * MIN);
  await observe(t, [a], dir);
  await poll(t, dir);
  expect(eventsFor(t, m.asg)).toHaveLength(1);

  await observe(t, [a], dir);
  await poll(t, dir);
  expect(eventsFor(t, m.asg)).toHaveLength(1);

  const b = ev("b2", "Encore un remboursement arrive ici");
  advance(5 * MIN);
  await observe(t, [a, b], dir);
  await poll(t, dir);
  expect(eventsFor(t, m.asg)).toHaveLength(2);

  await setWait(t, m.asg, [{ meaning: "something else" }]);
  expect(
    readOpenMeaningWaits(t.agentService.db, undefined, {
      matterFile: MATTER_LOG,
    })
      .filter((w) => w.id.includes(m.id))
      .map((w) => w.meaning)
  ).toEqual(["something else"]);

  const at = clock().toISOString();
  appendMatterEvent(
    { at, by: "owner", action: "take", kind: "control", matterId: m.id },
    { file: MATTER_LOG }
  );
  expect(
    readOpenMeaningWaits(t.agentService.db, undefined, {
      matterFile: MATTER_LOG,
    }).filter((w) => w.id.includes(m.id))
  ).toEqual([]);

  const m2 = openMatterWorker(t);
  await setWait(t, m2.asg, REFUND);
  appendMatterEvent(
    {
      at,
      by: "owner",
      ending: "done",
      kind: "closed",
      matterId: m2.id,
      refs: [{ at, channel: "whatsapp", ref: "msg:whatsapp|b1" }],
    },
    { file: MATTER_LOG }
  );
  expect(
    readOpenMeaningWaits(t.agentService.db, undefined, {
      matterFile: MATTER_LOG,
    }).filter((w) => w.id.includes(m2.id))
  ).toEqual([]);
});

test("LOST & LOST2: re-setting same meaning with new reason/until keeps since (before read and before poll)", async () => {
  const t = setup();
  const dir = tempDir();
  const m = openMatterWorker(t);
  const agent = insertAgent(t.agentService.db, {
    brief: "worker",
    runtime: "fake",
  });
  addAssignment(t.agentService.db, {
    agentId: agent.id,
    id: "asg_plain",
    matter: null,
    openedAt: clock().toISOString(),
    openedBy: "owner",
    waitReason: "w",
  });
  await setWait(t, m.asg, REFUND, { reason: "first" });
  await setWait(t, "asg_plain", REFUND, { reason: "first" });

  advance(10 * MIN);
  const l1 = ev("l1", "L'argent est revenu sur mon compte");
  advance(3 * MIN);
  // Re-set with new reason/until before observer reads l1.
  await setWait(t, m.asg, REFUND, { reason: "updated" });
  await setWait(t, "asg_plain", REFUND, { reason: "updated" });
  advance(5 * MIN);
  await observe(t, [l1], dir);
  expect(
    readMeaningHits(join(dir, "h.jsonl")).filter(
      (h) => h.waitId.includes(m.id) || h.waitId === "asg_plain"
    )
  ).toHaveLength(2);
  await poll(t, dir);
  expect(eventsFor(t, m.asg)).toHaveLength(1);
  expect(eventsFor(t, "asg_plain")).toHaveLength(1);

  // LOST2: re-set after hit is saved, before poll picks it up.
  advance(10 * MIN);
  const l2 = ev("l2", "Encore de l'argent revenu");
  advance(5 * MIN);
  await observe(t, [l2], dir);
  await setWait(t, m.asg, REFUND, { reason: "updated again" });
  expect(await poll(t, dir)).toBe(2);
  expect(eventsFor(t, m.asg)).toHaveLength(2);
});

test("EARLIER: a wait asked to count from an earlier time wakes on what came since, also once set again without it", async () => {
  for (const isSetAgain of [false, true]) {
    const t = setup();
    const dir = tempDir();
    const m = openMatterWorker(t);
    const from = clock().toISOString();
    advance(18 * MIN);
    const line = ev("e1", "L'argent est revenu sur mon compte");
    advance(2 * MIN);
    await setWait(t, m.asg, REFUND, { effectiveAt: from });
    if (isSetAgain) {
      advance(MIN);
      await setWait(t, m.asg, REFUND, { reason: "again" });
    }
    advance(5 * MIN);
    await observe(t, [line], dir);
    await poll(t, dir);
    expect(eventsFor(t, m.asg)).toHaveLength(1);
  }
});

test("per-meaning since: adding a second meaning does not restart the first", async () => {
  const t = setup();
  const m = openMatterWorker(t);
  await setWait(t, m.asg, REFUND);
  const firstSince = readOpenMeaningWaits(t.agentService.db, undefined, {
    matterFile: MATTER_LOG,
  }).find((w) => w.id.includes(m.id))?.since;
  advance(10 * MIN);
  await setWait(t, m.asg, [...REFUND, { meaning: "plumber replies" }]);
  const waits = readOpenMeaningWaits(t.agentService.db, undefined, {
    matterFile: MATTER_LOG,
  }).filter((w) => w.id.includes(m.id));
  expect(waits.find((w) => w.meaning === "refund arrived")?.since).toBe(
    firstSince
  );
  expect(waits.find((w) => w.meaning === "plumber replies")?.since).toBe(
    clock().toISOString()
  );
});

test("DOUBLE: word + meaning on the same message wakes a Matter once", async () => {
  const t = setup();
  const dir = tempDir();
  const m = openMatterWorker(t);
  await setWait(t, m.asg, [
    { person: "Test Ana", text_matches: "refund" },
    ...REFUND,
  ]);
  const src: SourceEvent[] = [ev("old", "hi")];
  const cf = join(dir, "c.json");
  const sources = [chatSource(src)];
  await lookForMatterWaits(clock(), {
    channels: [],
    cursorFile: cf,
    logFile: MATTER_LOG,
    sources,
  });
  advance(5 * MIN);
  const line = ev("d1", "the refund arrived today");
  src.push(line);
  advance(MIN);
  const w = await lookForMatterWaits(clock(), {
    channels: [],
    cursorFile: cf,
    logFile: MATTER_LOG,
    sources,
  });
  routeMatterWakes(t.agentService, w.wakes, {
    matterFile: MATTER_LOG,
    people: await readPeople(),
  });
  advance(3 * MIN);
  await observe(t, [line], dir);
  await poll(t, dir);
  expect(eventsFor(t, m.asg)).toEqual([
    { event_id: `${m.id}:watch:msg:whatsapp|d1`, name: "matter.woke" },
  ]);
});

test("NOHOLDER: unleased Matter hit is kept for SEEN_FOR, delivered to new worker, and expires after SEEN_FOR", async () => {
  const t = setup();
  const dir = tempDir();
  const m = openMatterWorker(t);
  await setWait(t, m.asg, REFUND);
  closeOpenAssignment(t.agentService.db, m.asg, { outcome: "stopped" });
  seeding(t.agentService.db).run("update agent set status = 'stopped'", []);
  setSettings({
    agentService: { ...before.agentService, defaultSelection: undefined },
  });

  advance(5 * MIN);
  const line = ev("n1", "L'argent est revenu sur le compte");
  advance(3 * MIN);
  await observe(t, [line], dir);
  expect(await poll(t, dir)).toBe(0);
  expect(
    readMeaningHits(join(dir, "h.jsonl")).filter((h) => h.waitId.includes(m.id))
  ).toHaveLength(1);

  const a2 = insertAgent(t.agentService.db, {
    brief: "worker",
    runtime: "fake",
  });
  addAssignment(t.agentService.db, {
    agentId: a2.id,
    id: "asg_new",
    matter: m.id,
    openedAt: clock().toISOString(),
    openedBy: "owner",
    waitReason: "w",
  });
  expect(await poll(t, dir)).toBe(1);
  expect(eventsFor(t, "asg_new")).toHaveLength(1);
  expect(
    readMeaningHits(join(dir, "h.jsonl")).filter((h) => h.waitId.includes(m.id))
  ).toEqual([]);

  // Expired unleased hit (past SEEN_FOR) is trimmed without waking.
  const m2 = openMatterWorker(t);
  await setWait(t, m2.asg, REFUND);
  closeOpenAssignment(t.agentService.db, m2.asg, { outcome: "stopped" });
  seeding(t.agentService.db).run("update agent set status = 'stopped'", []);
  advance(5 * MIN);
  await observe(t, [ev("n2", "Another refund arrived")], dir);
  advance(SEEN_FOR + MIN);
  expect(await poll(t, dir)).toBe(0);
  expect(readMeaningHits(join(dir, "h.jsonl"))).toEqual([]);
});

test("OWN: owner's own message does not wake a Matter's meaning watch (from_me: false default)", async () => {
  const t = setup();
  const dir = tempDir();
  const m = openMatterWorker(t);
  await setWait(t, m.asg, REFUND);
  advance(MIN);
  const line = ev("o1", "Has the refund arrived yet please?", {
    fromMe: true,
    sender: "me",
  });
  advance(5 * MIN);
  await observe(t, [line], dir);
  await poll(t, dir);
  expect(eventsFor(t, m.asg)).toEqual([]);
});

test("C: unsupported keys refused, reminder revision bump keeps hit, cursor deleted on stop, wakesOnOf shows meaning", async () => {
  const t = setup();
  const hitsPath = join(tempDir(), "h.jsonl");
  const m = openMatterWorker(t);
  const db = t.agentService.db;
  for (const bad of [
    { is_group: true },
    { account: "a@example.com" },
    { latitude: 1, longitude: 2 },
    { quantity: "eur_out" },
    { channels: ["places"] },
    { channels: ["payments"] },
    { channels: ["whatsapp", "payments"] },
  ]) {
    const r = await setWait(t, m.asg, [{ meaning: "x", ...bad }]);
    expect("error" in r).toBe(true);
    expect(() =>
      changeReminder(
        db,
        {
          action: "set",
          said: "s",
          title: "T",
          when: { on: [{ meaning: "x", ...bad }], words: "w" },
        },
        "s",
        null
      )
    ).toThrow();
  }

  const id = changeReminder(
    db,
    {
      action: "set",
      said: "s",
      title: "T",
      when: { on: [{ meaning: "x" }], words: "w" },
    },
    "s",
    null
  ).result.id;
  const row = () => {
    const r = db
      .query<
        { id: string; opened_at: string; closed_at: string | null },
        [string]
      >("select id, opened_at, closed_at from assignment where reminder_id = ?")
      .get(id);
    if (!r) {
      throw new Error("missing reminder assignment");
    }
    return r;
  };
  const cur = () =>
    db
      .query<{ name: string }, []>(
        "select name from cursor where name glob 'wait-meaning*'"
      )
      .all();

  const rev0 = reminderById(db, id)?.revision ?? 0;
  const s0 = meaningSinceOf(db, row());
  advance(MIN);
  changeReminder(
    db,
    { action: "change", reminder: id, said: "s", title: "T2" },
    "s",
    null
  );
  expect(reminderById(db, id)?.revision).toBe(rev0 + 1);
  expect(meaningSinceOf(db, row())).toBe(s0);

  advance(MIN);
  changeReminder(
    db,
    {
      action: "change",
      reminder: id,
      said: "s",
      when: { on: [{ meaning: "y" }], words: "w" },
    },
    "s",
    null
  );
  expect(meaningSinceOf(db, row())).not.toBe(s0);

  changeReminder(db, { action: "stop", reminder: id, said: "s" }, "s", null);
  expect(row().closed_at).not.toBeNull();
  expect(
    cur().filter((c) => c.name === `wait-meaning-since:${row().id}`)
  ).toEqual([]);

  // wakesOnOf shows meaning; exact matcher ignores meaning.
  const people = await readPeople();
  expect(
    wakesOnOf([{ meaning: "invoice ready" }], {
      channels: EVENT_CHANNELS,
      hasNet: false,
      people,
      requestsForOwner: [],
      seen: {},
    })[0]
  ).toMatchObject({ kind: "message", meaning: "invoice ready" });
  expect(
    matcherOf({ meaning: "invoice ready" })?.({
      channel: "whatsapp",
      text: "invoice ready",
    })
  ).toBe(false);

  // Deleted or hidden source never wakes; person + meaning requires both.
  const rem2 = changeReminder(
    db,
    {
      action: "set",
      said: "s",
      title: "Flat",
      when: {
        on: [{ meaning: "the flat is free", person: "Test Ana" }],
        words: "w",
      },
    },
    "s",
    null
  ).result.id;
  const w2 = readOpenMeaningWaits(db, people, { includeMatters: false }).find(
    (w) => w.meaning === "the flat is free"
  );
  if (!w2) {
    throw new Error("missing flat wait");
  }
  expect(rem2).toBeTruthy();
  await recordCorrection({
    kind: "deleted",
    oldHashes: [],
    refs: ["msg:whatsapp|gone1"],
    said: "delete it",
    shown: [],
    withSources: false,
  });
  const baseAt = new Date(clock().getTime() + MIN).toISOString();
  appendMeaningHits(
    [
      {
        at: baseAt,
        channel: "whatsapp",
        eventId: "gone1",
        meaningKey: w2.meaningKey,
        people: ["person:test-ana"],
        ref: "msg:whatsapp|gone1",
        sender: "person:test-ana",
        waitId: w2.id,
      },
      {
        at: baseAt,
        channel: "whatsapp",
        eventId: "bob1",
        meaningKey: w2.meaningKey,
        people: ["person:test-ana", "person:test-bob"],
        ref: "msg:whatsapp|bob1",
        sender: "person:test-bob",
        waitId: w2.id,
      },
      {
        at: baseAt,
        channel: "whatsapp",
        eventId: "ana1",
        meaningKey: w2.meaningKey,
        people: ["person:test-ana", "person:test-bob"],
        ref: "msg:whatsapp|ana1",
        sender: "person:test-ana",
        waitId: w2.id,
      },
    ],
    hitsPath
  );
  expect(await pollMeaningHits(t.agentService, readPeople, hitsPath)).toBe(1);
  expect(
    db
      .query<{ event_id: string }, [string]>(
        "select event_id from event where assignment_id = ?"
      )
      .all(w2.id)
      .map((r) => r.event_id)
  ).toEqual(["ana1"]);

  // Hidden source never wakes.
  appendMeaningHits(
    [
      {
        at: baseAt,
        channel: "whatsapp",
        eventId: "hid1",
        meaningKey: w2.meaningKey,
        people: ["person:test-ana"],
        ref: "msg:whatsapp|hid1",
        sender: "person:test-ana",
        waitId: w2.id,
      },
    ],
    hitsPath
  );
  setSettings({
    memory: { ...settings().memory, hiddenSources: ["whatsapp"] },
  });
  expect(await pollMeaningHits(t.agentService, readPeople, hitsPath)).toBe(0);

  // Two assignments of one agent wake once via routeOf.
  const a3 = insertAgent(db, { brief: "worker", runtime: "fake" });
  addAssignment(db, {
    agentId: a3.id,
    id: "asg_r1",
    matter: null,
    openedAt: clock().toISOString(),
    openedBy: "owner",
    waitReason: "r1",
  });
  addAssignment(db, {
    agentId: a3.id,
    id: "asg_r2",
    matter: null,
    openedAt: clock().toISOString(),
    openedBy: "owner",
    waitReason: "r2",
  });
  const sharedWait = {
    events: [{ meaning: "shared" }],
    reason: "shared",
    until: new Date(clock().getTime() + HOUR).toISOString(),
  };
  writeWait(db, "asg_r1", sharedWait, false);
  writeWait(db, "asg_r2", sharedWait, false);
  setSettings({ memory: { ...settings().memory, hiddenSources: [] } });
  const wR1 = readOpenMeaningWaits(db, people, { includeMatters: false }).find(
    (w) => w.id === "asg_r1"
  );
  if (!wR1) {
    throw new Error("missing asg_r1 wait");
  }
  appendMeaningHits(
    ["asg_r1", "asg_r2"].map((waitId) => ({
      at: baseAt,
      channel: "whatsapp",
      eventId: "dup1",
      meaningKey: wR1.meaningKey,
      ref: "msg:whatsapp|dup1",
      sender: "person:test-ana",
      waitId,
    })),
    hitsPath
  );
  expect(await pollMeaningHits(t.agentService, readPeople, hitsPath)).toBe(1);
});
