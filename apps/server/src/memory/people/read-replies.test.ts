import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  spyOn,
  test,
} from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BoundedCache } from "../../core/cached";
import { ModelAnalysisResult } from "../../records/model-analysis-result";
import { Verdict } from "../../records/verdict";
import { readAppendedLatest } from "../store/appended-reads";
import {
  hasReplyFor,
  READS,
  readConfirmedArrivals,
  readReplies,
  readRepliesOfRead,
  readReplyIndex,
} from "./read-replies";
import { storeReply } from "./store-reply";
import { voiceGuessesOf } from "./voice-guesses";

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
    },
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
      },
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
      ModelAnalysisResult.parse({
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
      }),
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
    },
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
    },
    at,
    where
  );
  expect(
    hasReplyFor(["whatsapp|whatsapp:new"], "mentions", readReplyIndex(where))
  ).toBe(true);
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
      },
      "2026-12-01T00:00:00.000Z",
      where
    );
  store([{ exchange: 0, moves: [] }], "r1");
  const read = (k: string[]) =>
    hasReplyFor(k, "mentions", readReplyIndex(where));
  expect(read(["whatsapp|a"])).toBe(true);
  expect(read(["whatsapp|b"])).toBe(false);
  store([{ exchange: 0, moves: [] }, { exchange: 1 }], "r2");
  expect(read(["whatsapp|b"])).toBe(false);
  store([], "r3");
  expect(read(["whatsapp|b"])).toBe(true);
});

// The live folder outgrew the fold cache's byte budget and the index was rebuilt whole on every call (hundreds of MB held).
test("the reply index is built once: a second call returns the same index, a new line and a new month file are added to it, a replaced file builds it again", async () => {
  const where = join(dir, "kept-index");
  const store = (key: string, firstAt: string) =>
    storeReply(
      {
        at: "2026-12-01T00:00:00.000Z",
        madeBy: {
          engine: "codex",
          model: "test",
          prompt: READS.mentions.prompt,
          run: "r",
        },
        messages: [key],
        promptDigest: FAKE_HASH,
        read: "mentions",
        reply: { exchanges: [{ exchange: 0, moves: [] }] },
        schemaVersion: 1,
        starts: [0],
      },
      firstAt,
      where
    );
  store("whatsapp|k1", "2026-11-03T00:00:00.000Z");
  const index = readReplyIndex(where);
  expect(readReplyIndex(where)).toBe(index);
  store("whatsapp|k2", "2026-11-04T00:00:00.000Z");
  store("whatsapp|k3", "2026-10-04T00:00:00.000Z");
  expect(readReplyIndex(where)).toBe(index);
  for (const k of ["k1", "k2", "k3"]) {
    expect(hasReplyFor([`whatsapp|${k}`], "mentions", index)).toBe(true);
  }
  expect(index.mentions.size).toBe(3);
  await writeFile(join(where, "2026-11.jsonl"), "");
  const rebuilt = readReplyIndex(where);
  expect(rebuilt).not.toBe(index);
  expect(hasReplyFor(["whatsapp|k1"], "mentions", rebuilt)).toBe(false);
  expect(hasReplyFor(["whatsapp|k3"], "mentions", rebuilt)).toBe(true);
});

type ConfirmReplyPayload = Extract<
  ModelAnalysisResult,
  { read: "arrival_confirm" }
>["reply"];

interface ConfirmSpec {
  at: string;
  firstAt: string;
  messages: string[];
  people?: string[];
  prompt?: string;
  reply: ConfirmReplyPayload;
  unit: string;
}

const LOW_LEFT: ConfirmReplyPayload = {
  event: "no",
  inProgress: [],
  left: [{ kind: "promise", priority: "low", what: "send notes" }],
};

const NORMAL_LEFT: ConfirmReplyPayload = {
  event: "no",
  inProgress: [],
  left: [{ kind: "ask", priority: "normal", what: "reply" }],
};

const EMPTY_LEFT_WITH_LEGACY_FLAG: ConfirmReplyPayload = {
  event: "no",
  inProgress: [],
  isActionable: true,
  left: [],
};

const storeConfirm = (where: string, spec: ConfirmSpec): void => {
  storeReply(
    {
      at: spec.at,
      madeBy: {
        engine: "codex",
        model: "test",
        prompt: spec.prompt ?? "memory-arrival-confirm.v3",
        run: "r1",
      },
      messages: spec.messages,
      people: spec.people ?? [],
      promptDigest: FAKE_HASH,
      read: "arrival_confirm",
      reply: spec.reply,
      schemaVersion: 1,
      starts: [0],
      unit: spec.unit,
    },
    spec.firstAt,
    where
  );
};

