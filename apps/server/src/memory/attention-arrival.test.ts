import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AttentionMatter } from "../records/attention";
import {
  isHeldByOpenMatterOf,
  MAX_CHUNK_ITEMS,
  MAX_CHUNKS_PER_TICK,
  MAX_REJECTED_TRIES,
  runAttentionArrival,
  todoItemBatchOf,
} from "./attention-arrival";
import type { ObserverReaders } from "./attention-observer";
import { readAttentionMatters } from "./attention-store";
import { deletionsOf } from "./deletions";
import type { Built } from "./units";

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "life-attn-arr-"));
  dirs.push(d);
  return d;
};

afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const sampleBuilt = (): Built => ({
  messages: [
    {
      at: "2026-12-02T10:00:00.000Z",
      fromMe: false,
      id: "m1",
      sender: "person:p-one",
      text: "Can you send the signed contract by tomorrow?",
    },
  ],
  text: "Can you send the signed contract by tomorrow?",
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
    stats: { chars: 45, fromMe: 0, items: 1 },
    title: "Chat with P One",
  },
});

const stubReaders: ObserverReaders = {
  appointments: async () => ({
    fresh: {},
    request: { kind: "appointments" },
    status: "unavailable",
  }),
  payments: async (req) => ({ fresh: {}, request: req, status: "unavailable" }),
  search: async (req) => ({ fresh: {}, request: req, status: "unavailable" }),
  unit: async (req) => ({ fresh: {}, request: req, status: "unavailable" }),
};

const people = {
  nameOf: (ref: string) => ref,
  refOf: (ref: string) => ref,
  resolve: (s: string) => s,
};

