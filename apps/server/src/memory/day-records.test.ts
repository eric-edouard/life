import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { appendJsonl } from "../core/jsonl";
import { stamp } from "../models/llm";
import { Correction } from "../records/correction";
import { Episode } from "../records/episode";
import type { ModelAnalysisResult } from "../records/model-analysis-result";
import { DAY_RECORD_READ, DayRecord } from "../records/model-analysis-result";
import { buildIndex } from "../test-data/build-index";
import { madeBy } from "../test-data/record-fixtures";
import { askedDaysOf, dayRecordInputOf, dayRecords } from "./day-records";
import { PERSON_PICTURES_INDEX } from "./identity/party";
import * as matters from "./matters/matters";
import * as summaries from "./people/conversation-summaries";
import { readPeopleWithStamp, readPeople } from "./people/read-people";
import { readReplies } from "./people/read-replies";
import * as storeReplyFile from "./people/store-reply";
import { makeReplies, storeReply } from "./people/store-reply";
import type { DayParts } from "./reads/read-day";
import { dayRecordsOf, readDayRecord } from "./reads/read-day";
import type { Step } from "./runs/run";
import { readsOf } from "./runs/run";
import { CORRECTIONS, EPISODES, INDEX } from "./store/memory-paths";

// Made-up days: a dinner with a made-up person, one episode, one fact.

const DAY = "2026-10-14";

let dir = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "day-records-"));
});
afterAll(async () => {
  await rm(dir, { force: true, recursive: true });
});

const recordLine = (
  day: string,
  at: string,
  summary: string,
  prompt = "memory-day-record.v2"
) =>
  ({
    at,
    day,
    inputs: "0".repeat(16),
    madeBy: { engine: "codex", model: "test", prompt, run: "r1" },
    messages: ["ep_000000000001"],
    promptDigest: "0".repeat(16),
    read: DAY_RECORD_READ,
    reply: {
      headline: "A day",
      links: [],
      people: [],
      places: [],
      projects: [],
      summary,
    },
    schemaVersion: 1,
    starts: [0],
  }) as ModelAnalysisResult;

test("dayRecordsOf keeps the newest line of each day, from any version of its prompt (case bump-keeps-stored-replies)", () => {
  const kept = dayRecordsOf([
    recordLine(DAY, "2026-10-15T01:00:00.000Z", "First."),
    recordLine(DAY, "2026-10-15T02:00:00.000Z", "Newest."),
    recordLine("2026-10-15", "2026-10-16T01:00:00.000Z", "Another day."),
    recordLine(
      "2026-10-13",
      "2026-10-14T01:00:00.000Z",
      "An old version's.",
      "memory-day-record.v0"
    ),
    recordLine(
      "2026-10-12",
      "2026-10-13T01:00:00.000Z",
      "Another prompt's.",
      "memory-other.v1"
    ),
  ]);
  expect([...kept.keys()]).toEqual([DAY, "2026-10-15", "2026-10-13"]);
  expect(kept.get(DAY)?.reply.summary).toBe("Newest.");
});

test("a day record can be filed in the adjacent UTC month", () => {
  const day = "2026-07-01";
  const where = join(dir, "travel-month");
  storeReply(
    recordLine(day, "2026-07-01T12:00:00.000Z", "First."),
    "2026-06-30T17:00:00.000Z",
    where
  );
  storeReply(
    recordLine(day, "2026-07-01T13:00:00.000Z", "Newest."),
    "2026-06-30T17:00:00.000Z",
    where
  );
  expect(readDayRecord(day, where)?.reply.summary).toBe("Newest.");
});

/** A day's parts with one episode and one fact, resolving a person's display name to `name`. */
const partsOf = (name: string, episode: Partial<Episode> = {}): DayParts => {
  const id = episode.id ?? "ep_000000000001";
  return {
    actions: [],
    born: [],
    done: [],
    due: [],
    episodes: [
      {
        episode: {
          copies: [],
          day: DAY,
          end: null,
          id,
          importance: 2,
          madeBy: { engine: "codex", model: "test", prompt: "p", run: "r1" },
          people: [{ ref: `unknown:${name}`, role: "with" }],
          place: null,
          schemaVersion: 1,
          start: null,
          title: "Dinner visit",
          units: ["imessage:2026-10-14:chat-1"],
          what: "Planned to meet at 8.",
          within: null,
          ...episode,
        },
        facts: [],
        talkedAbout: [name],
      },
    ],
    facts: [`- obs_000000000001 ${DAY} todo: Dinner with ${name} "come at 8"`],
    open: [],
    payments: [],
    refs: {
      episodes: [id],
      facts: ["obs_000000000001"],
      payments: [],
      summaries: [],
    },
    summaries: [],
    units: [],
    whereUnknown: false,
  };
};