const RETIRED_AT = "2026-10-10T12:00:00.000Z";
const RETIRED_FIRST_AT = "2026-10-10T11:00:00.000Z";
const RETIRED_AND_MENTIONS: readonly ModelAnalysisResult[] = [
  {
    at: RETIRED_AT,
    madeBy: {
      engine: "codex",
      model: "test",
      prompt: "memory-conflict.v2",
      run: "r1",
    },
    messages: ["whatsapp|m-conflict"],
    promptDigest: FAKE_HASH,
    read: "conflict",
    reply: { exchanges: [] },
    schemaVersion: 1,
    starts: [0],
  },
  {
    at: RETIRED_AT,
    madeBy: {
      engine: "codex",
      model: "test",
      prompt: "memory-connection.v3",
      run: "r1",
    },
    messages: ["whatsapp|m-connection"],
    promptDigest: FAKE_HASH,
    read: "connection",
    reply: { exchanges: [] },
    schemaVersion: 1,
    starts: [0],
  },
  {
    at: RETIRED_AT,
    madeBy: {
      model: "apple-on-device",
      os: "made-up-os",
      prompt: "memory-arrival-trigger.v2",
      run: "r1",
    },
    messages: ["whatsapp|m-trigger"],
    promptDigest: FAKE_HASH,
    read: "arrival_trigger",
    reply: { author: "person", quote: "Please confirm" },
    schemaVersion: 1,
    starts: [0],
    unit: "unit_00000000099a",
  },
  {
    at: RETIRED_AT,
    madeBy: {
      model: "apple-on-device",
      os: "made-up-os",
      prompt: "memory-arrival-trigger.v4",
      run: "r1",
    },
    messages: ["whatsapp|m-trigger-refused"],
    promptDigest: FAKE_HASH,
    read: "arrival_trigger",
    reply: { refused: "too short" },
    schemaVersion: 1,
    starts: [0],
    unit: "unit_00000000099b",
  },
  {
    at: RETIRED_AT,
    madeBy: {
      engine: "codex",
      model: "test",
      prompt: READS.mentions.prompt,
      run: "r1",
    },
    messages: ["whatsapp|m-mention"],
    promptDigest: FAKE_HASH,
    read: "mentions",
    reply: { exchanges: [{ exchange: 0, moves: [] }] },
    schemaVersion: 1,
    starts: [0],
  },
];

const seedRetiredAndMentions = (where: string): void => {
  for (const item of RETIRED_AND_MENTIONS) {
    storeReply(item, RETIRED_FIRST_AT, where);
  }
};

const MULTI_MONTH_CONFIRMS: readonly ConfirmSpec[] = [
  // Before `since` in the lookback month: excluded even though its month file is read.
  {
    at: "2026-09-30T23:59:59.000Z",
    firstAt: "2026-09-30T23:00:00.000Z",
    messages: ["whatsapp|m-before"],
    prompt: "memory-arrival-confirm.v1",
    reply: { isActionable: true },
    unit: "unit_000000000000",
  },
  // Filed in 2026-09, confirmed after midnight UTC in 2026-10 with pre-v3 loose fields.
  {
    at: "2026-10-01T00:05:00.000Z",
    firstAt: "2026-09-30T23:40:00.000Z",
    messages: ["whatsapp|m-carry"],
    people: ["person:ana"],
    prompt: "memory-arrival-confirm.v1",
    reply: { isActionable: true, note: "legacy" },
    unit: "unit_000000000001",
  },
  // Shared last message across months: newer low-only left replaces older isActionable and clears wakes.
  {
    at: "2026-10-15T09:00:00.000Z",
    firstAt: "2026-10-15T08:50:00.000Z",
    messages: ["whatsapp|m-shared"],
    people: ["person:ana"],
    prompt: "memory-arrival-confirm.v2",
    reply: { isActionable: true },
    unit: "unit_00000000010a",
  },
  {
    at: "2026-11-02T09:00:00.000Z",
    firstAt: "2026-11-02T08:50:00.000Z",
    messages: ["whatsapp|m-ctx", "whatsapp|m-shared"],
    people: ["person:sam"],
    reply: LOW_LEFT,
    unit: "unit_00000000010b",
  },
  // Shared last message: low upgraded to normal; later empty left (even with loose isActionable: true) never retracts it.
  {
    at: "2026-11-10T10:00:00.000Z",
    firstAt: "2026-11-10T09:50:00.000Z",
    messages: ["whatsapp|m-upgrade"],
    reply: LOW_LEFT,
    unit: "unit_00000000020a",
  },
  {
    at: "2026-11-12T10:00:00.000Z",
    firstAt: "2026-11-12T09:50:00.000Z",
    messages: ["whatsapp|m-upgrade"],
    reply: NORMAL_LEFT,
    unit: "unit_00000000020a",
  },
  {
    at: "2026-12-01T10:00:00.000Z",
    firstAt: "2026-12-01T09:50:00.000Z",
    messages: ["whatsapp|m-upgrade"],
    reply: EMPTY_LEFT_WITH_LEGACY_FLAG,
    unit: "unit_00000000020a",
  },
  // Same unit confirmed on two distinct last messages: both survive in arrivals, only the non-low wakes.
  {
    at: "2026-12-05T10:00:00.000Z",
    firstAt: "2026-12-05T09:50:00.000Z",
    messages: ["whatsapp|m-30a-1"],
    reply: LOW_LEFT,
    unit: "unit_00000000030a",
  },
  {
    at: "2026-12-06T10:00:00.000Z",
    firstAt: "2026-12-06T09:50:00.000Z",
    messages: ["whatsapp|m-30a-1", "whatsapp|m-30a-2"],
    prompt: "memory-arrival-confirm.v2",
    reply: { isActionable: true },
    unit: "unit_00000000030a",
  },
];

