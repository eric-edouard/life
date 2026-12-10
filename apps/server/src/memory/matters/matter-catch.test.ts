import { afterEach, describe, expect, it, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_DELETIONS } from "../corrections/deletions";
import type { Built } from "../units/units";
import { catchUpOnRule, MAX_CATCH_CHUNKS } from "./matter-catch";
import { readOpenMattersIndexed } from "./matter-index-reads";
import type { ObserverReaders } from "./matter-observer-readers";
import { unavailable } from "./matter-reread";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const stubReaders: ObserverReaders = {
  appointments: () => Promise.resolve(unavailable({ kind: "appointments" })),
  openSteps: () => Promise.resolve(new Map()),
  payments: (req) => Promise.resolve(unavailable(req)),
  projects: () => Promise.resolve([]),
  search: (req) => Promise.resolve(unavailable(req)),
  source: () => Promise.resolve(undefined),
  unit: (req) => Promise.resolve(unavailable(req)),
};

test("catchUpOnRule filters units by instruction scope and persists event-native matters", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-catch-"));
  dirs.push(dir);
  const file = join(dir, "matter-log.jsonl");
  const indexFile = join(dir, "matter-index.sqlite");
  const built: Built[] = [
    {
      messages: [
        {
          at: "2026-12-02T09:00:00.000Z",
          fromMe: false,
          id: "m1",
          sender: "person:p-one",
          text: "Please send the signed contract today.",
        },
      ],
      text: "Please send the signed contract today.",
      unit: {
        date: "2026-12-02",
        end: "2026-12-02T09:00:00.000Z",
        hash: "0".repeat(16),
        id: "unit_000000000001",
        key: "chat-p-one",
        people: ["person:p-one"],
        refs: ["m1"],
        schemaVersion: 1,
        source: "whatsapp",
        start: "2026-12-02T09:00:00.000Z",
        stats: { chars: 40, fromMe: 0, items: 1 },
        title: "P One",
      },
    },
  ];
  const res = await catchUpOnRule(
    { scope: "person:p-one" },
    { built },
    {
      nameOf: (r) => r,
      refOf: (r) => r,
      resolve: (s) => s,
      truth: {
        areas: [],
        chats: [],
        me: { text: "" },
        organizations: [],
        people: [],
        projects: [],
      },
    },
    {
      file,
      filterAsk: () => Promise.resolve({ review: true }),
      indexFile,
      now: new Date("2026-12-02T10:00:00Z"),
      observerAsk: () =>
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
                  at: "2026-12-02T09:00:00.000Z",
                  channel: "whatsapp",
                  quote: "Please send the signed contract today.",
                  ref: "msg:whatsapp|m1",
                },
              ],
              steps: [
                {
                  kind: "to_do",
                  ref: "msg:whatsapp|m1",
                  text: "Send signed contract",
                },
              ],
              title: "Send signed contract",
              watch: {
                ends: false,
                expects: "Contract sent",
                triggers: [{ person: "person:p-one" }],
              },
            },
          ],
        }),
      readers: stubReaders,
    }
  );
  expect(res).toStrictEqual({ applied: 1, cut: 0, items: 1, unseen: 0 });
  const open = readOpenMattersIndexed(NO_DELETIONS, file, indexFile);
  expect(open).toHaveLength(1);
  expect(open[0]?.title).toBe("Send signed contract");
});
describe("catch caps (finding 11b)", () => {
  const truth = {
    areas: [],
    chats: [],
    me: { text: "" },
    organizations: [],
    people: [],
    projects: [],
  };
  const chatOf = (n: number): Built => {
    const messages = Array.from({ length: n }, (_, i) => ({
      at: `2026-12-02T0${Math.floor(i / 600)}:${String(Math.floor(i / 10) % 60).padStart(2, "0")}:00.000Z`,
      fromMe: false,
      id: `m${i}`,
      sender: "person:p-one",
      text: `Line ${i}`,
    }));
    return {
      messages,
      text: messages.map((m) => m.text).join("\n"),
      unit: {
        date: "2026-12-02",
        end: "2026-12-02T09:00:00.000Z",
        hash: "0".repeat(16),
        id: "unit_000000000002",
        key: "chat-p-one",
        people: ["person:p-one"],
        refs: messages.map((m) => m.id),
        schemaVersion: 1,
        source: "whatsapp",
        start: "2026-12-02T00:00:00.000Z",
        stats: { chars: 10 * n, fromMe: 0, items: n },
        title: "P One",
      },
    };
  };
  const catchCalls = async (scope: string, built: Built[]) => {
    const dir = mkdtempSync(join(tmpdir(), "life-catch-"));
    dirs.push(dir);
    let calls = 0;
    const res = await catchUpOnRule(
      { scope },
      { built },
      { nameOf: (r) => r, refOf: (r) => r, resolve: (s) => s, truth },
      {
        file: join(dir, "matter-log.jsonl"),
        filterAsk: () => {
          calls += 1;
          return Promise.resolve({ review: false });
        },
        indexFile: join(dir, "matter-index.sqlite"),
        now: new Date("2026-12-02T10:00:00Z"),
        readers: stubReaders,
      }
    );
    return { calls, res };
  };

  it("matter-catch-chunk-cap-25: a catch screens at most 25 chunks, newest first; the older ones are cut", async () => {
    const { calls, res } = await catchCalls("project:p-x", [chatOf(30 * 40)]);
    expect(MAX_CATCH_CHUNKS).toBe(25);
    expect(calls).toBe(25);
    expect(res.cut).toBe(5);
  });

  it("matter-catch-unit-blind-only-unit-rules: an area rule still scopes units by the instruction; only project and matter rules see every unit", async () => {
    expect((await catchCalls("area:health", [chatOf(3)])).calls).toBe(0);
    expect((await catchCalls("project:p-x", [chatOf(3)])).calls).toBe(1);
  });
});