test("a day record's digest ignores person display-name renames, and detects revised episodes under the same id", () => {
  const truth = { projects: [] };
  const before = dayRecordInputOf(DAY, partsOf("Alma"), [], truth);
  const renamed = dayRecordInputOf(DAY, partsOf("Hugo"), [], truth);
  expect(renamed.digest).toBe(before.digest);
  expect(renamed.input.day_lines).not.toBe(before.input.day_lines);
  const other = dayRecordInputOf(
    DAY,
    partsOf("Alma", { id: "ep_000000000002" }),
    [],
    truth
  );
  expect(other.digest).not.toBe(before.digest);
  const revisedSummary = dayRecordInputOf(
    DAY,
    partsOf("Alma", { what: "Visit was canceled." }),
    [],
    truth
  );
  expect(revisedSummary.digest).not.toBe(before.digest);
  const revisedLaterDay = dayRecordInputOf(
    DAY,
    partsOf("Alma", {
      day: "2026-10-15",
      title: "Dinner visit (canceled)",
      units: ["imessage:2026-10-14:chat-1", "imessage:2026-10-15:chat-1"],
    }),
    [],
    truth
  );
  expect(revisedLaterDay.digest).not.toBe(before.digest);
  expect(before.input).not.toHaveProperty("earlier");
});

test("a matter whose ending on the day is judged later changes the digest, so the day is asked again", () => {
  const truth = { projects: [] };
  const matter = (ending?: {
    at: string;
    by: "todo_item";
  }): Parameters<typeof dayRecordInputOf>[2][number] => ({
    areas: [],
    hasOwnOpenStep: !ending,
    id: "mat_000000000001",
    important: false,
    lifecycle: ending ? "closed" : "open",
    name: "Book the dinner",
    openSteps: [],
    owedTo: [],
    projects: [],
    status: "moving",
    steps: [
      {
        at: `${DAY}T09:00:00.000Z`,
        day: "2026-10-10",
        ending,
        kind: "todo_item",
        quote: "book the dinner",
        ref: "todo_1",
        text: "Book the dinner",
      },
    ],
    waitingOn: [],
    with: [],
  });
  const before = dayRecordInputOf(DAY, partsOf("Alma"), [matter()], truth);
  const ended = dayRecordInputOf(
    DAY,
    partsOf("Alma"),
    [matter({ at: `${DAY}T12:00:00.000Z`, by: "todo_item" })],
    truth
  );
  expect(ended.digest).not.toBe(before.digest);
});

const stubStep = (over: Partial<Step> = {}): Step => ({
  ask: () => Promise.resolve({}),
  attempt: async (work) => {
    try {
      return await work();
    } catch {
      return undefined;
    }
  },
  dir: join(dir, "run"),
  end: <C extends Record<string, unknown>>(counts: C) => ({
    calls: 0,
    failed: 0,
    model: "test",
    ms: 0,
    run: "r1",
    ...counts,
  }),
  error: () => undefined,
  keeps: () => false,
  llm: { engine: "codex", model: "test" },
  madeBy: (prompt: string) =>
    stamp({ engine: "codex", model: "test" }, prompt, "r1"),
  now: new Date("2026-10-15T00:00:00.000Z"),
  run: "r1",
  stats: { calls: 0, failed: 0 },
  today: "2026-10-15",
  ...over,
});

test("a reply without its summary is refused and nothing is stored", async () => {
  const where = join(dir, "trial");
  const step = stubStep({
    ask: () => Promise.resolve({ headline: "Only a headline" }),
  });
  const made = await makeReplies(
    [
      {
        at: "2026-10-15T00:00:00.000Z",
        call: {
          checked: (r) => DayRecord.parse(r),
          day: DAY,
          firstAt: `${DAY}T00:00:00.000Z`,
          input: {},
          inputs: "0".repeat(16),
          keys: ["ep_000000000001"],
          readAt: new Date(),
          reads: readsOf([]),
          starts: [0],
        },
        read: DAY_RECORD_READ,
      },
    ],
    step,
    where
  );
  expect(made.stored).toBe(0);
  expect(readReplies(where).flat()).toEqual([]);
});

test("a night with no closed day asks nothing and does not throw", async () => {
  const step = stubStep();
  const { calls, stored } = await dayRecords(
    [],
    undefined,
    step,
    join(dir, "none")
  );
  expect([calls, stored]).toEqual([0, 0]);
});

test("of more than a week of closed days, only the newest seven are asked, oldest first", () => {
  const days = Array.from(
    { length: 10 },
    (_, i) => `2026-10-${String(10 - i).padStart(2, "0")}`
  );
  expect(askedDaysOf(days)).toEqual([
    "2026-10-04",
    "2026-10-05",
    "2026-10-06",
    "2026-10-07",
    "2026-10-08",
    "2026-10-09",
    "2026-10-10",
  ]);
});

