import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";

import {
  changeLog,
  conversations,
  events,
  heartbeatReasons,
  heartbeats,
  quietRanges,
  sources,
  timelineSpans,
  transcriptionJobs,
} from "@voice/db/schema";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";

import {
  mapJob,
  OWNER_TOKEN,
  seedTranscript,
  storeEdit,
  testConfig,
  testDb,
} from "../../test-support/testing";
import { createApp } from "../app";
import { setOwnerTitle } from "../intelligence/titles";
import type { Inputs } from "../reads/conversation-state";
import { conversationStates } from "../reads/conversation-state";
import { feed } from "../reads/feed";
import { services } from "../services";
import { markDirty } from "../store/audio/sources";
import { setSwitches } from "../store/housekeeping/switches";
import type { Edit, GroupingInput, Range } from "./grouping";
import {
  anchorId,
  anchorOf,
  groupSource,
  regroupAfterCommit,
  regroupDirty,
  segment,
} from "./grouping";

// ---- The cases in apps/server/fixtures/segmentation ------------------------------------------

// After PIECES_BEFORE, so the new rule alone applies; the pin's tests go before it.
const BASE = 1_800_000_000_000;
const at = (s: number) => BASE + Math.round(s * 1000);
const r = ([a, b]: [number, number]): Range => [at(a), at(b)];

const RangeTuple = z.tuple([z.number(), z.number()]);
const CaseSchema = z.object({
  case: z.string(),
  dictation: z.array(RangeTuple).optional(),
  edits: z
    .array(
      z.object({
        at: z.number().optional(),
        from: z.number().optional(),
        kind: z.enum(["split", "aiSplit", "merge"]),
        to: z.number().optional(),
        undone: z.boolean().optional(),
      })
    )
    .optional(),
  expected: z.array(
    z.object({ end: z.number(), id: z.string(), start: z.number() })
  ),
  pauses: z.array(z.number()).optional(),
  previous: z.array(z.number()).optional(),
  spans: z.array(
    z.object({
      breaks: z.array(z.string()),
      end: z.number(),
      start: z.number(),
    })
  ),
  speech: z.array(RangeTuple).optional(),
  unanalyzed: z.array(RangeTuple).optional(),
  words: z.array(RangeTuple).optional(),
});
type Case = z.infer<typeof CaseSchema>;

const dir = new URL("../../fixtures/segmentation/", import.meta.url);
const cases = (
  await Promise.all(
    (await readdir(dir))
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map(async (f) =>
        z.array(CaseSchema).parse(await Bun.file(new URL(f, dir)).json())
      )
  )
).flat();

const editOf = (e: NonNullable<Case["edits"]>[number]): Edit[] => {
  if (e.undone === true) {
    return [];
  }
  return e.kind === "merge"
    ? [{ from: at(e.from ?? 0), kind: "merge", to: at(e.to ?? 0) }]
    : [{ ai: e.kind === "aiSplit", at: at(e.at ?? 0), kind: "split" }];
};

const NONE = {
  dictation: [],
  edits: [],
  pauses: [],
  previous: [],
  speech: [],
  unanalyzed: [],
  words: [],
};
const inputOf = (raw: Case): GroupingInput => {
  const c = { ...NONE, ...raw };
  return {
    dictation: c.dictation.map(r),
    edits: c.edits.flatMap(editOf),
    pauses: c.pauses.map(at),
    previous: c.previous.map(at),
    spans: c.spans.map((s) => ({ ...s, end: at(s.end), start: at(s.start) })),
    speech: c.speech.map(r),
    unanalyzed: c.unanalyzed.map(r),
    words: c.words.map(r),
  };
};