describe("historical confirmation replay", () => {
  it("replays confirmations across months with retired reads, shared last messages, and isActionable versus left", () => {
    const where = join(dir, "multi-month-replay");
    seedRetiredAndMentions(where);
    for (const spec of MULTI_MONTH_CONFIRMS) {
      storeConfirm(where, spec);
    }
    const arrivals = readConfirmedArrivals("2026-10-01T00:00:00.000Z", where);
    expect(
      arrivals.map((a) => [a.unit, a.messages.at(-1), a.wakes, a.people])
    ).toStrictEqual([
      ["unit_000000000001", "whatsapp|m-carry", true, ["person:ana"]],
      ["unit_00000000010b", "whatsapp|m-shared", false, ["person:sam"]],
      ["unit_00000000020a", "whatsapp|m-upgrade", true, []],
      ["unit_00000000030a", "whatsapp|m-30a-1", false, []],
      ["unit_00000000030a", "whatsapp|m-30a-2", true, []],
    ]);
    expect([...new Set(arrivals.map((a) => a.unit))]).toStrictEqual([
      "unit_000000000001",
      "unit_00000000010b",
      "unit_00000000020a",
      "unit_00000000030a",
    ]);
    expect(
      arrivals.filter((a) => a.wakes).map((a) => [a.unit, a.messages.at(-1)])
    ).toStrictEqual([
      ["unit_000000000001", "whatsapp|m-carry"],
      ["unit_00000000020a", "whatsapp|m-upgrade"],
      ["unit_00000000030a", "whatsapp|m-30a-2"],
    ]);
    expect(
      hasReplyFor(["whatsapp|m-mention"], "mentions", readReplyIndex(where))
    ).toBe(true);
  });

  it("enforces the two-day month-file lookback boundary on readConfirmedArrivals", () => {
    const where = join(dir, "two-day-lookback");
    storeConfirm(where, {
      at: "2026-10-03T01:00:00.000Z",
      firstAt: "2026-09-30T23:00:00.000Z",
      messages: ["whatsapp|m-late"],
      prompt: "memory-arrival-confirm.v2",
      reply: { isActionable: true },
      unit: "unit_00000000040a",
    });
    expect(
      readConfirmedArrivals("2026-10-02T23:59:59.000Z", where).map(
        (a) => a.unit
      )
    ).toStrictEqual(["unit_00000000040a"]);
    expect(
      readConfirmedArrivals("2026-10-03T00:00:00.000Z", where)
    ).toStrictEqual([]);
  });
});

describe("confirmation-window-preservation", (): void => {
  it("uses file order for equal timestamps and filters after the latest positive per message", (): void => {
    const where = join(dir, "ties");
    const at = "2026-12-01T00:02:00.000Z";
    const messages = ["whatsapp|tie"];
    storeConfirm(where, {
      at,
      firstAt: "2026-11-30T23:59:00.000Z",
      messages,
      unit: "unit_000000000001",
      reply: { isActionable: true },
    });
    storeConfirm(where, {
      at,
      firstAt: at,
      messages,
      unit: "unit_000000000002",
      reply: { isActionable: true },
    });
    expect(
      readConfirmedArrivals(at, where).map((row) => row.unit)
    ).toStrictEqual(["unit_000000000002"]);
    expect(
      readConfirmedArrivals("2026-12-01T00:03:00.000Z", where)
    ).toStrictEqual([]);
  });
});