test("day-records-read-once: a night's days share one read of the matter book and of the summaries", async () => {
  const [first, last] = ["2031-03-02", "2031-03-04"];
  const days = [first, "2031-03-03", last];
  const episode = {
    copies: [],
    day: first,
    end: last,
    id: "ep_0000000000d1",
    importance: 2,
    madeBy,
    people: [],
    place: null,
    schemaVersion: 1,
    start: first,
    title: "Sailing week",
    units: ["unit_0000000000d1"],
    what: "Sailed along the coast.",
    within: null,
  } satisfies Episode;
  const path = join(EPISODES, `${first}.jsonl`);
  const book = spyOn(matters, "readMatterBookAndRecords");
  const held = spyOn(summaries, "currentSummaries");
  const replies = spyOn(storeReplyFile, "makeReplies").mockResolvedValue({
    failed: [],
    stored: 1,
  });
  try {
    mkdirSync(dirname(INDEX), { recursive: true });
    appendJsonl(path, Episode, [episode]);
    buildIndex([], INDEX, {
      corrections: [],
      live: new Set(),
      retired: new Map(),
      standing: new Map(),
    });
    await dayRecords(days, undefined, stubStep(), join(dir, "shared"));
    expect(replies).toHaveBeenCalledTimes(3);
    expect(book).not.toHaveBeenCalled();
    expect(held).toHaveBeenCalledTimes(1);
    // deletion-hides-derived: the call says when its words were read, so `makeReplies` refuses one he deleted since.
    expect(replies.mock.calls[0]?.[0][0]?.call.readAt).toBeInstanceOf(Date);
  } finally {
    book.mockRestore();
    held.mockRestore();
    replies.mockRestore();
    rmSync(CORRECTIONS, { force: true });
    rmSync(path, { force: true });
    rmSync(INDEX, { force: true });
  }
});

test("day-records-given-records: the night's records serve while nothing they read changed; a correction since reads again", async () => {
  const day = "2031-04-02";
  const episode = {
    copies: [],
    day,
    end: day,
    id: "ep_0000000000e1",
    importance: 2,
    madeBy,
    people: [],
    place: null,
    schemaVersion: 1,
    start: day,
    title: "Garden day",
    units: ["unit_0000000000e1"],
    what: "Planted the beds.",
    within: null,
  } satisfies Episode;
  const path = join(EPISODES, `${day}.jsonl`);
  const replies = spyOn(storeReplyFile, "makeReplies").mockResolvedValue({
    failed: [],
    stored: 1,
  });
  const step = stubStep();
  try {
    mkdirSync(dirname(INDEX), { recursive: true });
    appendJsonl(path, Episode, [episode]);
    buildIndex([], INDEX, {
      corrections: [],
      live: new Set(),
      retired: new Map(),
      standing: new Map(),
    });
    const people = await readPeopleWithStamp();
    const given = { people, records: await matters.readMatterRecords(people) };
    const read = spyOn(matters, "readMatterRecords");
    try {
      await dayRecords([day], given, step, join(dir, "given"));
      expect(read).not.toHaveBeenCalled();
      appendJsonl(CORRECTIONS, Correction, [
        {
          at: new Date().toISOString(),
          kind: "outdated",
          note: "it's done",
          observations: ["obs_0000000000e1"],
          schemaVersion: 1,
        },
      ]);
      await dayRecords([day], given, step, join(dir, "given-again"));
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      read.mockRestore();
    }
  } finally {
    replies.mockRestore();
    rmSync(path, { force: true });
    rmSync(INDEX, { force: true });
  }
});

// Regression case matter-records-current-covers-people (#2767): the records' stamp left out part of what their `people`
// was read from (the pictures' index, the lid map), so the night's day records kept a stale read of who people are.
test("matter-records-current-covers-people: a change to the pictures' index reads the records again", async () => {
  rmSync(PERSON_PICTURES_INDEX, { force: true });
  const unstamped = await matters.readMatterRecords(await readPeople());
  expect(matters.isMatterRecordsCurrent(unstamped)).toBe(false);
  const records = await matters.readMatterRecords(await readPeopleWithStamp());
  expect(matters.isMatterRecordsCurrent(records)).toBe(true);
  mkdirSync(dirname(PERSON_PICTURES_INDEX), { recursive: true });
  writeFileSync(PERSON_PICTURES_INDEX, "{}");
  try {
    expect(matters.isMatterRecordsCurrent(records)).toBe(false);
  } finally {
    rmSync(PERSON_PICTURES_INDEX, { force: true });
  }
});

test("readMatterRecords with stale people does not poison the cache for fresh people", async () => {
  rmSync(PERSON_PICTURES_INDEX, { force: true });
  const stalePeople = await readPeople();
  mkdirSync(dirname(PERSON_PICTURES_INDEX), { recursive: true });
  writeFileSync(PERSON_PICTURES_INDEX, "{}");
  try {
    const staleRecords = await matters.readMatterRecords(stalePeople);
    const freshPeople = await readPeopleWithStamp();
    const freshRecords = await matters.readMatterRecords(freshPeople);
    expect(matters.isMatterRecordsCurrent(freshRecords)).toBe(true);
    expect(freshRecords.refOf).toBe(freshPeople.refOf);
    expect(staleRecords.refOf).toBe(stalePeople.refOf);
  } finally {
    rmSync(PERSON_PICTURES_INDEX, { force: true });
  }
});