test("a group claims a live conversation's anchor before a retired one's", () => {
  const input: GroupingInput = {
    dictation: [],
    edits: [],
    pauses: [],
    previous: [at(5)],
    retired: [at(0)],
    spans: [{ breaks: [], end: at(60), start: at(0) }],
    speech: [r([0, 60])],
    unanalyzed: [],
    words: [],
  };
  expect(segment(input).conversations.map((g) => g.anchor)).toEqual([at(5)]);
  // With no live one to claim, the retired id comes back.
  expect(
    segment({ ...input, previous: [] }).conversations.map((g) => g.anchor)
  ).toEqual([at(0)]);
});

test("the shared segmentation cases are there", () => {
  expect(cases.length).toBeGreaterThanOrEqual(15);
});

test.each(cases.map((c) => [c.case, c] as const))(
  "segmentation: %s",
  (_, c) => {
    const { conversations: grouped } = segment(inputOf(c));
    expect(
      grouped.map((g) => ({
        end: g.end,
        id: anchorId(g.anchor),
        start: g.start,
      }))
    ).toEqual(
      c.expected.map((e) => ({ ...e, end: at(e.end), start: at(e.start) }))
    );
  }
);

test("anchor ids are the phone's UUIDs, both ways", () => {
  expect(anchorId(0x01_a1_39_76_5b_01)).toBe(
    "00000000-0000-8000-8000-01a139765b01"
  );
  expect(anchorOf("00000000-0000-8000-8000-01a139765b01")).toBe(
    0x01_a1_39_76_5b_01
  );
  expect(anchorOf(randomUUID())).toBeNull();
});

// ---- Routes and the database ---------------------------------------------------

let env: Awaited<ReturnType<typeof testDb>>;
let app: ReturnType<typeof createApp>;
// The credits as the worker last read them.
let creditsOut = false;

beforeAll(() => {
  env = testDb();
  app = createApp(
    services(testConfig("http://localhost:1"), env.db, {
      intelligence: null,
      search: null,
    })
  );
});
afterAll(() => {
  env.drop();
});
beforeEach(() => {
  env.reset();
  creditsOut = false;
});

const SOURCE = "pendant-1";
const [HEARTBEAT_REASON] = heartbeatReasons;
const iso = (s: number) => new Date(at(s)).toISOString();
const send = (method: string, path: string, body?: object) =>
  app.request(path, {
    body: body ? JSON.stringify(body) : null,
    headers: {
      Authorization: `Bearer ${OWNER_TOKEN}`,
      "Content-Type": "application/json",
    },
    method,
  });

// One span per call, as the phone sends a continuous capture span.
const span = (
  firstPage: number,
  [start, end]: [number, number],
  speech: [number, number][],
  audible: [number, number][] = [[start, end]]
) => ({
  audible: audible.map(([a, b]) => [iso(a), iso(b)]),
  breaks: [],
  endAt: iso(end),
  firstPage,
  pauses: [],
  speech: speech.map(([a, b]) => [iso(a), iso(b)]),
  startAt: iso(start),
  unanalyzed: [],
});
const timeline = (heard: number, spans: ReturnType<typeof span>[]) =>
  send("PUT", `/sources/${SOURCE}/timeline`, {
    heardThrough: iso(heard),
    spans,
  });

const live = () =>
  env.db
    .select()
    .from(conversations)
    .orderBy(asc(conversations.captureStartedAt))
    .all()
    .filter((c) => c.retiredAt === null);
const ranges = () =>
  live().map((c) => [
    anchorOf(c.id),
    c.captureStartedAt.getTime(),
    c.captureEndedAt.getTime(),
  ]);
const logged = (id: string) =>
  env.db.select().from(changeLog).where(eq(changeLog.ref, id)).all().length;

