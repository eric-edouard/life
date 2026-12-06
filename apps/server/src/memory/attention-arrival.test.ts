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
import { AttentionUpsert } from "../records/attention";
import {
  MAX_CHUNK_ITEMS,
  MAX_CHUNKS_PER_TICK,
  MAX_REJECTED_TRIES,
  runAttentionArrival,
} from "./attention-arrival";
import { recordAttentionControl } from "./attention-controls";
import type { ObserverReaders } from "./attention-observer";
import { applyUpsert } from "./attention-state";
import { appendAttentionMatter, readAttentionMatters } from "./attention-store";
import { deletionsOf, NO_DELETIONS } from "./deletions";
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
  openSteps: async () => new Map(),
  payments: async (req) => ({ fresh: {}, request: req, status: "unavailable" }),
  projectSituations: async (ids) => ids.map(() => ""),
  search: async (req) => ({ fresh: {}, request: req, status: "unavailable" }),
  source: async () => undefined,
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
    ).resolves.toMatchObject({ applied: 0 });
    expect(readFileSync(seenPath, "utf8")).not.toContain("msg:whatsapp|m1");
  });

  test("his Dismiss during the observer's call wins: the chunk stays unseen, and its re-screen writes only the dropped matter", async () => {
    const dir = tempDir();
    const file = join(dir, "attention-matters.jsonl");
    const seenPath = join(dir, "attention-seen.json");
    const now = new Date("2026-12-02T10:20:00.000Z");
    const upsertOf = (matterKey: string, id?: string) => ({
      delivery: "offer",
      evidence: "strong",
      goal: `Handle ${matterKey}`,
      ...(id ? { id } : {}),
      impact: "medium",
      matterKey,
      sources: [
        {
          at: "2026-12-02T10:00:00.000Z",
          channel: "whatsapp",
          quote: "Can you send the signed contract by tomorrow?",
          sourceRef: "msg:whatsapp|m1",
        },
      ],
      steps: [{ kind: "to_do", ref: "msg:whatsapp|m1" }],
      title: matterKey,
    });
    const made = applyUpsert(
      undefined,
      AttentionUpsert.parse(upsertOf("old")),
      {
        at: "2026-12-01T10:00:00.000Z",
        policyHash: "0000000000000000",
      }
    );
    if (!made.ok) {
      throw new Error("expected ok");
    }
    const old = appendAttentionMatter(made.matter, file);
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
            if (observed === 1) {
              recordAttentionControl(
                old.id,
                { kind: "dismiss" },
                { file, now }
              );
            }
            const created = readAttentionMatters(
              NO_DELETIONS,
              undefined,
              file
            ).find((m) => m.matterKey === "new");
            return Promise.resolve({
              upserts: [upsertOf("new", created?.id), upsertOf("old", old.id)],
            });
          },
          online: async () => true,
          readers: stubReaders,
          seenPath,
        }
      );
    const versionsOf = (key: string) =>
      readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .filter((l) => JSON.parse(l).matterKey === key).length;
    expect((await run()).applied).toBe(1);
    expect(
      existsSync(seenPath) && readFileSync(seenPath, "utf8")
    ).not.toContain("msg:whatsapp|m1");
    await run();
    expect(observed).toBe(2);
    expect(versionsOf("new")).toBe(1);
    const live = readAttentionMatters(NO_DELETIONS, undefined, file);
    expect(live.find((m) => m.id === old.id)?.state).toBe("dismissed");
    expect((await run()).items).toBe(0);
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

  test("a rules change screens a unit again but never reads its appointments again", async () => {
    const dir = tempDir();
    const seenPath = join(dir, "attention-seen.json");
    const read: number[] = [];
    const run = () =>
      runAttentionArrival(
        { built: [sampleBuilt()], fileEvents: [], fileLines: new Map() },
        people,
        {
          appointments: (ready) => {
            read.push(ready.length);
            return Promise.resolve({ failed: [], stored: ready.length });
          },
          file: join(dir, "attention-matters.jsonl"),
          filterAsk: async () => ({ review: false }),
          now: new Date("2026-12-02T10:20:00.000Z"),
          online: async () => true,
          readers: stubReaders,
          seenPath,
        }
      );
    expect((await run()).appointmentReads).toBe(1);
    const seen = JSON.parse(readFileSync(seenPath, "utf8")) as Record<
      string,
      string
    >;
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
    expect(again.items).toBe(1);
    expect(again.appointmentReads).toBe(0);
    expect(read).toEqual([1]);
    expect((await run()).items).toBe(0);
  });

  test("case appointment-failed-not-stamped: a failed appointment read (the first) is read again on the next pass", async () => {
    const dir = tempDir();
    const read: number[] = [];
    const run = () =>
      runAttentionArrival(
        { built: [sampleBuilt()], fileEvents: [], fileLines: new Map() },
        people,
        {
          appointments: (ready) => {
            read.push(ready.length);
            return Promise.resolve(
              read.length === 1
                ? { failed: ready, stored: 0 }
                : { failed: [], stored: ready.length }
            );
          },
          file: join(dir, "attention-matters.jsonl"),
          filterAsk: async () => ({ review: false }),
          now: new Date("2026-12-02T10:20:00.000Z"),
          online: async () => true,
          readers: stubReaders,
          seenPath: join(dir, "attention-seen.json"),
        }
      );
    expect((await run()).appointmentReads).toBe(0);
    expect((await run()).appointmentReads).toBe(1);
    expect((await run()).appointmentReads).toBe(0);
    expect(read).toEqual([1, 1]);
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

  test("a chunk that throws keeps what the earlier chunks saw: they never run twice", async () => {
    const dir = tempDir();
    const count = MAX_CHUNK_ITEMS + 1;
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
    const sizes: number[] = [];
    const run = () =>
      runAttentionArrival(
        { built: [long], fileEvents: [], fileLines: new Map() },
        people,
        {
          appointments: false,
          file: join(dir, "attention-matters.jsonl"),
          filterAsk: (input) => {
            const n = (input as { items: unknown[] }).items.length;
            sizes.push(n);
            return Promise.resolve({ review: n === 1 });
          },
          now: new Date("2026-12-02T10:20:00.000Z"),
          observerAsk: () => Promise.reject(new Error("provider down")),
          online: async () => true,
          readers: stubReaders,
          seenPath: join(dir, "attention-seen.json"),
        }
      );
    await run();
    await run();
    // The first chunk ran once; only the one that threw runs again.
    expect(sizes).toEqual([MAX_CHUNK_ITEMS, 1, 1]);
  });

  // night-never-screened-held: the night never read what the day's gate held.
  // Gap of 5 Dec 2026: the gate held a group he never wrote in "for the night", and the night never read it.
  test("a group message he never wrote in, held all day, is screened by the night's pass, once", async () => {
    const dir = tempDir();
    const seenPath = join(dir, "attention-seen.json");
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
    let screened = 0;
    const run = (night: boolean) =>
      runAttentionArrival(
        { built: [group], fileEvents: [], fileLines: new Map() },
        people,
        {
          appointments: false,
          file: join(dir, "attention-matters.jsonl"),
          filterAsk: () => {
            screened += 1;
            return Promise.resolve({ review: false });
          },
          night,
          now: new Date("2026-12-03T05:00:00.000Z"),
          online: async () => true,
          readers: stubReaders,
          seenPath,
        }
      );
    expect((await run(false)).items).toBe(0);
    expect((await run(true)).items).toBe(2);
    expect(screened).toBe(1);
    expect((await run(true)).items).toBe(0);
  });
});
