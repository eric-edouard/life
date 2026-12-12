import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOUR } from "../../core/clock";
import { stamp } from "../../models/llm";
import { MAY_KEEP, promptText } from "../../models/prompt-parts";
import { ModelAnalysisResult } from "../../records/model-analysis-result";
import type { SourceEvent } from "../../records/source";
import { eventKey } from "../../records/source";
import { periodWorld } from "../../test-data/period-world";
import { readChatDirectory } from "../units/changed-periods";
import { refreshPeriodDirectory } from "../units/period-writer";
import { callOf, readExchangeReadWork } from "./exchange-reads";
import { exchangesOf } from "./exchanges";
import { checkedOf } from "./moves";
import type { People } from "./read-people";
import {
  promptDigestOf,
  READS,
  readReplies,
  readReplyIndex,
  replyOf,
} from "./read-replies";
import { makeReplies, storeReply } from "./store-reply";

const START = Date.parse("2026-10-01T12:00:00.000Z");
const msg = (ms: number, fromMe: boolean, text = "hello"): SourceEvent => ({
  at: new Date(START + ms).toISOString(),
  chat: "+1",
  fromMe,
  id: String(ms),
  sender: fromMe ? "me" : "+1",
  source: "whatsapp",
  text,
});
const people = {
  nameOf: () => "Ann",
  resolve: (s: string) => (s === "+1" ? "person:ann" : null),
  truth: { organizations: [], people: [] },
} as unknown as People;
// Two exchanges a day apart, both finished by `LATER`.
const talk = [
  msg(0, false),
  msg(1000, true),
  msg(30 * HOUR, false),
  msg(30 * HOUR + 1000, true),
];
const LATER = new Date(START + 60 * HOUR);
/** A reply answering every exchange a test batch starts at (its first lines are under 10). */
const GIVEN = {
  exchanges: Array.from({ length: 10 }, (_, exchange) => ({
    exchange,
    moves: [],
  })),
  extra: "kept",
};

let dir = "";
let where = "";
let n = 0;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "reads-"));
});
afterAll(() => rm(dir, { force: true, recursive: true }));
// A trial file of its own for each test.
const fresh = () => {
  n += 1;
  where = join(dir, `trial-${n}`);
};

let asked = 0;
const stepOf = (reply: unknown) => ({
  ask: () => {
    asked += 1;
    return Promise.resolve(reply);
  },
  // As a run's `attempt`: a failure costs that piece only.
  attempt: (work: () => Promise<unknown>) => work().catch(() => undefined),
  dir: join(dir, "run"),
  keeps: () => false,
  llm: { engine: "codex", model: "test" },
  madeBy: (prompt: string) =>
    stamp({ engine: "codex", model: "test" }, prompt, "r1"),
  run: "r1",
});
const keepsStep = (keeps: boolean) => ({
  ...stepOf(GIVEN),
  keeps: () => keeps,
});
/** Before every message: the window holds them all. */
const FROM = "2026-09-01";
/** The chat directory over `events` (each chat's person, whether both sides ever wrote), as the night reads it. */
const directoryOf = (events: SourceEvent[]) => {
  const world = periodWorld();
  world.set(events);
  return readChatDirectory(people.resolve, refreshPeriodDirectory(world.deps));
};
const workOf = (events: SourceEvent[], now = LATER) =>
  readExchangeReadWork(
    { events, failed: [] },
    directoryOf(events),
    people,
    now,
    FROM,
    where
  );
/** Calls and the exchanges they read. */
const countsOf = (work: ReturnType<typeof workOf>) => ({
  calls: work?.length,
  exchanges: work?.reduce((sum, w) => sum + w.call.starts.length, 0),
});
const readAll = async (events: SourceEvent[], reply: unknown = GIVEN) => {
  const work = workOf(events);
  await makeReplies(work ?? [], stepOf(reply) as never, where);
  return work;
};
const lines = () => readReplies(where).flat();
const heldBy = (exchange: SourceEvent[] | undefined) =>
  replyOf((exchange ?? []).map(eventKey), "mentions", readReplyIndex(where));