test("a timeline makes conversations with anchor ids, logged, closed once heard-through passes", async () => {
  const response = await timeline(300, [
    span(
      0,
      [0, 700],
      [
        [0, 60],
        [400, 460],
      ],
      []
    ),
  ]);
  expect(response.status).toBe(200);
  expect(ranges()).toEqual([
    [at(0), at(0), at(60)],
    [at(400), at(400), at(460)],
  ]);
  const [first, second] = live();
  expect(first?.closedAt).toBeNull();
  expect(logged(anchorId(at(0)))).toBe(1);
  // Heard-through only moves forward; 5 minutes past an end closes it.
  await timeline(400, []);
  await timeline(100, []);
  const [closed, open] = live();
  expect(closed?.closedAt).not.toBeNull();
  expect(open?.closedAt).toBeNull();
  expect(open?.id).toBe(second?.id);
  expect(logged(anchorId(at(0)))).toBe(2);
});

test("history is data: a handed-over conversation keeps its range under the phone's facts", async () => {
  // As the cutover wrote it: a span over [0, 600) the phone never
  // analyzed, under a negative page, and an AI split at its start.
  const history: [string, string] = [iso(0), iso(600)];
  env.db.insert(sources).values({ id: SOURCE }).run();
  env.db
    .insert(timelineSpans)
    .values({
      endAt: new Date(at(600)),
      facts: {
        audible: [history],
        breaks: [],
        pauses: [],
        speech: [],
        unanalyzed: [history],
      },
      firstPage: -at(0),
      sourceId: SOURCE,
      startAt: new Date(at(0)),
    })
    .run();
  // The phone's facts over the same stretch: speech, then 7 silent minutes, then speech.
  await timeline(1000, [
    span(
      0,
      [0, 600],
      [
        [0, 60],
        [480, 540],
      ]
    ),
  ]);
  expect(ranges()).toEqual([[at(0), at(0), at(600)]]);
});

test("late audio extends a closed conversation and keeps its id; one far later never touches it", async () => {
  await timeline(1000, [span(0, [0, 100], [[0, 100]])]);
  const [before] = live();
  expect(before?.closedAt).not.toBeNull();
  await timeline(1300, [span(100, [100, 200], [[120, 200]])]);
  expect(ranges()).toEqual([[at(0), at(0), at(200)]]);
  const logs = logged(anchorId(at(0)));
  // Ten minutes later: a new conversation, the closed one unwritten.
  await timeline(2000, [span(300, [800, 900], [[800, 900]])]);
  expect(ranges()).toEqual([
    [at(0), at(0), at(200)],
    [at(800), at(800), at(900)],
  ]);
  expect(logged(anchorId(at(0)))).toBe(logs);
});

test("a span sent again replaces the old one: a clock change regroups", async () => {
  await timeline(100, [span(0, [0, 300], [[10, 60]])]);
  await timeline(100, [span(0, [5, 305], [[15, 65]])]);
  // Within the anchor tolerance? No: 5 s. The new start makes a new id; the old retires to it.
  const all = env.db.select().from(conversations).all();
  expect(
    all.map((c) => anchorOf(c.id)).sort((a, b) => (a ?? 0) - (b ?? 0))
  ).toEqual([at(10), at(15)]);
  const old = all.find((c) => anchorOf(c.id) === at(10));
  expect(old?.retiredAt).not.toBeNull();
  expect(old?.successorId).toBe(anchorId(at(15)));
});

