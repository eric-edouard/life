import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { isObject } from "../../core/json";
import { appendJsonl } from "../../core/jsonl";
import * as logs from "../../core/log";
import { setSettings, settings } from "../../core/settings";
import { stamp } from "../../models/llm";
import { Correction } from "../../records/correction";
import type { MatterSeed } from "../../test-data/test-matters";
import {
  matterNowFixture,
  seedMatterEvents,
} from "../../test-data/test-matters";
import { NO_DELETIONS } from "../corrections/deletions";
import type { MatterBatchItem } from "../matters/matter-candidates";
import { readOpenMatters } from "../matters/matter-index-reads";
import { MARKED_WHERE, SCHEMA } from "../matters/matter-index-schema";
import { relevantMattersOf } from "../matters/matter-subject";
import * as runs from "../runs/run";
import { CORRECTIONS } from "../store/memory-paths";
import type { Built } from "../units/units";
import {
  chunksOf,
  MAX_CHUNKS_PER_TICK,
  runMatterArrival,
  screenChunk,
  screenChunks,
} from "./matter-arrival";
import type { ObserverReaders } from "./matter-observer-readers";
import type { ObserverReadResult, ReadRequest } from "./matter-reread";
import { unavailable } from "./matter-reread";

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "life-matter-arrival-"));
  dirs.push(d);
  return d;
};

afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

/** When the evidence was read. */
const GATHERED = new Date("2026-12-02T10:15:00.000Z");
const anytime = () => Promise.resolve(true);
const PEOPLE_NAMES: Record<string, string> = {
  "person:p-one": "P One",
  "person:p-two": "P Two",
};
const people = {
  nameOf: (ref: string) => PEOPLE_NAMES[ref] ?? ref,
  refOf: (ref: string) => ref,
  resolve: (s: string) => s,
};

const sampleBuilt = (): Built => ({
  messages: [
    {
      at: "2026-12-02T10:00:00.000Z",
      fromMe: false,
      id: "m1",
      sender: "person:p-one",
      text: "Can you meet Thursday at 3pm?",
    },
  ],
  text: "Can you meet Thursday at 3pm?",
  unit: {
    date: "2026-12-02",
    end: "2026-12-02T10:00:00.000Z",
    hash: "0000000000000000",
    id: "unit_111111111111",
    key: "chat-1",
    people: ["person:p-one"],
    refs: [],
    schemaVersion: 1,
    source: "whatsapp",
    start: "2026-12-02T10:00:00.000Z",
    stats: { chars: 30, fromMe: 0, items: 1 },
    title: "Chat with P One",
  },
});