const writeRawReply = async (
  name: string,
  payload: string
): Promise<string> => {
  const where = join(dir, name);
  await mkdir(where, { recursive: true });
  await writeFile(join(where, "2026-10.jsonl"), `${payload}\n`);
  return where;
};

const BAD_READ_NUM = 42;

describe("read-replies-rejects-unknown-read", () => {
  it("throws on unknown or non-string read discriminators instead of skipping them", async () => {
    const typoDir = await writeRawReply(
      "unknown-read-typo",
      JSON.stringify({ read: "voice_namng" })
    );
    const nonStringDir = await writeRawReply(
      "unknown-read-bad-type",
      JSON.stringify({ read: BAD_READ_NUM })
    );
    expect(() => readRepliesOfRead("voice_naming", typoDir)).toThrow();
    expect(() => readRepliesOfRead("voice_naming", nonStringDir)).toThrow();
  });
});

const MB = 2 ** 20;
const MADE_BY = { engine: "claude", model: "test", prompt: "p.v1", run: "r1" };
const AT = "2026-10-05T10:00:00.000Z";
const storedLine = (over: object) =>
  `${JSON.stringify({
    at: AT,
    madeBy: MADE_BY,
    messages: [`voice|job#0@${AT} speaker_0`],
    promptDigest: FAKE_HASH,
    schemaVersion: 1,
    starts: [0],
    ...over,
  })}\n`;

describe("fold-cache-holds-what-is-read-in-turn", () => {
  it("parses each file once when the summaries, verdicts and voice namings are read in turn, however large together", async () => {
    // Together past the 64 MiB every other cache may hold: the size at which each read evicted the next.
    const summaries = storedLine({
      read: "conversation_summary",
      reply: { summary: "s".repeat(24 * MB) },
    });
    const named = `voice|job#0@${AT} ${"n".repeat(28 * MB)}`;
    const unnamed = `voice|job#1@${AT} voice:speaker_1`;
    const naming = storedLine({
      messages: [named, unnamed],
      read: "voice_naming",
      reply: { voices: [] },
    });
    const where = join(dir, "in-turn");
    const verdicts = join(dir, "in-turn-verdicts.jsonl");
    await mkdir(where, { recursive: true });
    await writeFile(join(where, "2026-10.jsonl"), summaries + naming);
    await writeFile(
      verdicts,
      `${JSON.stringify({
        area: null,
        hash: FAKE_HASH,
        importance: 2,
        madeBy: MADE_BY,
        reason: "r".repeat(20 * MB),
        schemaVersion: 1,
        topics: [],
        type: "news",
        unit: "unit_000000000001",
        when: null,
      })}\n`
    );
    const parsed = [
      spyOn(ModelAnalysisResult, "parse"),
      spyOn(Verdict, "parse"),
    ];
    try {
      const pass = () => [
        readRepliesOfRead("conversation_summary", where),
        readAppendedLatest(verdicts, Verdict, (v) => v.unit),
        readRepliesOfRead("voice_naming", where),
      ];
      const first = pass();
      const again = [pass(), pass()];
      expect(parsed.map((p) => p.mock.calls.length)).toEqual([2, 1]);
      for (const rows of again) {
        expect(rows.every((r, i) => Bun.deepEquals(r, first[i]))).toBe(true);
      }
    } finally {
      for (const p of parsed) {
        p.mockRestore();
      }
    }
  });

  it("keeps of a voice naming line only the keys no one had named, in their places, and weighs only that; its guesses are those of the whole line", async () => {
    const named = `voice|job#0@${AT} ${"n".repeat(MB)}`;
    const unnamed = `voice|job#1@${AT} voice:speaker_1`;
    const where = join(dir, "kept-keys");
    await mkdir(where, { recursive: true });
    await writeFile(
      join(where, "2026-10.jsonl"),
      storedLine({
        messages: [named, unnamed],
        read: "voice_naming",
        reply: {
          voices: [
            {
              confidence: "likely",
              lines: [1],
              person: "person:ada",
              voice: "V1",
            },
          ],
        },
      })
    );
    const weighed = spyOn(BoundedCache.prototype, "set");
    try {
      const [kept] = readRepliesOfRead("voice_naming", where).flat();
      const [whole] = readReplies(where).flat();
      if (!(kept && whole)) {
        throw new Error("the line must be read");
      }
      expect(kept).toEqual({ ...whole, messages: ["", unnamed] });
      expect(voiceGuessesOf(kept)).toHaveLength(1);
      expect(voiceGuessesOf(kept)).toEqual(voiceGuessesOf(whole));
      expect(weighed.mock.calls[0]?.[2]).toBeLessThan(1000);
    } finally {
      weighed.mockRestore();
    }
  });
});