test("a regroup logs only the turns whose conversation changed: a turn's conversation is never stale", async () => {
  // A job's turns at `start` (seconds), laid from there in capture time.
  const seed = (start: number, turns: number[]) => {
    const jobId = seedTranscript(
      env.db,
      turns.map((s) => ({
        end: s + 2,
        speakerId: "speaker_0",
        start: s,
        text: "Hello",
      }))
    );
    env.db
      .update(transcriptionJobs)
      .set({ sourceId: SOURCE })
      .where(eq(transcriptionJobs.id, jobId))
      .run();
    mapJob(env.db, jobId, [[at(start), at(start + 60)]]);
    env.db.$client.run("delete from change_log");
    return jobId;
  };
  const turnRefs = () =>
    env.db
      .select()
      .from(changeLog)
      .where(eq(changeLog.kind, "turn"))
      .all()
      .map((row) => row.ref)
      .sort();
  const first = seed(0, [0, 30]);
  await timeline(100, [span(0, [0, 300], [[0, 60]])]);
  expect(turnRefs()).toEqual([`${first}:0`, `${first}:1`]);
  // The open conversation grows over a later job: only its new turn is logged.
  const later = seed(90, [0]);
  await timeline(200, [
    span(
      0,
      [0, 300],
      [
        [0, 60],
        [90, 150],
      ]
    ),
  ]);
  expect(ranges()).toEqual([[at(0), at(0), at(150)]]);
  expect(turnRefs()).toEqual([`${later}:0`]);
  // A split logs the turns it moves to the new conversation, not the one that stays.
  env.db.$client.run("delete from change_log");
  storeEdit(env.db, {
    at: new Date(at(20)),
    editedAt: new Date(at(200)),
    id: randomUUID(),
    kind: "split",
  });
  expect(turnRefs()).toEqual([`${first}:1`, `${later}:0`].sort());
  const page = feed(env.db, 0);
  expect(
    Object.fromEntries(
      page.turns.map((t) => [`${t.jobId}:${t.turnIndex}`, t.conversationId])
    )
  ).toEqual({
    [`${first}:1`]: anchorId(at(20)),
    [`${later}:0`]: anchorId(at(20)),
  });
});

test("a stored merge and a stored split regroup and retire", async () => {
  await timeline(100, [
    span(
      0,
      [0, 800],
      [
        [0, 60],
        [400, 460],
      ]
    ),
  ]);
  expect(live().length).toBe(2);
  storeEdit(env.db, {
    editedAt: new Date(),
    from: new Date(at(30)),
    id: randomUUID(),
    kind: "merge",
    to: new Date(at(430)),
  });
  expect(ranges()).toEqual([[at(0), at(0), at(460)]]);
  const [merged] = env.db
    .select()
    .from(conversations)
    .where(eq(conversations.id, anchorId(at(400))))
    .all();
  expect(merged?.successorId).toBe(anchorId(at(0)));
});

// A first pass of the states (conversation-state.ts) looks at every conversation.
const refreshWaiting = (db: typeof env.db, inputs: Inputs, now?: Date) =>
  conversationStates(db, inputs).refresh(now);

const job = (start: number, end: number, state: "queued" | "completed") =>
  env.db
    .insert(transcriptionJobs)
    .values({
      audioSha256: randomUUID(),
      billableSeconds: 60,
      captureEnd: new Date(at(end)),
      captureStart: new Date(at(start)),
      preparedDurationSeconds: 60,
      settings: { keyterms: [], languageCode: null, numSpeakers: null },
      settingsHash: randomUUID(),
      sourceId: SOURCE,
      state,
    })
    .run();

test("kind: silent once every job over it is transcribed with no words", async () => {
  job(0, 60, "completed");
  await timeline(100, [span(0, [0, 300], [[0, 60]])]);
  expect(live().map((c) => c.kind)).toEqual(["silent"]);
});

test("kind: a retired phone-dictation row already in quiet_ranges never makes a conversation dictation", async () => {
  env.db
    .insert(quietRanges)
    .values({
      endedAt: new Date(at(400)),
      id: randomUUID(),
      source: "dictation",
      startedAt: new Date(at(-10)),
    })
    .run();
  await timeline(100, [span(0, [0, 300], [[0, 60]])]);
  expect(live().map((c) => c.kind)).toEqual(["conversation"]);
});

test("waiting reasons follow what blocks the conversation", async () => {
  job(0, 60, "queued");
  await timeline(100, [span(0, [0, 300], [[0, 60]])]);
  const reason = () => live()[0]?.waitingReason;
  creditsOut = true;
  const deps = {
    creditsOut: () => creditsOut,
    macAble: () => true,
  };
  refreshWaiting(env.db, deps);
  expect(reason()).toBe("creditsOut");
  expect(live()[0]?.state).toBe("uploaded");
  setSwitches(env.db, { transcription: false });
  refreshWaiting(env.db, deps);
  expect(reason()).toBe("transcriptionOff");
  setSwitches(env.db, { transcription: true });
  creditsOut = false;
  refreshWaiting(env.db, deps);
  expect(reason()).toBeNull();
  expect(live()[0]?.waitingSince).toBeNull();
});