describe("runMatterArrival (appointment shell)", () => {
  test("read-once: a message read before an instruction changed is never read again, nor its appointments", async () => {
    const dir = tempDir();
    const seenPath = join(dir, "matter-seen.json");
    const read: number[] = [];
    const run = () =>
      runMatterArrival(
        {
          at: GATHERED,
          built: [sampleBuilt()],
          fileEvents: [],
          fileLines: new Map(),
        },
        people,
        {
          mayStart: anytime,
          appointments: (ready) => {
            read.push(ready.length);
            return Promise.resolve({ failed: [], stored: ready.length });
          },
          file: join(dir, "matter-log.jsonl"),
          now: new Date("2026-12-02T10:20:00.000Z"),
          observerAsk: () => Promise.resolve({ actions: [] }),
          online: () => Promise.resolve(true),
          seenPath,
        }
      );
    expect((await run()).appointmentReads).toBe(1);
    const seen = z
      .record(z.string(), z.string())
      .parse(JSON.parse(readFileSync(seenPath, "utf8")));
    writeFileSync(
      seenPath,
      JSON.stringify(
        Object.fromEntries(
          Object.entries(seen).map(([k, v]) => [
            k,
            `${v.split(" ")[0]} ffffffffffffffff`,
          ])
        )
      )
    );
    const again = await run();
    expect(again.items).toBe(0);
    expect(again.appointmentReads).toBe(0);
    expect(read).toStrictEqual([1]);
  });

  // Regression case appointment-sent-after-delete: the pass stamped its own start, not the gather's, so words he deleted
  // between the two were still sent.
  test("appointment-sent-after-delete: words he deletes after the gather are not sent, and stay due", async () => {
    const dir = tempDir();
    const seenPath = join(dir, "matter-seen.json");
    const before = settings().appointmentsCalendar;
    let asked = 0;
    const step: runs.Step = {
      ask: () => {
        asked += 1;
        return Promise.resolve({ agreed: false });
      },
      attempt: (work) => work().catch(() => undefined),
      dir,
      end: (counts) => ({
        calls: 0,
        failed: 0,
        model: "codex/test",
        ms: 0,
        run: "r1",
        ...counts,
      }),
      error: () => undefined,
      keeps: () => false,
      llm: { engine: "codex", model: "test" },
      madeBy: (prompt) =>
        stamp({ engine: "codex", model: "test" }, prompt, "r1"),
      now: GATHERED,
      run: "r1",
      stats: { calls: 0, failed: 0 },
      today: "2026-12-02",
    };
    const begin = spyOn(runs, "begin").mockResolvedValue(step);
    const run = (at: Date) =>
      runMatterArrival(
        { at, built: [sampleBuilt()], fileEvents: [], fileLines: new Map() },
        people,
        {
          file: join(dir, "matter-log.jsonl"),
          mayStart: anytime,
          now: new Date("2026-12-02T10:20:00.000Z"),
          observerAsk: () => Promise.resolve({ actions: [] }),
          online: anytime,
          seenPath,
          where: join(dir, "replies"),
        }
      );
    setSettings({
      appointmentsCalendar: { account: "a@example.com", calendar: "Life" },
    });
    try {
      appendJsonl(CORRECTIONS, Correction, [
        {
          at: "2026-12-02T10:16:00.000Z",
          cuts: [],
          kind: "deleted",
          oldHashes: [],
          refs: ["unit_111111111111"],
          said: "0123456789abcdef",
          schemaVersion: 1,
          shown: [],
          withSources: false,
        },
      ]);
      expect((await run(GATHERED)).appointmentReads).toBe(0);
      expect(asked).toBe(0);
      // Read again after the deletion, what is left is asked.
      await run(new Date("2026-12-02T10:17:00.000Z"));
      expect(asked).toBe(1);
    } finally {
      rmSync(CORRECTIONS, { force: true });
      setSettings({ appointmentsCalendar: before ?? null });
      begin.mockRestore();
    }
  });

  test("case appointment-failed-not-stamped: a failed appointment read is read again on the next pass", async () => {
    const dir = tempDir();
    const read: number[] = [];
    const run = () =>
      runMatterArrival(
        {
          at: GATHERED,
          built: [sampleBuilt()],
          fileEvents: [],
          fileLines: new Map(),
        },
        people,
        {
          mayStart: anytime,
          appointments: (ready) => {
            read.push(ready.length);
            return Promise.resolve(
              read.length === 1
                ? { failed: ready, stored: 0 }
                : { failed: [], stored: ready.length }
            );
          },
          file: join(dir, "matter-log.jsonl"),
          now: new Date("2026-12-02T10:20:00.000Z"),
          observerAsk: () => Promise.resolve({ actions: [] }),
          online: () => Promise.resolve(true),
          seenPath: join(dir, "matter-seen.json"),
        }
      );
    expect((await run()).appointmentReads).toBe(0);
    expect((await run()).appointmentReads).toBe(1);
    expect((await run()).appointmentReads).toBe(0);
    expect(read).toStrictEqual([1, 1]);
  });

  // night-never-screened-held: the night reads what the day's gate held.
  test("group follow-ups retain the named addressee and partial answer as context only", async () => {
    const dir = tempDir();
    const group = sampleBuilt();
    group.unit.key = "120363000000000001@g.us";
    const line = (minute: number, sender: string, text: string) => ({
      at: new Date(GATHERED.getTime() + minute * 60_000).toISOString(),
      fromMe: false,
      id: `part${minute}`,
      sender,
      text,
    });
    group.messages = [
      line(0, "person:p-one", "P Two, when does the workshop start?"),
      line(1, "person:p-two", "The doors open at nine."),
    ];
    const batches: Record<string, unknown>[][] = [];
    const run = () =>
      runMatterArrival(
        { at: GATHERED, built: [group], fileEvents: [], fileLines: new Map() },
        people,
        {
          mayStart: anytime,
          appointments: false,
          file: join(dir, "matter-log.jsonl"),
          night: true,
          now: new Date("2026-12-03T05:00:00.000Z"),
          online: anytime,
          seenPath: join(dir, "matter-seen.json"),
          observerAsk: (payload) => {
            if (isObject(payload) && Array.isArray(payload.items)) {
              batches.push(payload.items.filter(isObject));
            }
            return Promise.resolve({ actions: [] });
          },
        }
      );
    expect((await run()).items).toBe(2);
    group.messages.push(
      {
        ...line(2, "person:p-one", "I meant the afternoon session."),
        at: "2026-12-02T10:16:00.000Z",
      },
      line(3, "person:p-one", "On Saturday.")
    );
    expect((await run()).items).toBe(2);
    const batch = batches[1] ?? [];
    expect(batch.map((i) => i.ref)).toEqual([
      "msg:whatsapp|part2",
      "msg:whatsapp|part3",
    ]);
    expect(batch[0]?.earlierInGroup).toEqual([
      expect.stringContaining("P One: P Two, when does the workshop start?"),
      expect.stringContaining("P Two: The doors open at nine."),
    ]);
    expect(batch[1]?.earlierInGroup).toBeUndefined();
    expect(
      chunksOf(
        [{ ...askItem, earlierInGroup: ["before"] }, askItem],
        askItem.text.length * 2
      )
    ).toHaveLength(2);
    expect((await run()).items).toBe(0);
    expect(batches).toHaveLength(2);
    group.messages.push(
      ...Array.from({ length: 7 }, (_, i) =>
        line(i + 4, "person:p-one", "x".repeat(500))
      )
    );
    expect((await run()).items).toBe(7);
    group.messages.push(line(11, "person:p-one", "Can you take over instead?"));
    expect((await run()).items).toBe(1);
    const prior = batches[3]?.[0]?.earlierInGroup;
    expect(prior).toHaveLength(6);
    expect(prior).toEqual(
      Array.from({ length: 6 }, (): unknown =>
        expect.stringContaining(`${"x".repeat(320)}…`)
      )
    );
    group.unit.key = "direct";
    group.messages.push(line(12, "person:p-one", "Thanks."));
    expect((await run()).items).toBe(1);
    expect(batches[4]?.[0]?.earlierInGroup).toBeUndefined();
  });

  test("night-never-screened-held: a group message he never wrote in, held all day, is collected by the night's pass", async () => {
    const dir = tempDir();
    const seenPath = join(dir, "matter-seen.json");
    const group = sampleBuilt();
    group.unit = {
      ...group.unit,
      key: "120363000000000001@g.us",
      people: ["person:p-one", "person:p-two"],
      title: "Climbing",
    };
    group.messages = [
      ...group.messages,
      {
        at: "2026-12-02T10:01:00.000Z",
        fromMe: false,
        id: "m2",
        sender: "person:p-two",
        text: "Who brings the rope on Sunday?",
      },
    ];
    const run = (night: boolean) =>
      runMatterArrival(
        { at: GATHERED, built: [group], fileEvents: [], fileLines: new Map() },
        people,
        {
          mayStart: anytime,
          appointments: false,
          file: join(dir, "matter-log.jsonl"),
          night,
          now: new Date("2026-12-03T05:00:00.000Z"),
          observerAsk: () => Promise.resolve({ actions: [] }),
          online: () => Promise.resolve(true),
          seenPath,
        }
      );
    expect((await run(false)).items).toBe(0);
    expect((await run(true)).items).toBe(2);
  });

  test("matter-arrival-rerun-appends-nothing & matter-observer-rerun-appends-nothing: runMatterArrival screens ready items through Stage 1 & Stage 2, writes events directly to matter-log, and a rerun screens nothing", async () => {
    const dir = tempDir();
    const file = join(dir, "matter-log.jsonl");
    const seenPath = join(dir, "matter-seen.json");
    const res = await runMatterArrival(
      {
        at: GATHERED,
        built: [sampleBuilt()],
        fileEvents: [],
        fileLines: new Map(),
      },
      people,
      {
        mayStart: anytime,
        appointments: false,
        file,
        now: new Date("2026-12-02T10:20:00.000Z"),
        observerAsk: () =>
          Promise.resolve({
            actions: [
              {
                action: "open",
                delivery: "offer",
                evidence: "strong",
                goal: "Confirm Thursday 3pm meeting with P One",
                impact: "medium",
                matterKey: "meeting-thursday-p-one",
                people: ["person:p-one"],
                sources: [
                  {
                    at: "2026-12-02T10:00:00.000Z",
                    channel: "whatsapp",
                    quote: "Can you meet Thursday at 3pm?",
                    ref: "msg:whatsapp|m1",
                  },
                ],
                steps: [
                  {
                    kind: "to_do",
                    ref: "msg:whatsapp|m1",
                    text: "Reply to P One about Thursday 3pm",
                  },
                ],
                title: "Confirm Thursday meeting",
                watch: {
                  ends: false,
                  expects: "Reply sent",
                  triggers: [{ person: "person:p-one" }],
                },
              },
            ],
          }),
        online: () => Promise.resolve(true),
        readers: {
          appointments: () =>
            Promise.resolve(unavailable({ kind: "appointments" })),
          openSteps: () => Promise.resolve(new Map()),
          payments: (req) => Promise.resolve(unavailable(req)),
          projects: () => Promise.resolve([]),
          search: (req) => Promise.resolve(unavailable(req)),
          source: () => Promise.resolve(undefined),
          turnsNear: () => Promise.resolve([]),
          unit: (req) => Promise.resolve(unavailable(req)),
        },
        seenPath,
      }
    );
    expect(res).toStrictEqual({
      applied: 1,
      appointmentReads: 0,
      items: 1,
      reviewed: true,
    });
    expect(readOpenMatters(NO_DELETIONS, file)).toHaveLength(1);
    const again = await runMatterArrival(
      {
        at: GATHERED,
        built: [sampleBuilt()],
        fileEvents: [],
        fileLines: new Map(),
      },
      people,
      {
        mayStart: anytime,
        appointments: false,
        file,
        observerAsk: () =>
          Promise.reject(new Error("should not observe again")),
        now: new Date("2026-12-02T10:25:00.000Z"),
        online: () => Promise.resolve(true),
        seenPath,
      }
    );
    expect(again.items).toBe(0);
  });
});