describe("runAttentionArrival", () => {
  test("runs filter -> observer, persists matter, and skips seen items on next tick", async () => {
    const dir = tempDir();
    const file = join(dir, "attention-matters.jsonl");
    const seenPath = join(dir, "attention-seen.json");
    const now = new Date("2026-12-02T10:20:00.000Z");

    const res = await runAttentionArrival(
      { built: [sampleBuilt()], fileEvents: [], fileLines: new Map() },
      people,
      {
        appointments: false,
        file,
        filterAsk: async () => ({ review: true }),
        now,
        observerAsk: async () => ({
          upserts: [
            {
              areas: [],
              deadline: "2026-12-03T18:00:00.000Z",
              delivery: "offer",
              evidence: "strong",
              goal: "Send signed contract to P One",
              impact: "high",
              materialChange: "none",
              matterKey: "contract:p-one",
              nextCheck: null,
              people: ["person:p-one"],
              projects: [],
              sources: [
                {
                  at: "2026-12-02T10:00:00.000Z",
                  channel: "whatsapp",
                  quote: "Can you send the signed contract by tomorrow?",
                  sourceRef: "msg:whatsapp|m1",
                },
              ],
              steps: [{ kind: "to_do", ref: "msg:whatsapp|m1" }],
              title: "Signed contract",
              unknowns: [],
            },
          ],
        }),
        online: async () => true,
        readers: stubReaders,
        seenPath,
      }
    );

    expect(res).toEqual({
      applied: 1,
      appointmentReads: 0,
      items: 1,
      reviewed: true,
    });
    expect(existsSync(seenPath)).toBe(true);
    const stored = readAttentionMatters(deletionsOf([]), undefined, file);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.title).toBe("Signed contract");

    // Second tick sees no new items.
    const second = await runAttentionArrival(
      { built: [sampleBuilt()], fileEvents: [], fileLines: new Map() },
      people,
      {
        appointments: false,
        file,
        filterAsk: () =>
          Promise.reject(new Error("should not run filter on seen item")),
        now: new Date("2026-12-02T10:25:00.000Z"),
        online: async () => true,
        readers: stubReaders,
        seenPath,
      }
    );
    expect(second).toEqual({
      applied: 0,
      appointmentReads: 0,
      items: 0,
      reviewed: false,
    });
  });

  test("does not persist seen keys when offline or observer throws", async () => {
    const dir = tempDir();
    const file = join(dir, "attention-matters.jsonl");
    const seenPath = join(dir, "attention-seen.json");
    const now = new Date("2026-12-02T10:20:00.000Z");

    const offlineRes = await runAttentionArrival(
      { built: [sampleBuilt()], fileEvents: [], fileLines: new Map() },
      people,
      { appointments: false, file, now, online: async () => false, seenPath }
    );
    expect(offlineRes.items).toBe(0);
    expect(existsSync(seenPath)).toBe(false);

    await expect(
      runAttentionArrival(
        { built: [sampleBuilt()], fileEvents: [], fileLines: new Map() },
        people,
        {
          appointments: false,
          file,
          filterAsk: async () => ({ review: true }),
          now,
          observerAsk: () => Promise.reject(new Error("network down")),
          online: async () => true,
          readers: stubReaders,
          seenPath,
        }
      )
    ).rejects.toThrow("network down");
    expect(existsSync(seenPath)).toBe(false);
  });

  test("an all-rejected chunk runs again up to MAX_REJECTED_TRIES, then its items are seen", async () => {
    const dir = tempDir();
    const file = join(dir, "attention-matters.jsonl");
    const seenPath = join(dir, "attention-seen.json");
    const now = new Date("2026-12-02T10:20:00.000Z");
    let observed = 0;
    const run = () =>
      runAttentionArrival(
        { built: [sampleBuilt()], fileEvents: [], fileLines: new Map() },
        people,
        {
          appointments: false,
          file,
          filterAsk: async () => ({ review: true }),
          now,
          observerAsk: () => {
            observed += 1;
            return Promise.resolve({ resolves: [{ bad: true }], upserts: [] });
          },
          online: async () => true,
          readers: stubReaders,
          seenPath,
        }
      );
    const seenCount = () =>
      Object.keys(JSON.parse(readFileSync(seenPath, "utf8"))).length;
    for (let i = 1; i < MAX_REJECTED_TRIES; i += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: each run must see the last one's seen file
      expect((await run()).applied).toBe(0);
      expect(seenCount()).toBe(0);
    }
    await run();
    expect(seenCount()).toBeGreaterThan(0);
    expect(observed).toBe(MAX_REJECTED_TRIES);
    expect((await run()).items).toBe(0);
  });

  test("an item seen under other attention rules is screened again; an entry from before the rules print stays seen", async () => {
    const dir = tempDir();
    const seenPath = join(dir, "attention-seen.json");
    const now = new Date("2026-12-02T10:20:00.000Z");
    const run = () =>
      runAttentionArrival(
        { built: [sampleBuilt()], fileEvents: [], fileLines: new Map() },
        people,
        {
          appointments: false,
          file: join(dir, "attention-matters.jsonl"),
          filterAsk: async () => ({ review: false }),
          now,
          online: async () => true,
          readers: stubReaders,
          seenPath,
        }
      );
    expect((await run()).items).toBe(1);
    const seen = JSON.parse(readFileSync(seenPath, "utf8")) as Record<
      string,
      string
    >;
    const rewrite = (value: (v: string) => string) =>
      writeFileSync(
        seenPath,
        JSON.stringify(
          Object.fromEntries(
            Object.entries(seen).map(([k, v]) => [k, value(v)])
          )
        )
      );
    rewrite((v) => `${v.split(" ")[0]} ffffffffffffffff`);
    expect((await run()).items).toBe(1);
    rewrite((v) => v.split(" ")[0] ?? v);
    expect((await run()).items).toBe(0);
  });

  test("a unit longer than one tick's chunks screens only its unseen lines on the next tick", async () => {
    const dir = tempDir();
    const count = MAX_CHUNK_ITEMS * MAX_CHUNKS_PER_TICK + 1;
    const base = sampleBuilt();
    const long: Built = {
      ...base,
      messages: Array.from({ length: count }, (_, i) => ({
        at: new Date(
          Date.parse("2026-12-02T08:00:00.000Z") + i * 1000
        ).toISOString(),
        fromMe: false,
        id: `m${i}`,
        sender: "person:p-one",
        text: `Line ${i}`,
      })),
      unit: {
        ...base.unit,
        stats: { chars: count * 7, fromMe: 0, items: count },
      },
    };
    const run = () =>
      runAttentionArrival(
        { built: [long], fileEvents: [], fileLines: new Map() },
        people,
        {
          appointments: false,
          file: join(dir, "attention-matters.jsonl"),
          filterAsk: async () => ({ review: false }),
          now: new Date("2026-12-02T10:20:00.000Z"),
          online: async () => true,
          readers: stubReaders,
          seenPath: join(dir, "attention-seen.json"),
        }
      );
    expect((await run()).items).toBe(count);
    expect((await run()).items).toBe(1);
    expect((await run()).items).toBe(0);
  });
});