test("every finished exchange is asked once, stored as given; a growing chat asks nothing again", async () => {
  fresh();
  const before = asked;
  const work = await readAll(talk);
  expect(countsOf(work)).toEqual({ calls: 1, exchanges: 2 });
  expect(asked - before).toBe(1);
  expect(lines().map((l) => [l.read, l.starts, l.messages.length])).toEqual([
    ["mentions", [0, 2], 4],
  ]);
  expect(lines()[0]?.reply).toEqual(GIVEN);
  // A new exchange, not finished yet, is not asked; nothing old is asked again.
  expect(workOf([...talk, msg(59 * HOUR, false)])).toEqual([]);
  // Finished at six hours, not before.
  const last = START + 59 * HOUR;
  expect(
    workOf([...talk, msg(59 * HOUR, false)], new Date(last + 6 * HOUR - 60_000))
  ).toEqual([]);
  expect(
    workOf([...talk, msg(59 * HOUR, false)], new Date(last + 6 * HOUR))
  ).toHaveLength(1);
});

test("an exchange that gained a message is asked once, and the newer line wins", async () => {
  fresh();
  await readAll(talk);
  const filled = [...talk, msg(30 * HOUR + 2000, false, "late")];
  const [first, second] = exchangesOf(filled);
  expect(countsOf(workOf(filled))).toEqual({ calls: 1, exchanges: 1 });
  const newer = { ...GIVEN, newer: true };
  await readAll(filled, newer);
  expect(heldBy(first)?.line.reply).toEqual(GIVEN);
  expect(heldBy(second)?.line.reply).toEqual(newer);
  expect(workOf(filled)).toEqual([]);
  // The old line was not rewritten: the file only grew.
  expect(lines()).toHaveLength(2);
});

// bump-keeps-stored-replies: a bump reads new exchanges only; one an older version read is not asked again.
test("case bump-keeps-stored-replies: an older prompt version's reply holds its exchange, asking nothing; a newer line is the one held", () => {
  fresh();
  const [first] = exchangesOf(talk);
  const line = (prompt: string, wording: string) => ({
    at: "2026-10-04T00:00:00.000Z",
    madeBy: { engine: "codex" as const, model: "m", prompt, run: "r" },
    messages: talk.map(eventKey),
    promptDigest: wording,
    read: "mentions" as const,
    reply: GIVEN,
    schemaVersion: 1 as const,
    starts: [0, 2],
  });
  storeReply(
    line("memory-mentions.v0", "a".repeat(16)),
    talk[0]?.at ?? "",
    where
  );
  expect(heldBy(first)?.line.promptDigest).toBe("a".repeat(16));
  expect(workOf(talk)).toEqual([]);
  storeReply(
    line(READS.mentions.prompt, "b".repeat(16)),
    talk[0]?.at ?? "",
    where
  );
  expect(heldBy(first)?.line.promptDigest).toBe("b".repeat(16));
  expect(workOf(talk)).toEqual([]);
  expect(lines()).toHaveLength(2);
});

test("an exchange the model skipped is asked again; a failed call or a non-reply stores nothing", async () => {
  fresh();
  const skipping = { exchanges: [{ exchange: 0, moves: [] }] };
  await readAll(talk, skipping);
  const [first, second] = exchangesOf(talk);
  expect(heldBy(first)?.index).toBe(0);
  expect(heldBy(second)).toBeUndefined();
  expect(countsOf(workOf(talk))).toEqual({ calls: 1, exchanges: 1 });

  fresh();
  for (const reply of [{ nope: true }, null, "text"]) {
    // biome-ignore lint/performance/noAwaitInLoops: one try after another
    await readAll(talk, reply);
  }
  const failing = {
    ...stepOf(null),
    ask: () => Promise.reject(new Error("down")),
  };
  await makeReplies(workOf(talk) ?? [], failing as never, where);
  // A reply its call's own check refuses is stored nowhere and comes back as failed.
  const refused = (workOf(talk) ?? []).map((a) => ({
    ...a,
    call: {
      ...a.call,
      checked: () => {
        throw new Error("not a reply");
      },
    },
  }));
  const made = await makeReplies(refused, stepOf(GIVEN) as never, where);
  expect(made.failed).toHaveLength(refused.length);
  expect(lines()).toHaveLength(0);
  expect(workOf(talk)).toHaveLength(1);
});

test("a night asks only the exchanges finished in its window; a failed source gives nothing", () => {
  fresh();
  // The second exchange ended on 2 Oct (UTC), the first on 1 Oct: a window from 2 Oct asks only the second.
  const from = "2026-10-02";
  const work = readExchangeReadWork(
    { events: talk, failed: [] },
    directoryOf(talk),
    people,
    LATER,
    from,
    where
  );
  expect(work?.map((w) => w.call.keys)).toEqual([talk.slice(2).map(eventKey)]);
  expect(
    readExchangeReadWork(
      { events: talk, failed: ["mail"] },
      directoryOf(talk),
      people,
      LATER,
      from,
      where
    )
  ).toBeNull();
});