const manyBuilt = (n: number): Built => {
  const b = sampleBuilt();
  const firstMsg = b.messages[0];
  if (!firstMsg) {
    throw new Error("missing sample message");
  }
  const messages = Array.from({ length: n }, (_, i) => ({
    ...firstMsg,
    at: `2026-12-02T10:${String(i % 60).padStart(2, "0")}:00.000Z`,
    id: `m${i}`,
    text: `Line ${i} about the plan`,
  }));
  return {
    ...b,
    messages,
    text: messages.map((m) => m.text).join("\n"),
  };
};

/** Items one chunk of `manyBuilt` holds, and unit counts of six and two chunks. */
const CHUNK_ITEMS = 40;
const SIX_CHUNKS = 240;
const TWO_CHUNKS = 80;

/** A chunk screen whose second call throws, every other applying one item. */
const failsOnSecondChunk = (): (() => Promise<{
  applied: number;
  isSeen: boolean;
  reviewed: boolean;
}>) => {
  let calls = 0;
  return () => {
    calls += 1;
    if (calls === 2) {
      throw new Error("model down");
    }
    return Promise.resolve({ applied: 1, isSeen: true, reviewed: true });
  };
};

describe("arrival ticks (findings 1, 2, 11a)", () => {
  it("matter-arrival-chunks-per-tick-capped: one tick screens at most MAX_CHUNKS_PER_TICK chunks; the rest stays unseen", async () => {
    const dir = tempDir();
    const seenPath = join(dir, "matter-seen.json");
    let calls = 0;
    const res = await runMatterArrival(
      {
        at: GATHERED,
        built: [manyBuilt(SIX_CHUNKS)],
        fileEvents: [],
        fileLines: new Map(),
      },
      people,
      {
        mayStart: anytime,
        appointments: false,
        file: join(dir, "matter-log.jsonl"),
        now: new Date("2026-12-02T12:20:00.000Z"),
        observerAsk: () => {
          calls += 1;
          return Promise.resolve({ actions: [] });
        },
        online: () => Promise.resolve(true),
        seenPath,
      }
    );
    expect(res.items).toBe(SIX_CHUNKS);
    expect(calls).toBe(MAX_CHUNKS_PER_TICK);
    const seen = z
      .record(z.string(), z.unknown())
      .parse(await Bun.file(seenPath).json());
    expect(Object.keys(seen)).toHaveLength(MAX_CHUNKS_PER_TICK * CHUNK_ITEMS);
  });

  it("arrival-held-at-reserve: a no before a chunk runs no more calls and leaves the rest unseen", async () => {
    const seen: number[] = [];
    let asked = 0;
    let calls = 0;
    await screenChunks(
      [[], [], []],
      () => {
        calls += 1;
        return Promise.resolve({ applied: 0, isSeen: true, reviewed: true });
      },
      () => {
        seen.push(calls);
      },
      () => {
        asked += 1;
        return Promise.resolve(asked === 1);
      }
    );
    expect(calls).toBe(1);
    expect(seen).toStrictEqual([1]);
  });

  it("matter-arrival-chunk-error-logged: a throwing chunk is logged as matter.arrival and stops the run", async () => {
    const logs = await import("../../core/log");
    const lines: unknown[][] = [];
    const spy = spyOn(logs, "log").mockImplementation((...a: unknown[]) => {
      lines.push(a);
    });
    const seen: number[] = [];
    try {
      const res = await screenChunks([[], [], []], failsOnSecondChunk(), () => {
        seen.push(1);
      });
      expect(res.applied).toBe(1);
    } finally {
      spy.mockRestore();
    }
    expect(seen).toStrictEqual([1]);
    // One line: the arrays' lengths must match.
    expect(lines).toMatchObject([["run.error", { step: "matter.arrival" }]]);
  });
});

