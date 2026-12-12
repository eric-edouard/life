import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelAnalysisResult } from "../../records/model-analysis-result";
import {
  READS,
  readConfirmedArrivals,
  readReplyIndex,
  replyOf,
} from "./read-replies";
import { storeReply } from "./store-reply";

/** A made-up 16-hex digest. */
const FAKE_HASH = "0123456789abcdef";

let dir = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "read-replies-"));
});
afterAll(() => rm(dir, { force: true, recursive: true }));

test("a confirm filed in last month's file (its first message's month) is still read just after midnight UTC", () => {
  const where = join(dir, "month-edge");
  storeReply(
    {
      at: "2026-11-01T00:10:00.000Z",
      madeBy: {
        engine: "codex",
        model: "test",
        prompt: "memory-arrival-confirm.v3",
        run: "r1",
      },
      messages: ["whatsapp|whatsapp:edge"],
      people: [],
      promptDigest: FAKE_HASH,
      read: "arrival_confirm",
      reply: { isActionable: true },
      schemaVersion: 1,
      starts: [0],
      unit: "unit_0000000000ed",
    } as ModelAnalysisResult,
    "2026-10-31T23:50:00.000Z",
    where
  );
  expect(
    readConfirmedArrivals("2026-11-01T00:00:00.000Z", where).map((a) => a.unit)
  ).toEqual(["unit_0000000000ed"]);
});

test("an older prompt's confirm still keeps its unit for the night (a bump before the night lost a kept promise); one confirm per newest message, the newest by time, whatever its month file", () => {
  const where = join(dir, "older-prompt");
  const confirm = (
    prompt: string,
    at: string,
    isActionable: boolean,
    chats: string[],
    firstAt = at
  ) =>
    storeReply(
      {
        at,
        madeBy: { engine: "codex", model: "test", prompt, run: "r1" },
        messages: chats.map((c) => `whatsapp|whatsapp:${c}`),
        people: [],
        promptDigest: FAKE_HASH,
        read: "arrival_confirm",
        reply: { isActionable },
        schemaVersion: 1,
        starts: [0],
        unit: `unit_00000000${chats.at(-1)}`,
      } as ModelAnalysisResult,
      firstAt,
      where
    );
  const older = "2026-11-01T01:00:00.000Z";
  const newer = "2026-11-01T02:00:00.000Z";
  const current = "memory-arrival-confirm.v3";
  confirm("memory-arrival-confirm.v1", older, true, ["aaaa"]);
  // A later no never takes back a yes: the unit stays read.
  confirm("memory-arrival-confirm.v1", older, true, ["cccc", "bbbb"]);
  confirm(current, newer, false, ["bbbb"]);
  // The newer read wins though its first line files it in last month's file, read first.
  confirm("memory-arrival-confirm.v1", older, true, ["eeee"]);
  confirm(current, newer, true, ["dddd", "eeee"], "2026-10-31T23:50:00.000Z");
  expect(
    readConfirmedArrivals("2026-11-01T00:00:00.000Z", where).map((a) => [
      a.unit,
      a.messages.length,
    ])
  ).toEqual([
    ["unit_00000000aaaa", 1],
    ["unit_00000000bbbb", 2],
    ["unit_00000000eeee", 2],
  ]);
});

test("a confirm counts when something is left for him; one left only low is kept but does not wake, an empty one is not confirmed", () => {
  const where = join(dir, "left");
  const confirm = (chat: string, priorities: string[]) =>
    storeReply(
      {
        at: "2026-11-01T01:00:00.000Z",
        madeBy: {
          engine: "codex",
          model: "test",
          prompt: "memory-arrival-confirm.v3",
          run: "r1",
        },
        messages: [`whatsapp|whatsapp:${chat}`],
        people: [],
        promptDigest: FAKE_HASH,
        read: "arrival_confirm",
        reply: {
          event: "no",
          inProgress: [],
          left: priorities.map((priority) => ({
            kind: "ask",
            priority,
            what: "send it",
          })),
        },
        schemaVersion: 1,
        starts: [0],
        unit: `unit_00000000${chat}`,
      } as ModelAnalysisResult,
      "2026-11-01T01:00:00.000Z",
      where
    );
  confirm("aaaa", ["low"]);
  confirm("bbbb", ["low", "high"]);
  confirm("cccc", []);
  expect(
    readConfirmedArrivals("2026-11-01T00:00:00.000Z", where).map((a) => [
      a.unit,
      a.wakes,
    ])
  ).toEqual([
    ["unit_00000000aaaa", false],
    ["unit_00000000bbbb", true],
  ]);
});

test("a store holding a retired read's lines beside an asked read's still indexes the asked one and keeps the retired confirm", () => {
  const where = join(dir, "retired-beside-asked");
  const at = "2026-11-02T08:00:00.000Z";
  const line = {
    at,
    promptDigest: FAKE_HASH,
    schemaVersion: 1 as const,
    starts: [0],
  };
  storeReply(
    {
      ...line,
      madeBy: {
        engine: "codex",
        model: "test",
        prompt: "memory-arrival-confirm.v3",
        run: "r1",
      },
      messages: ["whatsapp|whatsapp:old"],
      people: [],
      read: "arrival_confirm",
      reply: { isActionable: true },
      unit: "unit_000000000a1d",
    } as ModelAnalysisResult,
    at,
    where
  );
  storeReply(
    {
      ...line,
      madeBy: {
        engine: "codex",
        model: "test",
        prompt: READS.mentions.prompt,
        run: "r1",
      },
      messages: ["whatsapp|whatsapp:new"],
      read: "mentions",
      reply: { exchanges: [{ exchange: 0, moves: [] }] },
    } as ModelAnalysisResult,
    at,
    where
  );
  expect(
    replyOf(["whatsapp|whatsapp:new"], "mentions", readReplyIndex(where))
  ).toBeDefined();
  expect(readConfirmedArrivals(at, where).map((a) => a.unit)).toEqual([
    "unit_000000000a1d",
  ]);
});

test("case exchange-omitted-retried: an exchange a reply left out, or gave no valid entry, is asked again, until three replies left it out", () => {
  const where = join(dir, "omitted");
  const keys = ["whatsapp|a", "whatsapp|b"];
  const store = (exchanges: unknown[], run: string) =>
    storeReply(
      {
        at: "2026-12-01T00:00:00.000Z",
        madeBy: {
          engine: "codex",
          model: "test",
          prompt: READS.mentions.prompt,
          run,
        },
        messages: keys,
        promptDigest: FAKE_HASH,
        read: "mentions",
        reply: { exchanges },
        schemaVersion: 1,
        starts: [0, 1],
      } as ModelAnalysisResult,
      "2026-12-01T00:00:00.000Z",
      where
    );
  store([{ exchange: 0, moves: [] }], "r1");
  const read = (k: string[]) => replyOf(k, "mentions", readReplyIndex(where));
  expect(read(["whatsapp|a"])).toBeDefined();
  expect(read(["whatsapp|b"])).toBeUndefined();
  store([{ exchange: 0, moves: [] }, { exchange: 1 }], "r2");
  expect(read(["whatsapp|b"])).toBeUndefined();
  store([], "r3");
  expect(read(["whatsapp|b"])?.omitted).toBe(true);
});