test("a reply is filed under the month of its first message, not of when it was made; folders read oldest month first", () => {
  fresh();
  const line = (first: SourceEvent[]) => ({
    at: "2026-11-13T09:00:00.000Z",
    madeBy: { engine: "codex" as const, model: "m", prompt: "p", run: "r" },
    messages: first.map(eventKey),
    promptDigest: "a".repeat(16),
    read: "mentions" as const,
    reply: GIVEN,
    schemaVersion: 1 as const,
    starts: [0],
  });
  const [oct] = talk;
  const spring = msg(-200 * 24 * HOUR, false);
  // Made today, both: the later month is stored first, yet comes back second.
  storeReply(line([oct as SourceEvent]), oct?.at ?? "", where);
  storeReply(line([spring]), spring.at, where);
  expect(readdirSync(where).sort()).toEqual(["2026-03.jsonl", "2026-10.jsonl"]);
  expect(readReplies(where).map((f) => f.map((l) => l.messages[0]))).toEqual([
    [eventKey(spring)],
    [eventKey(oct as SourceEvent)],
  ]);
});

test("keys as stored before the reshape: a call's keys and a stored line's messages are still `source|id`", () => {
  fresh();
  const call = callOf([[msg(0, false), msg(1000, true)]], {
    name: "Ann",
    relation: null,
  });
  expect(call.keys).toEqual(["whatsapp|0", "whatsapp|1000"]);
  expect(call.firstAt).toBe(msg(0, false).at);
  storeReply(
    {
      at: "2026-10-04T00:00:00.000Z",
      madeBy: {
        engine: "codex",
        model: "m",
        prompt: READS.mentions.prompt,
        run: "r",
      },
      messages: ["whatsapp|0", "whatsapp|1000"],
      promptDigest: "c".repeat(16),
      read: "mentions",
      reply: GIVEN,
      schemaVersion: 1,
      starts: [0],
    },
    call.firstAt,
    where
  );
  expect(replyOf(call.keys, "mentions", readReplyIndex(where))).toBeDefined();
  expect(
    replyOf(["whatsapp|0"], "mentions", readReplyIndex(where))
  ).toBeUndefined();
});

// The connection and conflict reads were deleted (6 Dec 2026); their stored lines stay in memory/read-replies/.
test("a stored line of a retired read (connection, conflict) still parses, and nothing asks or reads it", () => {
  fresh();
  for (const [read, prompt] of [
    ["connection", "memory-connection.v3"],
    ["conflict", "memory-conflict.v2"],
  ]) {
    storeReply(
      ModelAnalysisResult.parse({
        at: "2026-11-12T00:00:00.000Z",
        madeBy: { engine: "codex", model: "m", prompt, run: "r" },
        messages: talk.map(eventKey),
        promptDigest: "d".repeat(16),
        read,
        reply: {
          exchanges: [
            {
              exchange: 0,
              moves: [{ code: "affection", line: 1, quote: "hello" }],
              tension: false,
              tone: { me: "warm", them: "warm" },
            },
          ],
        },
        schemaVersion: 1,
        starts: [0, 2],
      }),
      talk[0]?.at ?? "",
      where
    );
  }
  expect(lines().map((l) => l.read)).toEqual(["connection", "conflict"]);
  const [first] = exchangesOf(talk);
  expect(heldBy(first)).toBeUndefined();
  expect(workOf(talk)?.map((w) => w.read)).toEqual(["mentions"]);
  const events = new Map(talk.map((e) => [eventKey(e), e]));
  expect(checkedOf(lines(), events).size).toBe(0);
});

test("a reply's stored digest is the digest of the wording shown: with his words on what Life may keep, the sentence is in it", async () => {
  const digestOf = async (keeps: boolean) => {
    fresh();
    await makeReplies(workOf(talk) ?? [], keepsStep(keeps) as never, where);
    return lines().find((l) => l.read === "mentions")?.promptDigest;
  };
  const without = promptDigestOf(promptText(READS.mentions.prompt));
  const withIt = promptDigestOf(promptText(READS.mentions.prompt, [MAY_KEEP]));
  expect(withIt).not.toBe(without);
  expect(await digestOf(false)).toBe(without);
  expect(await digestOf(true)).toBe(withIt);
});