describe("arrival crashes (finding 2)", () => {
  it("matter-appointment-seen-after-screening and matter-arrival-crash-resumes: a chunk that throws leaves its unit's appointment unread and its items unseen; chunks before it stay seen", async () => {
    const dir = tempDir();
    const seenPath = join(dir, "matter-seen.json");
    const read: number[] = [];
    const logs = await import("../../core/log");
    const lines = spyOn(logs, "log").mockImplementation(() => undefined);
    let calls = 0;
    try {
      const run = (isFailing: boolean): ReturnType<typeof runMatterArrival> =>
        runMatterArrival(
          {
            at: GATHERED,
            built: [manyBuilt(TWO_CHUNKS)],
            fileEvents: [],
            fileLines: new Map(),
          },
          people,
          {
            mayStart: anytime,
            appointments: (ready) => {
              read.push(ready.length);
              return Promise.resolve({ failed: [], stored: ready.length });
            },
            file: join(dir, "matter-log.jsonl"),
            now: new Date("2026-12-02T12:20:00.000Z"),
            observerAsk: () => {
              calls += 1;
              return isFailing && calls === 2
                ? Promise.reject(new Error("crash mid-pass"))
                : Promise.resolve({ actions: [] });
            },
            online: () => Promise.resolve(true),
            seenPath,
          }
        );
      expect((await run(true)).appointmentReads).toBe(0);
      expect(read).toStrictEqual([]);
      const afterCrash = z
        .record(z.string(), z.unknown())
        .parse(await Bun.file(seenPath).json());
      expect(Object.keys(afterCrash)).toHaveLength(CHUNK_ITEMS);
      calls = 0;
      const again = await run(false);
      expect(calls).toBe(1);
      expect(again.appointmentReads).toBe(1);
    } finally {
      lines.mockRestore();
    }
  });
  it("matter-agent-report-ending-closes: his agents' report never reaches the observer, so no log step rests on one (row 5 of the ending table is unreachable; the book retires such observations at read)", async () => {
    const b = sampleBuilt();
    const report = {
      at: b.unit.end,
      fromMe: false,
      id: "m-report",
      text: "Done: the transcript",
      sender: "alerts@agents.example.test",
    };
    const res = await runMatterArrival(
      {
        at: GATHERED,
        built: [{ ...b, messages: [report] }],
        fileEvents: [],
        fileLines: new Map(),
      },
      people,
      {
        mayStart: anytime,
        appointments: false,
        file: join(tempDir(), "matter-log.jsonl"),
        now: new Date("2026-12-02T12:20:00.000Z"),
        observerAsk: () => Promise.reject(new Error("never screened")),
        online: () => Promise.resolve(true),
        seenPath: join(tempDir(), "matter-seen.json"),
      }
    );
    expect(res.items).toBe(0);
  });
});