test("forward-only: a change regroups up to the first closed conversation after it, never past", async () => {
  // Three conversations, closed.
  await timeline(2000, [
    span(
      0,
      [0, 1500],
      [
        [0, 60],
        [400, 460],
        [800, 860],
      ]
    ),
  ]);
  expect(live().map((c) => c.closedAt !== null)).toEqual([true, true, true]);
  // The last one's facts change under it, as a new policy would read them, without a regroup.
  env.db.$client.run(
    `update timeline_spans set facts = json_set(facts, '$.speech', json_insert(facts -> '$.speech', '$[#]', json('["${iso(870)}", "${iso(880)}"]')))`
  );
  const lastLogs = logged(anchorId(at(800)));
  // A split in the first: it and the one after regroup, the last stays as it was grouped.
  storeEdit(env.db, {
    at: new Date(at(30)),
    editedAt: new Date(at(2000)),
    id: randomUUID(),
    kind: "split",
  });
  expect(ranges()).toEqual([
    [at(0), at(0), at(30)],
    [at(30), at(30), at(60)],
    [at(400), at(400), at(460)],
    [at(800), at(800), at(860)],
  ]);
  expect(logged(anchorId(at(800)))).toBe(lastLogs);
});

test("a change is kept dirty on its source until a regroup covers it; the tick runs what failed", () => {
  env.db.insert(sources).values({ id: SOURCE }).run();
  env.db
    .insert(timelineSpans)
    .values({
      endAt: new Date(at(300)),
      facts: {
        audible: [[iso(0), iso(300)]],
        breaks: [],
        pauses: [],
        speech: [[iso(0), iso(60)]],
        unanalyzed: [],
      },
      firstPage: 0,
      sourceId: SOURCE,
      startAt: new Date(at(0)),
    })
    .run();
  // Marked with the spans, then the regroup after it never ran (a crash, a deadlock).
  markDirty(env.db, [SOURCE], [at(0), at(300)]);
  expect(ranges()).toEqual([]);
  expect(regroupDirty(env.db)).toBe(1);
  expect(ranges()).toEqual([[at(0), at(0), at(60)]]);
  const [source] = env.db.select().from(sources).all();
  expect([source?.dirtyFrom, source?.dirtyTo]).toEqual([null, null]);
  expect(regroupDirty(env.db)).toBe(0);
});

test("a title edit while grouping runs: every writer logs last, so neither waits on the other", async () => {
  await timeline(100, [span(0, [0, 300], [[0, 60]])]);
  const [conversation] = live();
  const id = conversation?.id ?? "";
  await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      Promise.resolve().then(() => {
        if (i % 2) {
          return setOwnerTitle(env.db, id, `Title ${i}`);
        }
        markDirty(env.db, [SOURCE], [at(0), at(300)]);
        return groupSource(env.db, SOURCE);
      })
    )
  );
  expect(live()[0]?.ownerTitle).toStartWith("Title");
});

test("a conversation names the edits that made its edges", async () => {
  await timeline(100, [
    span(
      0,
      [0, 800],
      [
        [0, 60],
        [400, 460],
      ]
    ),
  ]);
  const split = randomUUID();
  storeEdit(env.db, {
    at: new Date(at(30)),
    editedAt: new Date(at(100)),
    id: split,
    kind: "split",
  });
  const merge = randomUUID();
  storeEdit(env.db, {
    editedAt: new Date(at(101)),
    from: new Date(at(40)),
    id: merge,
    kind: "merge",
    to: new Date(at(430)),
  });
  const { conversations: rows } = feed(env.db, 0);
  const edges = (start: number) => {
    const row = rows.find((c) => c.id === anchorId(at(start)));
    return [row?.startEdit, row?.endEdit];
  };
  expect(edges(0)).toEqual([null, split]);
  expect(edges(30)).toEqual([split, null]);
});