const openMatter = (o: Partial<AttentionMatter> = {}): AttentionMatter => ({
  areas: [],
  at: "2026-12-01T10:00:00.000Z",
  deadline: null,
  delivery: "offer",
  evidence: "strong",
  feedback: null,
  goal: "Pay the roofer",
  id: "matter_000000000001",
  impact: "medium",
  materialChange: "none",
  matterKey: "roofer",
  nextCheck: null,
  notifiedAt: null,
  notifiedDeadline: null,
  notifiedVersions: null,
  people: [],
  policyHash: "aaaaaaaaaaaaaaaa",
  projects: [],
  rev: 1,
  schemaVersion: 1,
  snoozedUntil: null,
  sources: [{ at: "2026-12-01T10:00:00.000Z", sourceRef: "msg:mail|r1" }],
  state: "open",
  steps: [],
  title: "Roofer",
  unknowns: [],
  ...o,
});

const todo = (key: string, fields: object, ref?: string) => ({
  at: "2026-11-20T10:00:00.000Z",
  fields,
  key,
  ref,
  target: `reminders:${key}`,
  tried: new Set<string>(),
});

test("Stage 0: an open to-do item no matter holds, not seen under these rules, is one item; held, closed or seen ones are not", () => {
  const items = [
    todo("entry_000000000001", { due: "2026-12-05", title: "Renew passport" }),
    todo("entry_000000000002", { title: "Held as a step" }),
    todo("entry_000000000003", { completed: true, title: "Done" }),
    todo("entry_000000000004", { title: "Seen" }),
    todo("entry_000000000005", { title: "From a held record" }, "obs_held"),
  ];
  const matter = openMatter({
    steps: [
      { kind: "todo_item", ref: "entry_000000000002" },
      { kind: "to_do", ref: "obs_held" },
    ],
  });
  expect(todoItemBatchOf(items, [matter], { entry_000000000004: "x" })).toEqual(
    [
      {
        at: "2026-11-20T10:00:00.000Z",
        channel: "todo_item",
        people: [],
        sourceRef: "entry_000000000001",
        text: "To-do item: Renew passport; due: 2026-12-05",
      },
    ]
  );
});

test("a unit is held by an open matter that cites it or shares its person; a closed matter holds nothing", () => {
  const b = sampleBuilt();
  const byPerson = openMatter({ people: ["person:p-one"] });
  expect(isHeldByOpenMatterOf([byPerson], (r) => r)(b)).toBe(true);
  const byRef = openMatter({
    sources: [{ at: b.unit.end, sourceRef: "msg:whatsapp|m1" }],
  });
  expect(isHeldByOpenMatterOf([byRef], (r) => r)(b)).toBe(true);
  expect(
    isHeldByOpenMatterOf([{ ...byPerson, state: "done" }], (r) => r)(b)
  ).toBe(false);
});

test("a new catch rule's re-check is marked done once one pass reaches every item, and kept whatever the rules", async () => {
  const dir = tempDir();
  const seenPath = join(dir, "attention-seen.json");
  const run = (built: Built[]) =>
    runAttentionArrival(
      { built, fileEvents: [], fileLines: new Map() },
      people,
      {
        appointments: false,
        file: join(dir, "attention-matters.jsonl"),
        filterAsk: async () => ({ review: false }),
        now: new Date("2026-12-02T10:20:00.000Z"),
        online: async () => true,
        readers: stubReaders,
        recheck: ["ins_000000000001"],
        seenPath,
        todoItems: [],
      }
    );
  await run([]);
  const seen = JSON.parse(readFileSync(seenPath, "utf8"));
  expect(Object.keys(seen)).toContain("catch:ins_000000000001");
});