const NOW: Date = new Date("2026-12-02T10:00:00Z");
const ASK_TEXT = "Please send the signed contract today.";
const askItem: MatterBatchItem = {
  at: "2026-12-02T09:00:00.000Z",
  channel: "whatsapp",
  people: ["person:p-one"],
  ref: "msg:whatsapp|m1",
  text: ASK_TEXT,
};
const contractAsk = () =>
  Promise.resolve({
    actions: [
      {
        action: "open",
        delivery: "offer",
        evidence: "strong",
        goal: "Send signed contract to P One",
        impact: "high",
        matterKey: "signed-contract-p-one",
        people: ["person:p-one"],
        sources: [
          {
            at: askItem.at,
            channel: askItem.channel,
            quote: ASK_TEXT,
            ref: askItem.ref,
          },
        ],
        steps: [
          { kind: "to_do", ref: askItem.ref, text: "Send signed contract" },
        ],
        title: "Send signed contract",
        watch: {
          ends: false,
          expects: "Contract sent",
          triggers: [{ person: "person:p-one" }],
        },
      },
    ],
  });
const unavailableNow = (request: ReadRequest): Promise<ObserverReadResult> =>
  Promise.resolve(unavailable(request));
const stubReaders: ObserverReaders = {
  appointments: () => unavailableNow({ kind: "appointments" }),
  openSteps: () => Promise.resolve(new Map()),
  payments: unavailableNow,
  projects: () => Promise.resolve([]),
  search: unavailableNow,
  source: () => Promise.resolve(undefined),
  turnsNear: () => Promise.resolve([]),
  unit: unavailableNow,
};
const OLD_AT = "2026-06-01T10:00:00.000Z";
/** Open, closed lately, closed long ago, and closed long ago but marked by him. */
const ARRIVAL_SEEDS: MatterSeed[] = [
  { id: "matter_00000000000a" },
  { closed: { ending: "done" }, id: "matter_00000000000b" },
  { at: OLD_AT, closed: { ending: "done" }, id: "matter_00000000000c" },
  {
    at: OLD_AT,
    closed: { ending: "done" },
    feedback: "useful",
    id: "matter_00000000000d",
  },
];
/** Screens the contract ask in `file`, the observer answering with its matter. */
const screenAsk = (file: string): ReturnType<typeof screenChunk> =>
  screenChunk([askItem], file, (r) => r, {
    now: NOW,
    observerAsk: contractAsk,
    readers: stubReaders,
  });