test("phoneQuiet only while the conversation's own audio is behind", async () => {
  const deps = {
    creditsOut: () => false,
    macAble: () => true,
  };
  const heartbeatId = randomUUID();
  const observedAt = new Date();
  const observedIso = observedAt.toISOString();
  env.db
    .insert(heartbeats)
    .values({
      body: {
        build: {
          appBuild: "1",
          appVersion: "1.0",
          device: "iPhone17,1",
          os: "iOS 27",
        },
        connection: { since: observedIso, state: "ready" },
        id: heartbeatId,
        incidents: [],
        observedAt: observedIso,
        pendant: {},
        phone: { lowPowerMode: false },
        reason: HEARTBEAT_REASON,
        recording: { state: "recording" },
        sync: "caught_up",
        wakes: { bytes24h: 0, duplicates24h: 0, last24h: 0, pagesSaved24h: 0 },
      },
      id: heartbeatId,
      observedAt,
      reason: HEARTBEAT_REASON,
    })
    .run();
  const reason = () => live()[0]?.waitingReason;
  // Heard through 1:00 of a conversation that goes on to 3:20, and nothing since.
  await timeline(60, [span(0, [0, 300], [[0, 200]])]);
  refreshWaiting(env.db, deps, new Date(at(60) + 20 * 60_000));
  expect(reason()).toBe("phoneQuiet");
  // Every word of it heard: it waits for nothing of the phone's.
  await timeline(250, []);
  refreshWaiting(env.db, deps, new Date(at(250) + 20 * 60_000));
  expect(reason()).toBeNull();
});

test("a regroup that throws is recorded, and its range stays dirty for the tick", () => {
  const { db } = env;
  const from = at(0);
  db.insert(sources).values({ id: "broken" }).run();
  markDirty(db, ["broken"], [from, from + 60_000]);
  // Facts no grouping can read.
  db.$client.run(
    "insert into timeline_spans (end_at, facts, first_page, source_id, start_at, updated_at) values (?, ?, ?, ?, ?, ?)",
    [from + 60_000, JSON.stringify({ speech: 5 }), 0, "broken", from, from]
  );
  regroupAfterCommit(db, ["broken"]);
  const failed = db
    .select()
    .from(events)
    .where(eq(events.name, "grouping.failed"))
    .all();
  expect(failed.map((e) => e.fields)).toEqual([{ source: "broken" }]);
  const source = db
    .select()
    .from(sources)
    .where(eq(sources.id, "broken"))
    .get();
  expect(source?.dirtyFrom?.getTime()).toBe(from);
});

// Regression case voice-server-silent-in-a-timeline (23 Dec 2026): a dictation's preview waited seconds beside a timeline upload, and nothing said whether the save held the server.
test("voice-server-silent-in-a-timeline: a save that held the server says for how long, without what it holds", async () => {
  const held = () =>
    env.db.select().from(events).where(eq(events.name, "timeline.held")).all();
  const before = held().length;
  let now = 0;
  const clocked = spyOn(performance, "now").mockImplementation(() => {
    now += 400;
    return now;
  });
  try {
    expect((await timeline(300, [])).status).toBe(200);
  } finally {
    clocked.mockRestore();
  }
  const [event] = held().slice(before);
  expect(Object.keys(event?.fields ?? {}).toSorted()).toEqual([
    "groupMs",
    "saveMs",
    "spans",
  ]);
  expect(event?.fields).toMatchObject({ spans: 0 });
  const { groupMs } = z.object({ groupMs: z.number() }).parse(event?.fields);
  expect(groupMs).toBeGreaterThanOrEqual(400);
});