// Regression case: matters-arrival-bounded-reads: an arrival reads open, recently changed and marked matters only,
// never the closed history.
describe("matters-arrival-bounded-reads", () => {
  it("reads no matter closed long ago", async () => {
    const file = join(tempDir(), "matter-log.jsonl");
    seedMatterEvents(ARRIVAL_SEEDS, file);
    const matterReads = await import("../matters/matter-index-reads");
    const bounded = spyOn(matterReads, "readArrivalMatters");
    try {
      await screenChunk(
        [{ ...askItem, people: ["person:p-two"] }],
        file,
        (r) => r,
        {
          now: NOW,
          observerAsk: () => Promise.resolve({ actions: [] }),
        }
      );
      expect(bounded).toHaveBeenCalledTimes(1);
      const [calledNow, , calledFile, calledOpts] = bounded.mock.calls[0] ?? [];
      expect(calledNow).toEqual(NOW);
      expect(calledFile).toBe(file);
      expect(Array.isArray(calledOpts?.items)).toBe(true);
      expect(typeof calledOpts?.refOf).toBe("function");
      expect(
        matterReads
          .readArrivalMatters(NOW, NO_DELETIONS, file, {
            items: [{ ...askItem, people: ["person:p-two"] }],
          })
          .map((m) => m.id)
      ).toStrictEqual([
        "matter_00000000000a",
        "matter_00000000000b",
        "matter_00000000000d",
      ]);
    } finally {
      bounded.mockRestore();
    }
  });
});

describe("matters-arrival-bounded-reads plan", () => {
  it("reads his marked closed matters by index", () => {
    const db = new Database(":memory:");
    db.run(SCHEMA);
    const plan = db
      .query<{ detail: string }, []>(
        `explain query plan select matter_json from matters where status = 'closed' and ${MARKED_WHERE}`
      )
      .all();
    expect(plan.map((r) => r.detail)).toContain(
      "SEARCH matters USING INDEX matters_by_feedback (status=?)"
    );
  });
});

// Regression case: matter-arrival-busy-not-stamped-seen: an index another process holds refuses every draft as busy;
// the chunk is not seen, so the next pass screens it again and writes the matter.
describe("matter-arrival-busy-not-stamped-seen", () => {
  it("screens again a chunk whose drafts were refused busy", async () => {
    const file = join(tempDir(), "matter-log.jsonl");
    const locks = await import("../../core/lock");
    const lock = spyOn(locks, "withSyncLock").mockImplementation(() => {
      throw new locks.SyncLockTimeout("held");
    });
    try {
      expect(await screenAsk(file)).toMatchObject({
        applied: 0,
        isSeen: false,
      });
    } finally {
      lock.mockRestore();
    }
    expect(await screenAsk(file)).toMatchObject({ applied: 1, isSeen: true });
    expect(readOpenMatters(NO_DELETIONS, file)).toHaveLength(1);
  });
});

// activity-chain: from the log alone, a unit leads to the matters it is cited in, and to no other of its chunk.
describe("activity-chain", () => {
  const [askUnit, otherUnit] = ["unit_0000000000a1", "unit_0000000000a2"];
  const chunk: MatterBatchItem[] = [
    { ...askItem, unitId: askUnit },
    ...Array.from({ length: 39 }, (_, n) => ({
      ...askItem,
      ref: `msg:whatsapp|+33199000${100 + n}`,
      text: "Good morning",
      unitId: otherUnit,
    })),
  ];
  const written = (log: { mock: { calls: unknown[][] } }) =>
    log.mock.calls.filter(([kind]) => kind === "matter.written");
  const screen = (file: string) =>
    screenChunk(chunk, file, (r) => r, {
      now: NOW,
      observerAsk: contractAsk,
      readers: stubReaders,
    });

  it("a matter names the unit it cites, never the 39 items only read, nor their refs", async () => {
    const file = join(tempDir(), "matter-log.jsonl");
    const log = spyOn(logs, "log");
    try {
      await screen(file);
      const [matter] = readOpenMatters(NO_DELETIONS, file);
      expect(written(log)).toStrictEqual([
        ["matter.written", { matter: matter?.id, units: [askUnit] }],
      ]);
    } finally {
      log.mockRestore();
    }
  });

  const [turn, turnAt] = [
    "pendant-1:3",
    "pendant-1:3@2026-12-02T09:00:00.000Z",
  ];
  it.each([
    [turnAt, turn],
    [turnAt, turnAt],
  ])(
    "a voice turn shown as %s and cited as %s names its unit",
    async (shown, cited) => {
      const log = spyOn(logs, "log");
      const voice = { ...askItem, channel: "voice", unitId: askUnit };
      const answer = JSON.stringify(await contractAsk())
        .replaceAll(askItem.ref, cited)
        .replaceAll('"whatsapp"', '"voice"');
      try {
        await screenChunk(
          [
            { ...voice, ref: shown },
            { ...voice, ref: "pendant-1:4", unitId: otherUnit },
          ],
          join(tempDir(), "matter-log.jsonl"),
          (r) => r,
          {
            now: NOW,
            observerAsk: () => Promise.resolve(JSON.parse(answer)),
            readers: stubReaders,
          }
        );
        expect(written(log)).toMatchObject([
          ["matter.written", { units: [askUnit] }],
        ]);
      } finally {
        log.mockRestore();
      }
    }
  );

  it("a write refused as busy names nothing", async () => {
    const locks = await import("../../core/lock");
    const lock = spyOn(locks, "withSyncLock").mockImplementation(() => {
      throw new locks.SyncLockTimeout("held");
    });
    const log = spyOn(logs, "log");
    try {
      await screen(join(tempDir(), "matter-log.jsonl"));
      expect(written(log)).toStrictEqual([]);
    } finally {
      lock.mockRestore();
      log.mockRestore();
    }
  });

  it("the observer's run says which units it was shown, each once", async () => {
    const begin = spyOn(runs, "begin").mockRejectedValue(
      new Error("no model here")
    );
    try {
      await expect(
        screenChunk(chunk, join(tempDir(), "matter-log.jsonl"), (r) => r, {
          now: NOW,
          readers: stubReaders,
        })
      ).rejects.toThrow("no model here");
      expect(begin.mock.calls[0]?.[2]).toMatchObject({
        items: 40,
        units: [askUnit, otherUnit],
      });
    } finally {
      begin.mockRestore();
    }
  });
});

// Regression case: held-matter-missed-on-arrival: with Stage 1 matter-filter retired, arrivals reach the observer
// directly and an owner-held open Matter sharing a person and keyword stays in relevantMattersOf.
describe("held-matter-missed-on-arrival", () => {
  it("keeps an owner-held open matter in relevant matters on arrival", () => {
    const held = matterNowFixture({
      at: "2026-12-01T09:00:00.000Z",
      control: "owner",
      goal: "Confirm invoice payment",
      id: "matter_00000000a001",
      people: ["person:kestrel"],
      steps: [{ ref: "msg:whatsapp|h1" }],
      title: "Studio invoice payment",
    });
    const batch = [
      {
        at: "2026-12-02T10:00:00.000Z",
        channel: "whatsapp",
        people: ["person:kestrel"],
        ref: "msg:whatsapp|h2",
        text: "Sent the updated invoice payment receipt.",
      },
    ];
    expect(
      relevantMattersOf(
        batch,
        [held],
        new Date("2026-12-02T10:05:00.000Z")
      ).map((m) => m.id)
    ).toContain("matter_00000000a001");
  });
});

test("an accepted sibling survives a failed second ask and new evidence on retry", async () => {
  const file = join(tempDir(), "matter-log.jsonl");
  const { actions } = await contractAsk();
  const screen = (items: MatterBatchItem[], proposals: unknown[]) =>
    screenChunk(items, file, (r) => r, {
      now: NOW,
      // The second ask, about a refused part, fails.
      observerAsk: (payload) =>
        isObject(payload) && "refused" in payload
          ? Promise.reject(new Error("no answer"))
          : Promise.resolve({ actions: proposals }),
      readers: stubReaders,
    });
  expect(
    await screen([askItem], [...actions, { action: "close" }])
  ).toMatchObject({
    applied: 1,
    isSeen: false,
  });
  const next = {
    ...askItem,
    ref: "msg:whatsapp|m2",
    text: "Send the revised contract",
  };
  const [firstMatter] = readOpenMatters(NO_DELETIONS, file);
  if (firstMatter === undefined) {
    throw new Error("expected open matter");
  }
  const id = firstMatter.id;
  expect(
    await screen(
      [askItem, next],
      [
        {
          action: "revise",
          id,
          sources: [
            {
              at: next.at,
              channel: next.channel,
              quote: next.text,
              ref: next.ref,
            },
          ],
        },
      ]
    )
  ).toMatchObject({ applied: 1, isSeen: true });
  expect(readOpenMatters(NO_DELETIONS, file)).toMatchObject([
    { id, sources: [{ ref: next.ref, quote: next.text }] },
  ]);
});

describe("the reserve's gate over a whole pass", () => {
  /** One pass over 60 chat lines and 2 spoken ones, letting `chunks` through. */
  const passOf = async (chunks: number) => {
    const dir = tempDir();
    const seenPath = join(dir, "matter-seen.json");
    writeFileSync(seenPath, "{}");
    const spokenUnit = sampleBuilt();
    spokenUnit.unit = {
      ...spokenUnit.unit,
      id: "unit_222222222222",
      key: "conv-1",
      source: "voice",
      stats: { chars: 30, fromMe: 1, items: 2 },
    };
    let calls = 0;
    let asked = 0;
    await runMatterArrival(
      {
        at: GATHERED,
        built: [manyBuilt(60)],
        fileEvents: [],
        fileLines: new Map(),
        voice: {
          built: [spokenUnit],
          closed: new Set(["conv-1"]),
          turns: new Map(),
        },
      },
      people,
      {
        appointments: false,
        file: join(dir, "matter-log.jsonl"),
        mayStart: () => {
          asked += 1;
          return Promise.resolve(asked <= chunks);
        },
        now: new Date("2026-12-02T12:00:00.000Z"),
        observerAsk: () => {
          calls += 1;
          return Promise.resolve({ actions: [] });
        },
        online: anytime,
        readers: stubReaders,
        seenPath,
        spoken: () =>
          Promise.resolve(
            new Map([
              [
                "unit_222222222222",
                ["voice:a", "voice:b"].map((ref) => ({
                  at: "2026-12-02T10:00:00.000Z",
                  ref,
                  speaker: "person:p-one",
                  text: "I will send the deposit tomorrow",
                })),
              ],
            ])
          ),
      }
    );
    return { calls, seen: readFileSync(seenPath, "utf8") };
  };

  it("arrival-reserve-stops-calls: a no makes no model call and marks nothing seen", async () => {
    const { calls, seen } = await passOf(0);
    expect(calls).toBe(0);
    expect(JSON.parse(seen)).toEqual({});
  });

  it("voice-before-held-chats: the one chunk let through carries his voice, which the night never reads", async () => {
    const { seen } = await passOf(1);
    expect(seen).toContain("voice:a");
    expect(seen).toContain("voice:b");
    expect(seen.match(/^ {2}"/gmu)).toHaveLength(CHUNK_ITEMS);
  });
});

test("refused-part-costs-no-second-screening: a part refused and then left out marks its chunk seen, after one more ask", async () => {
  let calls = 0;
  const res = await screenChunk(
    [askItem],
    join(tempDir(), "matter-log.jsonl"),
    (r) => r,
    {
      now: NOW,
      observerAsk: () => {
        calls += 1;
        return Promise.resolve({
          actions: calls === 1 ? [{ action: "close" }] : [],
        });
      },
      readers: stubReaders,
    }
  );
  expect(res).toMatchObject({ applied: 0, isSeen: true });
  expect(calls).toBe(2);
});
